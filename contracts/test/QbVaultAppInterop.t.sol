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

contract MockTokenApp is ERC20 {
    constructor() ERC20("Mock", "MOCK") {
        _mint(msg.sender, 1_000_000e18);
    }
}

/// The Vault page's own code (vault-app/src/core.mjs, through cli.mjs) against QbVaultV1:
/// a 24-word phrase, both levels, register then withdraw.
contract QbVaultAppInteropTest is Test {
    MockTokenApp token;
    QbVaultV1 vault;
    string constant PHRASE_A =
        "legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title";
    string constant PHRASE_B =
        "letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless";

    function setUp() public {
        vm.warp(1_800_000_000);
        token = new MockTokenApp();
        address helper = F1600Helper.deploy(vm);
        vault = new QbVaultV1(
            IERC20(address(token)),
            IMLDSAVerifier(address(new ZKNOX_dilithium65(helper))),
            IMLDSAVerifier(address(new ZKNOX_dilithium87(helper))),
            100_000e18,
            60 days
        );
    }

    function _cli(string memory action, uint8 level, string memory phrase, address who, address to, uint256 amount, uint256 deadline)
        internal
        returns (bytes memory pk, bytes memory sig)
    {
        string[] memory c = new string[](12);
        c[0] = "node";
        c[1] = vm.envOr("QB_VAULT_APP_CLI", string("../vault-app/cli.mjs"));
        c[2] = action;
        c[3] = vm.toString(uint256(level));
        c[4] = phrase;
        c[5] = vm.toString(block.chainid);
        c[6] = vm.toString(address(vault));
        c[7] = vm.toString(who);
        c[8] = vm.toString(to);
        c[9] = vm.toString(amount);
        c[10] = vm.toString(vault.nonces(who));
        c[11] = vm.toString(deadline);
        (pk, sig) = abi.decode(vm.ffi(c), (bytes, bytes));
    }

    function _flow(address who, uint8 level, string memory phrase) internal {
        token.transfer(who, 1_000e18);
        (bytes memory pk, bytes memory rsig) = _cli("register", level, phrase, who, who, 0, 0);
        vm.prank(who);
        vault.register(level, pk, rsig);
        assertEq(vault.levelOf(who), level);
        vm.startPrank(who);
        token.approve(address(vault), type(uint256).max);
        vault.deposit(400e18);
        vm.stopPrank();
        uint256 dl = block.timestamp + 300;
        (, bytes memory wsig) = _cli("withdraw", level, phrase, who, who, 150e18, dl);
        vm.prank(who);
        vault.withdraw(who, 150e18, dl, pk, wsig);
        assertEq(vault.balanceOf(who), 250e18);
        assertEq(token.balanceOf(who), 750e18);
    }

    function test_PageLevel65() public {
        _flow(address(0xA65), 65, PHRASE_A);
    }

    function test_PageLevel87() public {
        _flow(address(0xB87), 87, PHRASE_B);
    }

    function test_SamePhraseDifferentLevelIsADifferentKey() public {
        (bytes memory pk65,) = _cli("register", 65, PHRASE_A, address(1), address(1), 0, 0);
        (bytes memory pk87,) = _cli("register", 87, PHRASE_A, address(1), address(1), 0, 0);
        assertTrue(keccak256(pk65) != keccak256(pk87));
    }
}
