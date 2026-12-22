// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IMLDSAVerifier} from "./QbVault.sol";

/// @title QbVaultV1: two-key vault with a per-user ML-DSA level (65 or 87)
/// @notice Owner decision of 19 Dec 2026 (option B): at registration each user picks ML-DSA-65 or
///         ML-DSA-87. The choice is permanent: there is no key change and no key recovery.
///         A withdrawal needs both the account's classical key (msg.sender) and an ML-DSA signature.
/// @dev Status: L1 only (local tests). Not audited. The verifiers are ZKNox code that its authors
///      label experimental and unaudited. Not for mainnet before an outside audit.
///      There is no owner, no admin, no pause and no upgrade path.
contract QbVaultV1 is ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes public constant CONTEXT = "qbrellium-vault-v1";
    uint256 public constant MAX_VALIDITY = 10 minutes;

    uint8 public constant LEVEL_65 = 65;
    uint8 public constant LEVEL_87 = 87;

    /// Lengths of the ZKNox expanded public keys and of FIPS 204 signatures, per level.
    uint256 public constant PK_LEN_65 = 38112;
    uint256 public constant PK_LEN_87 = 67680;
    uint256 public constant SIG_LEN_65 = 3309;
    uint256 public constant SIG_LEN_87 = 4627;

    bytes32 public constant TAG_REGISTER = keccak256("qbrellium.vault.v1.register");
    bytes32 public constant TAG_WITHDRAW = keccak256("qbrellium.vault.v1.withdraw");

    IERC20 public immutable token;
    IMLDSAVerifier public immutable verifier65;
    IMLDSAVerifier public immutable verifier87;
    uint256 public immutable depositCap;
    uint64 public immutable capEnd;

    uint256 public totalDeposits;
    /// keccak256(abi.encodePacked(level, pk)): binds the key to its level.
    mapping(address => bytes32) public pqKeyHash;
    mapping(address => uint8) public levelOf;
    mapping(address => uint256) public balanceOf;
    mapping(address => uint256) public nonces;

    event KeyRegistered(address indexed account, uint8 level, bytes32 keyHash);
    event Deposited(address indexed account, uint256 amount);
    event Withdrawn(address indexed account, address indexed to, uint256 amount, uint256 nonce);

    error AlreadyRegistered();
    error NotRegistered();
    error ZeroValue();
    error CapExceeded();
    error InsufficientBalance();
    error BadLevel();
    error BadLength();
    error WrongKey();
    error BadSignature();
    error Expired();
    error DeadlineTooFar();
    error BadRecipient();

    constructor(IERC20 token_, IMLDSAVerifier v65, IMLDSAVerifier v87, uint256 depositCap_, uint64 capDuration) {
        require(
            address(token_) != address(0) && address(v65) != address(0) && address(v87) != address(0),
            "zero address"
        );
        require(address(v65) != address(v87), "same verifier");
        token = token_;
        verifier65 = v65;
        verifier87 = v87;
        depositCap = depositCap_;
        capEnd = uint64(block.timestamp) + capDuration;
    }

    // ---------- helpers ----------

    function keyFingerprint(uint8 level, bytes calldata pk) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(level, pk));
    }

    /// @notice The message the ML-DSA key signs to prove the user holds it, at registration.
    function registerMessage(address account, uint8 level, bytes32 pkHash) public view returns (bytes memory) {
        return abi.encode(TAG_REGISTER, block.chainid, address(this), account, level, pkHash);
    }

    /// @notice The message the ML-DSA key must sign for the next withdrawal.
    function withdrawMessage(address account, address to, uint256 amount, uint256 deadline)
        public
        view
        returns (bytes memory)
    {
        return abi.encode(TAG_WITHDRAW, block.chainid, address(this), account, to, amount, nonces[account], deadline);
    }

    function _check(uint8 level, bytes calldata pk, bytes calldata sig, bytes memory m) internal view {
        IMLDSAVerifier v;
        if (level == LEVEL_65) {
            if (pk.length != PK_LEN_65 || sig.length != SIG_LEN_65) revert BadLength();
            v = verifier65;
        } else if (level == LEVEL_87) {
            if (pk.length != PK_LEN_87 || sig.length != SIG_LEN_87) revert BadLength();
            v = verifier87;
        } else {
            revert BadLevel();
        }
        bool ok;
        try v.verify(pk, m, sig, CONTEXT) returns (bool r) {
            ok = r;
        } catch {
            ok = false;
        }
        if (!ok) revert BadSignature();
    }

    // ---------- user actions ----------

    /// @notice Binds the caller to one ML-DSA key and level, once. The caller must prove it holds the
    ///         key by signing registerMessage, so a wrong level or a mistyped key cannot lock funds.
    function register(uint8 level, bytes calldata pk, bytes calldata sig) external {
        if (pqKeyHash[msg.sender] != bytes32(0)) revert AlreadyRegistered();
        _check(level, pk, sig, registerMessage(msg.sender, level, keccak256(pk)));
        bytes32 h = keccak256(abi.encodePacked(level, pk));
        pqKeyHash[msg.sender] = h;
        levelOf[msg.sender] = level;
        emit KeyRegistered(msg.sender, level, h);
    }

    function deposit(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroValue();
        if (pqKeyHash[msg.sender] == bytes32(0)) revert NotRegistered();
        if (block.timestamp < capEnd && totalDeposits + amount > depositCap) revert CapExceeded();
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = token.balanceOf(address(this)) - before;
        balanceOf[msg.sender] += received;
        totalDeposits += received;
        emit Deposited(msg.sender, received);
    }

    function withdraw(address to, uint256 amount, uint256 deadline, bytes calldata pk, bytes calldata sig)
        external
        nonReentrant
    {
        if (amount == 0 || to == address(0)) revert ZeroValue();
        // tokens sent to the vault or to the token contract itself would be stuck for good
        if (to == address(this) || to == address(token)) revert BadRecipient();
        if (block.timestamp > deadline) revert Expired();
        if (deadline - block.timestamp > MAX_VALIDITY) revert DeadlineTooFar();
        bytes32 h = pqKeyHash[msg.sender];
        if (h == bytes32(0)) revert NotRegistered();
        if (balanceOf[msg.sender] < amount) revert InsufficientBalance();
        uint8 level = levelOf[msg.sender];
        if (keccak256(abi.encodePacked(level, pk)) != h) revert WrongKey();
        uint256 nonce = nonces[msg.sender];
        _check(
            level,
            pk,
            sig,
            abi.encode(TAG_WITHDRAW, block.chainid, address(this), msg.sender, to, amount, nonce, deadline)
        );
        nonces[msg.sender] = nonce + 1;
        balanceOf[msg.sender] -= amount;
        totalDeposits -= amount;
        token.safeTransfer(to, amount);
        emit Withdrawn(msg.sender, to, amount, nonce);
    }
}
