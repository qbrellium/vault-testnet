// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {Test} from "forge-std/Test.sol";
import {QbFaucetToken} from "../src/QbFaucetToken.sol";

contract QbFaucetTokenTest is Test {
    QbFaucetToken t;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);

    function setUp() public {
        vm.warp(1_800_000_000);
        t = new QbFaucetToken();
    }

    function test_StartsEmptyAndSaysNoValue() public view {
        assertEq(t.totalSupply(), 0);
        assertEq(t.name(), "Vault Test Token (no value)");
        assertEq(t.symbol(), "VTEST");
        assertEq(t.decimals(), 18);
    }

    function test_ClaimGivesAmountToCaller() public {
        vm.prank(alice);
        t.claim();
        assertEq(t.balanceOf(alice), 100e18);
        assertEq(t.totalSupply(), 100e18);
        assertEq(t.nextClaimAt(alice), block.timestamp + 1 days);
    }

    function test_SecondClaimSameDayReverts() public {
        vm.startPrank(alice);
        t.claim();
        uint256 next = t.nextClaimAt(alice);
        vm.warp(block.timestamp + 1 days - 1);
        vm.expectRevert(abi.encodeWithSelector(QbFaucetToken.ClaimTooSoon.selector, next));
        t.claim();
        vm.stopPrank();
        assertEq(t.balanceOf(alice), 100e18);
    }

    function test_ClaimAgainAfterOneDay() public {
        vm.startPrank(alice);
        t.claim();
        vm.warp(block.timestamp + 1 days);
        t.claim();
        vm.stopPrank();
        assertEq(t.balanceOf(alice), 200e18);
    }

    function test_OneUsersClaimDoesNotBlockAnother() public {
        vm.prank(alice);
        t.claim();
        vm.prank(bob);
        t.claim();
        assertEq(t.balanceOf(bob), 100e18);
        assertEq(t.totalSupply(), 200e18);
    }

    function test_ClaimCannotMintToSomeoneElse() public {
        // claim() takes no argument: the only receiver is the caller
        vm.prank(alice);
        t.claim();
        assertEq(t.balanceOf(bob), 0);
    }

    function test_TransfersWorkLikeAnyErc20() public {
        vm.prank(alice);
        t.claim();
        vm.prank(alice);
        t.transfer(bob, 40e18);
        assertEq(t.balanceOf(alice), 60e18);
        assertEq(t.balanceOf(bob), 40e18);
    }

    function testFuzz_ClaimTiming(uint32 wait) public {
        vm.startPrank(alice);
        t.claim();
        vm.warp(block.timestamp + wait);
        if (wait < 1 days) {
            vm.expectRevert();
            t.claim();
        } else {
            t.claim();
            assertEq(t.balanceOf(alice), 200e18);
        }
        vm.stopPrank();
    }
}
