// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {Test, console} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ZKNOX_dilithium65} from "../src/ZKNOX_dilithium65.sol";
import {ZKNOX_dilithium87} from "../src/ZKNOX_dilithium87.sol";
import {QbVaultV1} from "../src/QbVaultV1.sol";
import {IMLDSAVerifier} from "../src/QbVault.sol";
import {F1600Helper} from "./F1600Helper.sol";

contract MockTokenV1 is ERC20 {
    constructor() ERC20("Mock", "MOCK") {
        _mint(msg.sender, 1_000_000e18);
    }
}

/// Minimal account code for an EIP-7702 delegation: forwards a call, as a relayer-driven
/// smart account would. The vault must still see the user's own address as msg.sender.
contract Forwarder {
    function execute(address target, bytes calldata data) external returns (bytes memory) {
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
        return ret;
    }
}

contract QbVaultV1Test is Test {
    MockTokenV1 token;
    QbVaultV1 vault;
    address alice = address(0xA11CE); // level 65
    address bob = address(0xB0B); // level 87
    address thief = address(0xBAD);
    bytes32 constant SEED_A = bytes32(uint256(0xA65));
    bytes32 constant SEED_B = bytes32(uint256(0xB87));
    bytes32 constant SEED_T = bytes32(uint256(0x7E1EF));

    function setUp() public {
        vm.warp(1_800_000_000);
        token = new MockTokenV1();
        address helper = F1600Helper.deploy(vm);
        ZKNOX_dilithium65 v65 = new ZKNOX_dilithium65(helper);
        ZKNOX_dilithium87 v87 = new ZKNOX_dilithium87(helper);
        vault = new QbVaultV1(IERC20(address(token)), IMLDSAVerifier(address(v65)), IMLDSAVerifier(address(v87)), 100_000e18, 60 days);
        token.transfer(alice, 10_000e18);
        token.transfer(bob, 10_000e18);
        token.transfer(thief, 10_000e18);
    }

    // ---------- signing helpers (noble ML-DSA through FFI) ----------

    function _sign(uint8 level, bytes32 seed, bytes memory m) internal returns (bytes memory key, bytes memory sig) {
        string[] memory c = new string[](5);
        c[0] = "node";
        c[1] = level == 65 ? "js/qb-sign65.mjs" : "js/qb-sign87.mjs";
        c[2] = vm.toString(seed);
        c[3] = vm.toString(m);
        c[4] = vm.toString(vault.CONTEXT());
        (key, sig) = abi.decode(vm.ffi(c), (bytes, bytes));
    }

    function _key(uint8 level, bytes32 seed) internal returns (bytes memory key) {
        (key,) = _sign(level, seed, hex"00");
    }

    function _register(address who, uint8 level, bytes32 seed) internal returns (bytes memory key) {
        key = _key(level, seed);
        (, bytes memory sig) = _sign(level, seed, vault.registerMessage(who, level, keccak256(key)));
        vm.prank(who);
        uint256 g = gasleft();
        vault.register(level, key, sig);
        console.log("register gas, level", level, g - gasleft());
    }

    function _deposit(address who, uint256 amount) internal {
        vm.startPrank(who);
        token.approve(address(vault), type(uint256).max);
        vault.deposit(amount);
        vm.stopPrank();
    }

    // ---------- happy paths ----------

    function _fullFlow(address who, uint8 level, bytes32 seed, uint256 sigLen) internal {
        bytes memory key = _register(who, level, seed);
        assertEq(vault.levelOf(who), level);
        assertEq(vault.pqKeyHash(who), keccak256(abi.encodePacked(level, key)));
        _deposit(who, 5_000e18);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(level, seed, vault.withdrawMessage(who, who, 1_000e18, dl));
        assertEq(sig.length, sigLen);
        vm.prank(who);
        uint256 g = gasleft();
        vault.withdraw(who, 1_000e18, dl, key, sig);
        console.log("withdraw gas, level", level, g - gasleft());
        assertEq(vault.balanceOf(who), 4_000e18);
        assertEq(token.balanceOf(who), 6_000e18);
        assertEq(vault.nonces(who), 1);
        // the same signature cannot be replayed
        vm.prank(who);
        vm.expectRevert(QbVaultV1.BadSignature.selector);
        vault.withdraw(who, 1_000e18, dl, key, sig);
    }

    function test_FullFlow65() public {
        _fullFlow(alice, 65, SEED_A, 3309);
    }

    function test_FullFlow87() public {
        _fullFlow(bob, 87, SEED_B, 4627);
    }

    function test_BothLevelsSideBySide() public {
        _register(alice, 65, SEED_A);
        _register(bob, 87, SEED_B);
        assertEq(vault.levelOf(alice), 65);
        assertEq(vault.levelOf(bob), 87);
    }

    // ---------- registration ----------

    function test_RegisterOnlyOnce() public {
        _register(alice, 65, SEED_A);
        bytes memory k2 = _key(87, SEED_T);
        (, bytes memory s2) = _sign(87, SEED_T, vault.registerMessage(alice, 87, keccak256(k2)));
        vm.prank(alice);
        vm.expectRevert(QbVaultV1.AlreadyRegistered.selector);
        vault.register(87, k2, s2);
    }

    function test_RejectsLevel44AndUnknownLevels() public {
        bytes memory key = _key(65, SEED_A);
        (, bytes memory sig) = _sign(65, SEED_A, vault.registerMessage(alice, 65, keccak256(key)));
        uint8[4] memory bad = [uint8(0), 44, 66, 255];
        for (uint256 i; i < bad.length; i++) {
            vm.prank(alice);
            vm.expectRevert(QbVaultV1.BadLevel.selector);
            vault.register(bad[i], key, sig);
        }
    }

    function test_LevelMismatchRejected() public {
        // a 65 key claimed as 87, and an 87 key claimed as 65
        bytes memory k65 = _key(65, SEED_A);
        (, bytes memory s65) = _sign(65, SEED_A, vault.registerMessage(alice, 87, keccak256(k65)));
        vm.prank(alice);
        vm.expectRevert(QbVaultV1.BadLength.selector);
        vault.register(87, k65, s65);
        bytes memory k87 = _key(87, SEED_B);
        (, bytes memory s87) = _sign(87, SEED_B, vault.registerMessage(bob, 65, keccak256(k87)));
        vm.prank(bob);
        vm.expectRevert(QbVaultV1.BadLength.selector);
        vault.register(65, k87, s87);
        assertEq(vault.pqKeyHash(alice), bytes32(0));
        assertEq(vault.pqKeyHash(bob), bytes32(0));
    }

    function test_RegisterNeedsProofOfKey() public {
        bytes memory key = _key(65, SEED_A);
        // signature by a different key
        (, bytes memory other) = _sign(65, SEED_T, vault.registerMessage(alice, 65, keccak256(key)));
        vm.prank(alice);
        vm.expectRevert(QbVaultV1.BadSignature.selector);
        vault.register(65, key, other);
        // signature over a mistyped key (one byte changed)
        bytes memory typo = key;
        typo[100] = bytes1(uint8(typo[100]) ^ 0x01);
        (, bytes memory sig) = _sign(65, SEED_A, vault.registerMessage(alice, 65, keccak256(key)));
        vm.prank(alice);
        vm.expectRevert(QbVaultV1.BadSignature.selector);
        vault.register(65, typo, sig);
        assertEq(vault.pqKeyHash(alice), bytes32(0));
    }

    function test_CannotCopySomeoneElsesRegistration() public {
        bytes memory key = _key(65, SEED_A);
        (, bytes memory sig) = _sign(65, SEED_A, vault.registerMessage(alice, 65, keccak256(key)));
        // the thief replays alice's public key and registration signature for his own account
        vm.prank(thief);
        vm.expectRevert(QbVaultV1.BadSignature.selector);
        vault.register(65, key, sig);
    }

    function test_DepositNeedsRegistration() public {
        vm.startPrank(alice);
        token.approve(address(vault), type(uint256).max);
        vm.expectRevert(QbVaultV1.NotRegistered.selector);
        vault.deposit(1e18);
        vm.stopPrank();
    }

    // ---------- attacks on withdrawal ----------

    function test_AttackerWithClassicalKeyOnly() public {
        bytes memory key = _register(bob, 87, SEED_B);
        _deposit(bob, 5_000e18);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(87, SEED_B, vault.withdrawMessage(bob, bob, 1_000e18, dl));
        (bytes memory tKey, bytes memory tSig) = _sign(87, SEED_T, vault.withdrawMessage(bob, thief, 5_000e18, dl));
        vm.startPrank(bob); // the attacker controls bob's classical key
        vm.expectRevert(QbVaultV1.BadSignature.selector);
        vault.withdraw(thief, 1_000e18, dl, key, sig); // recipient changed
        vm.expectRevert(QbVaultV1.BadSignature.selector);
        vault.withdraw(bob, 5_000e18, dl, key, sig); // amount changed
        vm.expectRevert(QbVaultV1.WrongKey.selector);
        vault.withdraw(thief, 5_000e18, dl, tKey, tSig); // attacker's own ML-DSA key
        vm.expectRevert(QbVaultV1.BadSignature.selector);
        vault.withdraw(thief, 5_000e18, dl, key, tSig); // attacker's signature, victim's key
        bytes memory mut = sig;
        mut[2000] = bytes1(uint8(mut[2000]) ^ 0x10);
        vm.expectRevert(QbVaultV1.BadSignature.selector);
        vault.withdraw(bob, 1_000e18, dl, key, mut); // one bit flipped
        vm.stopPrank();
        assertEq(vault.balanceOf(bob), 5_000e18);
        assertEq(token.balanceOf(thief), 10_000e18);
    }

    function test_MLDSAKeyWithoutClassicalKeyFails() public {
        bytes memory key = _register(alice, 65, SEED_A);
        _deposit(alice, 5_000e18);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(65, SEED_A, vault.withdrawMessage(alice, thief, 1_000e18, dl));
        // the thief holds alice's ML-DSA key and signature but sends from his own wallet
        vm.prank(thief);
        vm.expectRevert(QbVaultV1.NotRegistered.selector);
        vault.withdraw(thief, 1_000e18, dl, key, sig);
        assertEq(vault.balanceOf(alice), 5_000e18);
    }

    function test_RegisterSignatureCannotWithdraw() public {
        bytes memory key = _key(65, SEED_A);
        (, bytes memory regSig) = _sign(65, SEED_A, vault.registerMessage(alice, 65, keccak256(key)));
        vm.prank(alice);
        vault.register(65, key, regSig);
        _deposit(alice, 5_000e18);
        vm.prank(alice);
        vm.expectRevert(QbVaultV1.BadSignature.selector);
        vault.withdraw(alice, 1_000e18, block.timestamp + 300, key, regSig);
    }

    function test_DeadlineRules() public {
        bytes memory key = _register(alice, 65, SEED_A);
        _deposit(alice, 5_000e18);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(65, SEED_A, vault.withdrawMessage(alice, alice, 1_000e18, dl));
        vm.warp(dl + 1);
        vm.prank(alice);
        vm.expectRevert(QbVaultV1.Expired.selector);
        vault.withdraw(alice, 1_000e18, dl, key, sig);
        uint256 far = block.timestamp + 11 minutes;
        (, bytes memory sig2) = _sign(65, SEED_A, vault.withdrawMessage(alice, alice, 1_000e18, far));
        vm.prank(alice);
        vm.expectRevert(QbVaultV1.DeadlineTooFar.selector);
        vault.withdraw(alice, 1_000e18, far, key, sig2);
    }

    function test_WrongLengthSignatureRejected() public {
        bytes memory key = _register(bob, 87, SEED_B);
        _deposit(bob, 5_000e18);
        vm.prank(bob);
        vm.expectRevert(QbVaultV1.BadLength.selector);
        vault.withdraw(bob, 1_000e18, block.timestamp + 300, key, new bytes(3309)); // a 65-sized signature
    }

    function test_CannotWithdrawIntoVaultOrToken() public {
        bytes memory key = _register(alice, 65, SEED_A);
        _deposit(alice, 1_000e18);
        uint256 dl = block.timestamp + 300;
        address[2] memory bad = [address(vault), address(token)];
        for (uint256 i; i < 2; i++) {
            (, bytes memory sig) = _sign(65, SEED_A, vault.withdrawMessage(alice, bad[i], 100e18, dl));
            vm.prank(alice);
            vm.expectRevert(QbVaultV1.BadRecipient.selector);
            vault.withdraw(bad[i], 100e18, dl, key, sig);
        }
        assertEq(vault.balanceOf(alice), 1_000e18);
    }

    /// Solvency: after any mix of deposits and withdrawals the vault holds exactly what it owes.
    function test_SolvencyAcrossUsers() public {
        bytes memory ka = _register(alice, 65, SEED_A);
        bytes memory kb = _register(bob, 87, SEED_B);
        _deposit(alice, 3_000e18);
        _deposit(bob, 7_000e18);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sa) = _sign(65, SEED_A, vault.withdrawMessage(alice, thief, 1_234e18, dl));
        vm.prank(alice);
        vault.withdraw(thief, 1_234e18, dl, ka, sa);
        (, bytes memory sb) = _sign(87, SEED_B, vault.withdrawMessage(bob, bob, 7_000e18, dl));
        vm.prank(bob);
        vault.withdraw(bob, 7_000e18, dl, kb, sb);
        assertEq(vault.balanceOf(alice) + vault.balanceOf(bob), vault.totalDeposits());
        assertEq(token.balanceOf(address(vault)), vault.totalDeposits());
        assertEq(vault.totalDeposits(), 1_766e18);
        // bob's signature cannot be used on alice's account even though both are registered
        (, bytes memory cross) = _sign(87, SEED_B, vault.withdrawMessage(alice, bob, 1e18, dl));
        vm.prank(alice);
        vm.expectRevert(QbVaultV1.WrongKey.selector);
        vault.withdraw(bob, 1e18, dl, kb, cross);
    }

    function test_InsufficientBalance() public {
        bytes memory key = _register(alice, 65, SEED_A);
        _deposit(alice, 1_000e18);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(65, SEED_A, vault.withdrawMessage(alice, alice, 2_000e18, dl));
        vm.prank(alice);
        vm.expectRevert(QbVaultV1.InsufficientBalance.selector);
        vault.withdraw(alice, 2_000e18, dl, key, sig);
    }

    function test_DepositCap() public {
        _register(alice, 65, SEED_A);
        vm.startPrank(alice);
        token.approve(address(vault), type(uint256).max);
        vm.stopPrank();
        deal(address(token), alice, 200_000e18);
        vm.prank(alice);
        vm.expectRevert(QbVaultV1.CapExceeded.selector);
        vault.deposit(100_001e18);
    }

    // ---------- EIP-7702 delegated account through a relayer ----------

    function test_RelayedThroughDelegatedAccount() public {
        bytes memory key = _register(bob, 87, SEED_B);
        _deposit(bob, 5_000e18);
        Forwarder impl = new Forwarder();
        // bob's account now carries an EIP-7702 delegation designator, as MetaMask set on our test account
        vm.etch(bob, abi.encodePacked(hex"ef0100", address(impl)));
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(87, SEED_B, vault.withdrawMessage(bob, bob, 1_000e18, dl));
        address relayer = address(0x5E1A7);
        vm.prank(relayer);
        Forwarder(bob).execute(address(vault), abi.encodeCall(QbVaultV1.withdraw, (bob, 1_000e18, dl, key, sig)));
        assertEq(vault.balanceOf(bob), 4_000e18);
        assertEq(token.balanceOf(bob), 6_000e18);
        assertEq(token.balanceOf(relayer), 0);
    }
}
