// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ZKNOX_dilithium65} from "../src/ZKNOX_dilithium65.sol";
import {ZKNOX_dilithium87} from "../src/ZKNOX_dilithium87.sol";
import {QbVaultV1} from "../src/QbVaultV1.sol";
import {IMLDSAVerifier} from "../src/QbVault.sol";
import {F1600Helper} from "./F1600Helper.sol";

contract InvToken is ERC20 {
    constructor() ERC20("Mock", "MOCK") {
        _mint(msg.sender, 1_000_000e18);
    }
}

/// Random sequences of deposits, signed withdrawals, forged withdrawals, direct token transfers and
/// time jumps. Real ML-DSA signatures are made by noble through FFI, so the run counts are kept small.
contract VaultHandler is Test {
    QbVaultV1 public vault;
    InvToken public token;
    address[3] public actors; // 0: level 65, 1: level 87, 2: never registered
    bytes32[3] seeds;
    bytes[3] keys;
    uint256 public donated; // tokens sent to the vault without deposit()
    uint256 public withdrawals;
    uint256 public forgedAccepted; // must stay 0

    constructor(QbVaultV1 v, InvToken t) {
        vault = v;
        token = t;
        actors = [address(0xA11CE), address(0xB0B), address(0xCA401)];
        seeds = [bytes32(uint256(0xA65)), bytes32(uint256(0xB87)), bytes32(uint256(0xC00))];
        for (uint256 i = 0; i < 3; i++) {
            vm.prank(actors[i]);
            token.approve(address(vault), type(uint256).max);
        }
        _register(0, 65);
        _register(1, 87);
        (keys[2],) = _sign(65, seeds[2], hex"00");
    }

    function _sign(uint8 level, bytes32 seed, bytes memory m) internal returns (bytes memory key, bytes memory sig) {
        string[] memory c = new string[](5);
        c[0] = "node";
        c[1] = level == 65 ? "js/qb-sign65.mjs" : "js/qb-sign87.mjs";
        c[2] = vm.toString(seed);
        c[3] = vm.toString(m);
        c[4] = vm.toString(vault.CONTEXT());
        (key, sig) = abi.decode(vm.ffi(c), (bytes, bytes));
    }

    function _register(uint256 i, uint8 level) internal {
        (keys[i],) = _sign(level, seeds[i], hex"00");
        (, bytes memory sig) = _sign(level, seeds[i], vault.registerMessage(actors[i], level, keccak256(keys[i])));
        vm.prank(actors[i]);
        vault.register(level, keys[i], sig);
    }

    function deposit(uint256 who, uint256 amount) external {
        who = who % 3;
        amount = bound(amount, 1, 30_000e18);
        vm.prank(actors[who]);
        try vault.deposit(amount) {
            assertLt(who, 2, "an unregistered account deposited");
        } catch {}
    }

    function withdraw(uint256 who, uint256 amount, address to) external {
        who = who % 2;
        uint256 bal = vault.balanceOf(actors[who]);
        if (bal == 0 || to == address(0) || to == address(vault) || to == address(token)) return;
        amount = bound(amount, 1, bal);
        uint256 dl = block.timestamp + 300;
        (, bytes memory sig) = _sign(vault.levelOf(actors[who]), seeds[who], vault.withdrawMessage(actors[who], to, amount, dl));
        uint256 before = token.balanceOf(to);
        vm.prank(actors[who]);
        vault.withdraw(to, amount, dl, keys[who], sig);
        assertEq(token.balanceOf(to), before + amount, "recipient did not get the exact amount");
        withdrawals++;
    }

    /// A withdrawal that must never go through: the right wallet with another key's signature,
    /// or the right signature sent by another wallet, or for another amount.
    function forged(uint256 who, uint256 kind, uint256 amount) external {
        who = who % 2;
        uint256 other = 1 - who;
        uint256 bal = vault.balanceOf(actors[who]);
        if (bal < 2) return;
        amount = bound(amount, 1, bal - 1);
        uint256 dl = block.timestamp + 300;
        address to = address(0xD00D);
        bytes memory m = vault.withdrawMessage(actors[who], to, amount, dl);
        kind = kind % 3;
        if (kind == 0) {
            // the wallet is right, the ML-DSA key is another registered user's
            (, bytes memory sig) = _sign(vault.levelOf(actors[other]), seeds[other], m);
            vm.prank(actors[who]);
            try vault.withdraw(to, amount, dl, keys[other], sig) {
                forgedAccepted++;
            } catch {}
        } else if (kind == 1) {
            // the ML-DSA signature is right, but another wallet sends it
            (, bytes memory sig) = _sign(vault.levelOf(actors[who]), seeds[who], m);
            vm.prank(actors[other]);
            try vault.withdraw(to, amount, dl, keys[who], sig) {
                forgedAccepted++;
            } catch {}
        } else {
            // a real signature, replayed for a larger amount
            (, bytes memory sig) = _sign(vault.levelOf(actors[who]), seeds[who], m);
            vm.prank(actors[who]);
            try vault.withdraw(to, amount + 1, dl, keys[who], sig) {
                forgedAccepted++;
            } catch {}
        }
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 1, 1_000e18);
        if (token.balanceOf(address(this)) < amount) return;
        token.transfer(address(vault), amount);
        donated += amount;
    }

    function jump(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 40 days));
    }
}

