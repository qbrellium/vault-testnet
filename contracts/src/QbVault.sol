// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IMLDSAVerifier {
    function verify(bytes calldata pk, bytes calldata m, bytes calldata signature, bytes calldata ctx)
        external
        view
        returns (bool);
}

/// @title Two-key vault (v0, testnet only)
/// @notice A withdrawal needs TWO authorizations: a transaction from the owner's wallet (classical key)
///         and an ML-DSA-44 signature over the withdrawal details, valid for at most 10 minutes. No admin,
///         no emergency function, not upgradeable.
/// @dev NOT AUDITED. Do not use with real funds.
contract QbVault is ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes public constant CONTEXT = "qbrellium-vault-v0";
    /// @notice Longest lifetime of a withdrawal signature.
    uint256 public constant MAX_VALIDITY = 10 minutes;

    IERC20 public immutable token;
    IMLDSAVerifier public immutable verifier;
    /// @notice Cap on total deposits during the trial period; no longer applies after `capEnd`.
    uint256 public immutable depositCap;
    uint64 public immutable capEnd;

    uint256 public totalDeposits;
    mapping(address => bytes32) public pqKeyHash;
    mapping(address => uint256) public balanceOf;
    mapping(address => uint256) public nonces;

    event KeyRegistered(address indexed account, bytes32 keyHash);
    event Deposited(address indexed account, uint256 amount);
    event Withdrawn(address indexed account, address indexed to, uint256 amount, uint256 nonce);

    error AlreadyRegistered();
    error NotRegistered();
    error ZeroValue();
    error CapExceeded();
    error InsufficientBalance();
    error WrongKey();
    error BadSignature();
    error Expired();
    error DeadlineTooFar();

    constructor(IERC20 token_, IMLDSAVerifier verifier_, uint256 depositCap_, uint64 capDuration) {
        require(address(token_) != address(0) && address(verifier_) != address(0), "zero address");
        token = token_;
        verifier = verifier_;
        depositCap = depositCap_;
        capEnd = uint64(block.timestamp) + capDuration;
    }

    /// @notice Binds an account to one ML-DSA key (fingerprint of the expanded key). Once only.
    function register(bytes32 keyHash) external {
        if (keyHash == bytes32(0)) revert ZeroValue();
        if (pqKeyHash[msg.sender] != bytes32(0)) revert AlreadyRegistered();
        pqKeyHash[msg.sender] = keyHash;
        emit KeyRegistered(msg.sender, keyHash);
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

    /// @notice The message the ML-DSA key must sign for the next withdrawal.
    /// @dev `deadline` is part of the signed message: the signature lapses by itself after that time,
    ///      and the contract rejects a deadline further away than MAX_VALIDITY.
    function withdrawMessage(address account, address to, uint256 amount, uint256 deadline)
        public
        view
        returns (bytes memory)
    {
        return abi.encode(block.chainid, address(this), account, to, amount, nonces[account], deadline);
    }

    function withdraw(address to, uint256 amount, uint256 deadline, bytes calldata pk, bytes calldata signature)
        external
        nonReentrant
    {
        if (amount == 0 || to == address(0)) revert ZeroValue();
        if (block.timestamp > deadline) revert Expired();
        if (deadline - block.timestamp > MAX_VALIDITY) revert DeadlineTooFar();
        bytes32 h = pqKeyHash[msg.sender];
        if (h == bytes32(0)) revert NotRegistered();
        if (balanceOf[msg.sender] < amount) revert InsufficientBalance();
        if (keccak256(pk) != h) revert WrongKey();
        uint256 nonce = nonces[msg.sender];
        bytes memory m = abi.encode(block.chainid, address(this), msg.sender, to, amount, nonce, deadline);
        if (!verifier.verify(pk, m, signature, CONTEXT)) revert BadSignature();
        nonces[msg.sender] = nonce + 1;
        balanceOf[msg.sender] -= amount;
        totalDeposits -= amount;
        token.safeTransfer(to, amount);
        emit Withdrawn(msg.sender, to, amount, nonce);
    }
}
