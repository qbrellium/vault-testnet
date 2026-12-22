// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title Vault test token with an open faucet (TESTNET ONLY, no value)
/// @notice Anyone can claim a small amount once a day to try the vault on Base Sepolia.
///         It is not QBRM and never will be. No owner, no premint, no admin function.
///         Supply is unlimited on purpose: the token is worthless and exists only for testing.
contract QbFaucetToken is ERC20 {
    uint256 public constant CLAIM_AMOUNT = 100e18;
    uint256 public constant CLAIM_INTERVAL = 1 days;

    /// @notice Earliest time each address may claim again (0 = has never claimed).
    mapping(address => uint256) public nextClaimAt;

    error ClaimTooSoon(uint256 nextClaimAt);

    constructor() ERC20("Vault Test Token (no value)", "VTEST") {}

    /// @notice Mints CLAIM_AMOUNT to the caller, at most once per CLAIM_INTERVAL.
    function claim() external {
        uint256 next = nextClaimAt[msg.sender];
        if (block.timestamp < next) revert ClaimTooSoon(next);
        nextClaimAt[msg.sender] = block.timestamp + CLAIM_INTERVAL;
        _mint(msg.sender, CLAIM_AMOUNT);
    }
}
