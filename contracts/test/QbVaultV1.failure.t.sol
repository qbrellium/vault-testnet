// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

// What happens to QbVaultV1 when a step fails half-way:
//   A. the token refuses or fakes a transfer;
//   B. the transaction is given too little gas for the ML-DSA check.
// In both cases the property under test is the same: a call either completes in full or
// leaves no trace, and a signed withdrawal that failed can be sent again until its deadline.
// Signatures are real ML-DSA signatures (noble, through FFI), checked by the real verifiers.

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ZKNOX_dilithium65} from "../src/ZKNOX_dilithium65.sol";
import {ZKNOX_dilithium87} from "../src/ZKNOX_dilithium87.sol";
import {QbVaultV1} from "../src/QbVaultV1.sol";
import {IMLDSAVerifier} from "../src/QbVault.sol";
import {F1600Helper} from "./F1600Helper.sol";

/// ERC-20 whose transfers can be switched to misbehave.
contract SwitchToken {
    enum Mode {
        Normal, // moves tokens, returns true
        Revert, // reverts, like a paused or blacklisting token
        ReturnFalse, // moves nothing, returns false (old tokens that do not revert)
        Lie // moves nothing, returns true
    }

    error TransfersPaused();

    Mode public mode;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function set(Mode m) external {
        mode = m;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        return _move(msg.sender, to, amount);
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (mode == Mode.Normal) allowance[from][msg.sender] -= amount;
        return _move(from, to, amount);
    }

    function _move(address from, address to, uint256 amount) internal returns (bool) {
        if (mode == Mode.Revert) revert TransfersPaused();
        if (mode == Mode.ReturnFalse) return false;
        if (mode == Mode.Lie) return true;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// ERC-20 in the old style: transfer and transferFrom return nothing.
contract NoReturnToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external {
        allowance[msg.sender][spender] = amount;
    }

    function transfer(address to, uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }

    function transferFrom(address from, address to, uint256 amount) external {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}

contract QbVaultV1FailureTest is Test {
    SwitchToken token;
    QbVaultV1 vault;
    IMLDSAVerifier v65;
    IMLDSAVerifier v87;
    address alice = address(0xA11CE); // level 65
    address bob = address(0xB0B); // level 87
    bytes32 constant SEED_A = bytes32(uint256(0xA65F));
    bytes32 constant SEED_B = bytes32(uint256(0xB87F));

    function setUp() public {
        vm.warp(1_800_000_000);
        address helper = F1600Helper.deploy(vm);
        v65 = IMLDSAVerifier(address(new ZKNOX_dilithium65(helper)));
        v87 = IMLDSAVerifier(address(new ZKNOX_dilithium87(helper)));
        token = new SwitchToken();
        vault = new QbVaultV1(IERC20(address(token)), v65, v87, 100_000e18, 60 days);
        token.mint(alice, 10_000e18);
        token.mint(bob, 10_000e18);
    }

    // ---------- helpers ----------

    function _sign(QbVaultV1 v, uint8 level, bytes32 seed, bytes memory m)
        internal
        returns (bytes memory key, bytes memory sig)
    {
        string[] memory c = new string[](5);
        c[0] = "node";
        c[1] = level == 65 ? "js/qb-sign65.mjs" : "js/qb-sign87.mjs";
        c[2] = vm.toString(seed);
        c[3] = vm.toString(m);
        c[4] = vm.toString(v.CONTEXT());
        (key, sig) = abi.decode(vm.ffi(c), (bytes, bytes));
    }

    function _register(QbVaultV1 v, address who, uint8 level, bytes32 seed) internal returns (bytes memory key) {
        (key,) = _sign(v, level, seed, hex"00");
        (, bytes memory sig) = _sign(v, level, seed, v.registerMessage(who, level, keccak256(key)));
        vm.prank(who);
        v.register(level, key, sig);
    }

    function _deposit(address who, uint256 amount) internal {
        vm.startPrank(who);
        token.approve(address(vault), type(uint256).max);
        vault.deposit(amount);
        vm.stopPrank();
    }

    struct Snap {
        uint256 vaultBal; // tokens held by the vault contract
        uint256 credited; // vault.balanceOf(account)
        uint256 total; // vault.totalDeposits()
        uint256 nonce; // vault.nonces(account)
        uint256 wallet; // token.balanceOf(recipient)
        bytes32 keyHash; // vault.pqKeyHash(account)
    }

    function _snap(address who, address to) internal view returns (Snap memory s) {
        s.vaultBal = token.balanceOf(address(vault));
        s.credited = vault.balanceOf(who);
        s.total = vault.totalDeposits();
        s.nonce = vault.nonces(who);
        s.wallet = token.balanceOf(to);
        s.keyHash = vault.pqKeyHash(who);
    }

    function _same(Snap memory a, Snap memory b) internal pure returns (bool) {
        return a.vaultBal == b.vaultBal && a.credited == b.credited && a.total == b.total && a.nonce == b.nonce
            && a.wallet == b.wallet && a.keyHash == b.keyHash;
    }

    // =====================================================================
    // A. The token refuses or fakes a transfer
    // =====================================================================

    /// A paused token makes the withdrawal revert as a whole. Nothing is debited, the vault
    /// nonce does not move, and the very same signature goes through once the token works.
    function test_A1_WithdrawFromPausedToken_NothingChanges_SignatureStillGood() public {
        bytes memory key = _register(vault, alice, 65, SEED_A);
        _deposit(alice, 5_000e18);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(vault, 65, SEED_A, vault.withdrawMessage(alice, alice, 1_000e18, dl));

        Snap memory before = _snap(alice, alice);
        token.set(SwitchToken.Mode.Revert);
        vm.prank(alice);
        vm.expectRevert(SwitchToken.TransfersPaused.selector);
        vault.withdraw(alice, 1_000e18, dl, key, sig);
        assertTrue(_same(before, _snap(alice, alice)), "paused token: state changed");

        token.set(SwitchToken.Mode.Normal);
        vm.prank(alice);
        vault.withdraw(alice, 1_000e18, dl, key, sig);
        assertEq(vault.balanceOf(alice), 4_000e18);
        assertEq(vault.totalDeposits(), 4_000e18);
        assertEq(vault.nonces(alice), 1);
        assertEq(token.balanceOf(alice), 6_000e18);
        assertEq(token.balanceOf(address(vault)), 4_000e18);
    }

    /// A token that answers `false` instead of reverting: SafeERC20 turns that into a revert.
    function test_A2_WithdrawFromTokenReturningFalse_NothingChanges_SignatureStillGood() public {
        bytes memory key = _register(vault, alice, 65, SEED_A);
        _deposit(alice, 5_000e18);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(vault, 65, SEED_A, vault.withdrawMessage(alice, alice, 1_000e18, dl));

        Snap memory before = _snap(alice, alice);
        token.set(SwitchToken.Mode.ReturnFalse);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(token)));
        vault.withdraw(alice, 1_000e18, dl, key, sig);
        assertTrue(_same(before, _snap(alice, alice)), "false-returning token: state changed");

        token.set(SwitchToken.Mode.Normal);
        vm.prank(alice);
        vault.withdraw(alice, 1_000e18, dl, key, sig);
        assertEq(vault.balanceOf(alice), 4_000e18);
        assertEq(vault.nonces(alice), 1);
        assertEq(token.balanceOf(alice), 6_000e18);
    }

    /// Same two failures at level 87.
    function test_A3_Level87_PausedAndFalse_NothingChanges_SignatureStillGood() public {
        bytes memory key = _register(vault, bob, 87, SEED_B);
        _deposit(bob, 5_000e18);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(vault, 87, SEED_B, vault.withdrawMessage(bob, bob, 1_000e18, dl));
        Snap memory before = _snap(bob, bob);

        token.set(SwitchToken.Mode.Revert);
        vm.prank(bob);
        vm.expectRevert(SwitchToken.TransfersPaused.selector);
        vault.withdraw(bob, 1_000e18, dl, key, sig);
        assertTrue(_same(before, _snap(bob, bob)));

        token.set(SwitchToken.Mode.ReturnFalse);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(token)));
        vault.withdraw(bob, 1_000e18, dl, key, sig);
        assertTrue(_same(before, _snap(bob, bob)));

        token.set(SwitchToken.Mode.Normal);
        vm.prank(bob);
        vault.withdraw(bob, 1_000e18, dl, key, sig);
        assertEq(vault.balanceOf(bob), 4_000e18);
        assertEq(vault.nonces(bob), 1);
        assertEq(token.balanceOf(bob), 6_000e18);
    }

    /// A failed pull on deposit credits nothing.
    function test_A4_DepositWithFailingToken_CreditsNothing() public {
        _register(vault, alice, 65, SEED_A);
        vm.prank(alice);
        token.approve(address(vault), type(uint256).max);
        Snap memory before = _snap(alice, alice);

        token.set(SwitchToken.Mode.Revert);
        vm.prank(alice);
        vm.expectRevert(SwitchToken.TransfersPaused.selector);
        vault.deposit(1_000e18);
        assertTrue(_same(before, _snap(alice, alice)));

        token.set(SwitchToken.Mode.ReturnFalse);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(token)));
        vault.deposit(1_000e18);
        assertTrue(_same(before, _snap(alice, alice)));

        // A token that says "true" without moving anything: the vault credits what arrived, which is zero.
        token.set(SwitchToken.Mode.Lie);
        vm.prank(alice);
        vault.deposit(1_000e18);
        assertEq(vault.balanceOf(alice), 0);
        assertEq(vault.totalDeposits(), 0);
        assertEq(token.balanceOf(address(vault)), 0);
    }

    /// Old-style tokens whose transfer returns nothing work for the full cycle.
    function test_A5_TokenWithoutReturnValue_FullCycle() public {
        NoReturnToken t = new NoReturnToken();
        QbVaultV1 v = new QbVaultV1(IERC20(address(t)), v65, v87, 100_000e18, 60 days);
        t.mint(alice, 10_000e18);
        bytes memory key = _register(v, alice, 65, SEED_A);
        vm.startPrank(alice);
        t.approve(address(v), type(uint256).max);
        v.deposit(5_000e18);
        vm.stopPrank();
        assertEq(v.balanceOf(alice), 5_000e18);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(v, 65, SEED_A, v.withdrawMessage(alice, alice, 1_000e18, dl));
        vm.prank(alice);
        v.withdraw(alice, 1_000e18, dl, key, sig);
        assertEq(v.balanceOf(alice), 4_000e18);
        assertEq(t.balanceOf(alice), 6_000e18);
        assertEq(t.balanceOf(address(v)), 4_000e18);
    }

    /// KNOWN LIMIT, recorded as a test so it cannot be forgotten: on withdrawal the vault trusts a
    /// token that returns `true`. A token that returns `true` without moving anything leaves the
    /// user debited in the vault while the tokens stay in the vault contract. No wrapper can
    /// detect that without comparing balances; QbVaultV1 compares balances on deposit only.
    /// The vault is meant for a plain token (fixed supply, no pause, no fee, no hooks).
    function test_A6_Limit_TokenThatLiesOnWithdrawIsNotDetected() public {
        bytes memory key = _register(vault, alice, 65, SEED_A);
        _deposit(alice, 5_000e18);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(vault, 65, SEED_A, vault.withdrawMessage(alice, alice, 1_000e18, dl));
        token.set(SwitchToken.Mode.Lie);
        vm.prank(alice);
        vault.withdraw(alice, 1_000e18, dl, key, sig);
        assertEq(vault.balanceOf(alice), 4_000e18, "debited");
        assertEq(token.balanceOf(alice), 5_000e18, "nothing arrived");
        assertEq(token.balanceOf(address(vault)), 5_000e18, "tokens still in the vault contract");
    }

    // =====================================================================
    // B. Too little gas
    // =====================================================================

    bytes4 immutable BAD_SIG = QbVaultV1.BadSignature.selector;

    struct Sweep {
        uint256 points;
        uint256 okCount;
        uint256 minOk; // smallest gas that completed
        uint256 maxFail; // largest gas that failed
        uint256 badSigCount; // failed with BadSignature although the signature is valid
        uint256 badSigMin;
        uint256 badSigMax;
        uint256 emptyCount; // failed with empty return data (out of gas in the vault itself)
        uint256 otherCount; // any other revert data
    }

    /// Calls `data` on the vault as `who` with exactly `gasLimit` gas for the vault frame, checks
    /// all-or-nothing against `before`/`expectedAfter`, then rolls the chain state back.
    function _probe(
        address who,
        address to,
        bytes memory data,
        uint256 gasLimit,
        Snap memory before,
        Sweep memory s,
        bool isRegister
    ) internal {
        uint256 id = vm.snapshotState();
        vm.prank(who);
        (bool ok, bytes memory ret) = address(vault).call{gas: gasLimit}(data);
        Snap memory nowS = _snap(who, to);
        s.points++;
        if (ok) {
            s.okCount++;
            if (gasLimit < s.minOk) s.minOk = gasLimit;
            if (isRegister) {
                assertTrue(nowS.keyHash != bytes32(0), "register ok but no key stored");
            } else {
                assertEq(nowS.nonce, before.nonce + 1, "ok but nonce did not advance");
                assertEq(nowS.credited, before.credited - 1_000e18, "ok but not debited");
                assertEq(nowS.total, before.total - 1_000e18, "ok but total not reduced");
                assertEq(nowS.vaultBal, before.vaultBal - 1_000e18, "ok but tokens did not leave");
                assertEq(nowS.wallet, before.wallet + 1_000e18, "ok but tokens did not arrive");
            }
        } else {
            if (gasLimit > s.maxFail) s.maxFail = gasLimit;
            assertTrue(_same(before, nowS), "failed call left a trace");
            if (ret.length == 0) {
                s.emptyCount++;
            } else if (bytes4(ret) == BAD_SIG && ret.length == 4) {
                s.badSigCount++;
                if (gasLimit < s.badSigMin) s.badSigMin = gasLimit;
                if (gasLimit > s.badSigMax) s.badSigMax = gasLimit;
            } else {
                s.otherCount++;
            }
        }
        vm.revertToState(id);
    }

    function _newSweep() internal pure returns (Sweep memory s) {
        s.minOk = type(uint256).max;
        s.badSigMin = type(uint256).max;
    }

    function _report(string memory what, Sweep memory s) internal pure {
        console.log(what);
        console.log("  points probed            ", s.points);
        console.log("  completed                ", s.okCount);
        console.log("  smallest gas that completed", s.minOk);
        console.log("  largest gas that failed  ", s.maxFail);
        console.log("  failed as BadSignature   ", s.badSigCount);
        if (s.badSigCount > 0) {
            console.log("    from gas", s.badSigMin);
            console.log("    to gas  ", s.badSigMax);
        }
        console.log("  failed with empty data   ", s.emptyCount);
        console.log("  failed otherwise         ", s.otherCount);
    }

    /// Sweeps the gas given to a valid withdrawal from far too little to more than enough.
    /// `fineLo..fineHi` is swept in steps of `fineStep` around the point where it starts to work.
    function _sweepWithdraw(address who, uint8 level, bytes32 seed, uint256 top, uint256 coarseStep)
        internal
        returns (Sweep memory s, bytes memory data)
    {
        bytes memory key = _register(vault, who, level, seed);
        _deposit(who, 5_000e18);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(vault, level, seed, vault.withdrawMessage(who, who, 1_000e18, dl));
        data = abi.encodeCall(QbVaultV1.withdraw, (who, 1_000e18, dl, key, sig));
        Snap memory before = _snap(who, who);
        s = _newSweep();

        // coarse: from `top` down to 20,000
        for (uint256 g = top; g >= 20_000; g -= coarseStep) {
            _probe(who, who, data, g, before, s, false);
            if (g < coarseStep + 20_000) break;
        }
        // fine: every 250 gas across the band between the largest failure and the smallest success
        uint256 lo = s.maxFail;
        uint256 hi = s.minOk;
        assertTrue(hi != type(uint256).max, "never completed: top too low");
        assertTrue(lo < hi, "a smaller gas completed while a larger one failed");
        for (uint256 g = lo; g <= hi; g += 250) {
            _probe(who, who, data, g, before, s, false);
        }
        // every single gas value in the last 300 below the threshold
        uint256 edge = s.minOk;
        for (uint256 g = edge - 300; g <= edge + 20; g++) {
            _probe(who, who, data, g, before, s, false);
        }
        assertTrue(s.maxFail < s.minOk, "not monotonic: a failure above a success");
        assertEq(s.otherCount, 0, "unexpected revert data");

        // and for real, without rolling back: fail once just below the threshold, then send the
        // same signature again with enough gas
        vm.prank(who);
        (bool ok1,) = address(vault).call{gas: s.minOk - 1}(data);
        assertFalse(ok1, "expected the starved call to fail");
        assertTrue(_same(before, _snap(who, who)), "starved call left a trace");
        vm.prank(who);
        (bool ok2,) = address(vault).call{gas: top}(data);
        assertTrue(ok2, "same signature must still work after a starved attempt");
        assertEq(vault.nonces(who), 1);
        assertEq(vault.balanceOf(who), 4_000e18);
        assertEq(token.balanceOf(who), 6_000e18);
    }

    function test_B1_GasSweep_Withdraw87_AllOrNothing() public {
        (Sweep memory s,) = _sweepWithdraw(bob, 87, SEED_B, 2_000_000, 20_000);
        _report("withdraw, ML-DSA-87 (gas given to the vault call, intrinsic gas not included)", s);
    }

    function test_B2_GasSweep_Withdraw65_AllOrNothing() public {
        (Sweep memory s,) = _sweepWithdraw(alice, 65, SEED_A, 1_400_000, 20_000);
        _report("withdraw, ML-DSA-65 (gas given to the vault call, intrinsic gas not included)", s);
    }

    /// Registration under too little gas: either the key is stored or nothing is.
    function test_B3_GasSweep_Register87_AllOrNothing() public {
        (bytes memory key,) = _sign(vault, 87, SEED_B, hex"00");
        (, bytes memory sig) = _sign(vault, 87, SEED_B, vault.registerMessage(bob, 87, keccak256(key)));
        bytes memory data = abi.encodeCall(QbVaultV1.register, (87, key, sig));
        Snap memory before = _snap(bob, bob);
        Sweep memory s = _newSweep();
        for (uint256 g = 2_000_000; g >= 20_000; g -= 20_000) {
            _probe(bob, bob, data, g, before, s, true);
        }
        uint256 lo = s.maxFail;
        uint256 hi = s.minOk;
        assertTrue(hi != type(uint256).max && lo < hi);
        for (uint256 g = lo; g <= hi; g += 250) {
            _probe(bob, bob, data, g, before, s, true);
        }
        assertTrue(s.maxFail < s.minOk);
        assertEq(s.otherCount, 0);
        _report("register, ML-DSA-87 (gas given to the vault call, intrinsic gas not included)", s);

        vm.prank(bob);
        (bool ok1,) = address(vault).call{gas: s.minOk - 250}(data);
        assertFalse(ok1);
        assertEq(vault.pqKeyHash(bob), bytes32(0));
        vm.prank(bob);
        (bool ok2,) = address(vault).call{gas: 2_000_000}(data);
        assertTrue(ok2);
        assertEq(vault.levelOf(bob), 87);
    }

    /// The verifier on its own under too little gas: it never answers `true` early. A starved
    /// call either runs out of gas or, if it got far enough to answer, answers the truth.
    function test_B4_VerifierAlone_NeverSaysTrueOnTooLittleGas() public {
        (bytes memory key,) = _sign(vault, 87, SEED_B, hex"00");
        bytes memory m = hex"51626272656c6c69756d"; // "Qbrellium"
        (, bytes memory sig) = _sign(vault, 87, SEED_B, m);
        bytes memory data = abi.encodeCall(IMLDSAVerifier.verify, (key, m, sig, vault.CONTEXT()));
        // a forged signature: one byte flipped
        bytes memory bad = bytes.concat(sig);
        bad[100] = bytes1(uint8(bad[100]) ^ 0x01);
        bytes memory dataBad = abi.encodeCall(IMLDSAVerifier.verify, (key, m, bad, vault.CONTEXT()));

        uint256 trueCount;
        uint256 minTrue = type(uint256).max;
        uint256 maxNotTrue;
        for (uint256 g = 2_000_000; g >= 20_000; g -= 10_000) {
            (bool ok, bytes memory ret) = address(v87).staticcall{gas: g}(data);
            bool saysTrue = ok && ret.length == 32 && abi.decode(ret, (bool));
            if (saysTrue) {
                trueCount++;
                if (g < minTrue) minTrue = g;
            } else if (g > maxNotTrue) {
                maxNotTrue = g;
            }
            // the forged one must never be accepted, at any gas
            (bool okB, bytes memory retB) = address(v87).staticcall{gas: g}(dataBad);
            assertFalse(okB && retB.length == 32 && abi.decode(retB, (bool)), "forged signature accepted");
        }
        assertTrue(trueCount > 0, "valid signature never accepted");
        assertTrue(maxNotTrue < minTrue, "verifier answer is not monotonic in gas");
        console.log("verifier 87 alone: smallest gas (10k steps) that answered true", minTrue);
        console.log("verifier 87 alone: largest gas (10k steps) that did not       ", maxNotTrue);
    }
}