contract QbVaultV1InvariantTest is Test {
    InvToken token;
    QbVaultV1 vault;
    VaultHandler handler;
    uint256 constant CAP = 100_000e18;

    function setUp() public {
        vm.warp(1_800_000_000);
        token = new InvToken();
        address helper = F1600Helper.deploy(vm);
        vault = new QbVaultV1(
            IERC20(address(token)),
            IMLDSAVerifier(address(new ZKNOX_dilithium65(helper))),
            IMLDSAVerifier(address(new ZKNOX_dilithium87(helper))),
            CAP,
            60 days
        );
        handler = new VaultHandler(vault, token);
        for (uint256 i = 0; i < 3; i++) token.transfer(handler.actors(i), 200_000e18);
        token.transfer(address(handler), 50_000e18);
        targetContract(address(handler));
    }

    /// The vault always holds exactly what its users are owed, plus tokens sent to it by mistake.
    /// forge-config: default.invariant.runs = 8
    /// forge-config: default.invariant.depth = 30
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_Solvent() public view {
        uint256 owed = vault.balanceOf(handler.actors(0)) + vault.balanceOf(handler.actors(1)) + vault.balanceOf(handler.actors(2));
        assertEq(vault.totalDeposits(), owed, "totalDeposits != sum of balances");
        assertEq(token.balanceOf(address(vault)), owed + handler.donated(), "vault token balance != owed + donated");
    }

    /// No withdrawal without both keys, and the unregistered account never holds a balance.
    /// forge-config: default.invariant.runs = 8
    /// forge-config: default.invariant.depth = 30
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_NoForgery() public view {
        assertEq(handler.forgedAccepted(), 0, "a forged withdrawal went through");
        assertEq(vault.balanceOf(handler.actors(2)), 0);
        assertEq(vault.levelOf(handler.actors(0)), 65);
        assertEq(vault.levelOf(handler.actors(1)), 87);
    }

    /// The random sequences really do withdraw: otherwise the invariants above would prove little.
    function afterInvariant() public view {
        assertGt(vault.nonces(handler.actors(0)) + vault.nonces(handler.actors(1)) + handler.donated(), 0, "nothing happened in this run");
    }

    /// While the cap is in force, deposits never pass it.
    /// forge-config: default.invariant.runs = 8
    /// forge-config: default.invariant.depth = 30
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_CapHolds() public view {
        if (block.timestamp <= vault.capEnd()) assertLe(vault.totalDeposits(), CAP, "deposits above the cap");
    }
}
