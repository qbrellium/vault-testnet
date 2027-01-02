# Contracts

- `src/QbVaultV1.sol`: the two-key vault. A withdrawal needs the wallet's own transaction (`msg.sender`) and an
  ML-DSA signature (FIPS 204) at the level the account chose at registration, 65 or 87. No owner, no pause, no
  upgrade, no key change, no key recovery.
- `src/QbVault.sol`: the earlier v0 vault. It is superseded and is here only because `QbVaultV1` imports the
  verifier interface from it.
- `src/QbFaucetToken.sol`: a test token with no value. Anyone can claim 100 per day. No owner, no premint.

The ML-DSA verifiers are not in this repository. They are ZKNoxHQ/ETHDILITHIUM, compiled as published.
That code is labelled experimental by its authors and has not been audited.

## Run the tests

The tests run inside a checkout of the verifier repository, because they call the real verifiers.

```
git clone https://github.com/ZKNoxHQ/ETHDILITHIUM && cd ETHDILITHIUM
git checkout 3c8a728c            # the commit these tests were run against
forge install OpenZeppelin/openzeppelin-contracts@v5.4.0
cp <this repo>/contracts/remappings.txt .
cp <this repo>/contracts/src/*.sol src/
cp <this repo>/contracts/test/*.sol test/
cp <this repo>/contracts/js/*.mjs js/ && (cd js && npm install)
export QB_VAULT_APP_CLI=<this repo>/vault-app/cli.mjs    # after npm install in vault-app
forge test --use 0.8.30 --match-contract "QbVaultV1Test|QbVaultV1InvariantTest|QbVaultV1FailureTest|QbFaucetTokenTest|QbVaultAppInteropTest"
```

Expected: 19 vault tests, 3 vault invariants, 10 failure-mode tests, 8 faucet token tests, 3 page-to-contract interop
tests, all passing.

The invariants (`test/QbVaultV1.invariant.t.sol`) run random sequences of deposits, signed withdrawals, forged
withdrawals, direct token transfers and time jumps, and check after every call that the vault holds exactly what
its users are owed (plus tokens sent to it by mistake), that no forged withdrawal went through, and that deposits
stay under the cap while it is in force. The signatures are real ML-DSA signatures made through FFI, so the
sequences are short: 8 runs of 30 calls per invariant.
The tests sign through FFI (`js/qb-sign65.mjs`, `js/qb-sign87.mjs`), which the checkout's `foundry.toml` allows.

## When a step fails half-way (2 Jan 2027)

Two cases: the token refuses the transfer, and the transaction gets too little gas for the ML-DSA check. The
property tested is the same in both: a call completes in full or changes nothing, and a signed withdrawal that
failed can be sent again until its deadline. Tests are in `test/QbVaultV1.failure.t.sol`, with real ML-DSA
signatures and the real verifiers. These are our own tests, not an audit.

### The token refuses the transfer (tests A1 to A6)

| Token behaviour | Result |
|---|---|
| `transfer` reverts on withdrawal (a paused token) | the withdrawal reverts with the token's error; vault balance, total and vault nonce are unchanged; the same signature completes once the token works again (levels 65 and 87) |
| `transfer` returns `false` on withdrawal | reverts with `SafeERC20FailedOperation`; same as above (levels 65 and 87) |
| `transfer` and `transferFrom` return nothing (old-style token) | deposit and withdrawal work |
| `transferFrom` reverts or returns `false` on deposit | the deposit reverts, nothing is credited |
| `transferFrom` returns `true` without moving anything, on deposit | the vault credits what arrived, which is zero |
| `transfer` returns `true` without moving anything, on withdrawal | **not detected**: the user is debited and the tokens stay in the vault contract |

The last row is a limit, kept as a test (A6). The vault compares balances on deposit only. It is written for a
plain token: fixed supply, no pause, no fee on transfer, no hooks.

### Too little gas (tests B1 to B4, and `js/qb-gas-sweep.mjs`)

In `register` and `withdraw` every storage write comes after the signature check, and a failed check reverts. So
a call that runs out of gas, in the verifier or later, reverts as a whole.

Local sweep, gas given to the vault call (the transaction's own intrinsic gas is not part of these numbers, and
storage is warm, so they are lower than on a network):

| Call | Gas values probed | Smallest gas that completed | Valid signature reported as `BadSignature` |
|---|---|---|---|
| withdraw, ML-DSA-87 | 502 | 1,381,820 | from 100,000 to 1,360,000 |
| withdraw, ML-DSA-65 | 472 | 997,250 | from 60,000 to 987,000 |
| register, ML-DSA-87 | 181 | 1,421,000 | from 100,000 to 1,380,000 |

The `BadSignature` ranges were probed in steps of 20,000 gas or finer; the threshold for withdrawals was probed at every
single gas value in the last 300. Every failure left balance, total, vault nonce and key unchanged, and after a
starved attempt the same signature completed. The ML-DSA-87 verifier on its own (B4) answered `true` for a valid
signature from between 1,230,000 and 1,240,000 gas upward, and never for a forged one at any gas.

One valid withdrawal sent as real transactions with different gas limits, against the code of the deployed vault
on a local anvil fork of Base Sepolia (block 79,830,101; nothing was sent to the public network):

| | ML-DSA-87 | ML-DSA-65 |
|---|---|---|
| Withdrawal calldata | 72,548 bytes | 41,668 bytes |
| Smallest gas limit the node includes (the EIP-7623 floor for this calldata) | 2,355,530 | 1,365,310 |
| Smallest gas limit that completes | 2,371,343 | 1,589,598 |
| Width of the range in which the transaction is included and fails | 15,813 gas | 224,288 gas |
| Gas limits probed: refused, included but failed, completed | 12, 93, 23 | 13, 96, 21 |
| What the failed ones report | out of gas, or a revert with empty data (the token call ran out of gas) | `BadSignature()` from the floor to about 1,556,000; above that, out of gas or a revert with empty data |
| State after every failed one | unchanged | unchanged |
| The same signature after a starved attempt | completed, 2,366,342 gas used | completed, 1,584,597 gas used |

What this shows, and its limits:

- No gas limit produced a half-done withdrawal. A failed transaction is still charged for its gas.
- With too little gas the vault can report `BadSignature` for a valid signature: `_check` cannot tell a verifier
  that ran out of gas from one that answered no. For a directly sent ML-DSA-65 withdrawal that range is about
  190,000 gas wide. For ML-DSA-87 the floor already leaves the verifier enough gas, so a directly sent transaction
  did not reach that case; a contract that forwards less gas to the vault does (local sweep above). A separate
  error for a failed verifier call is on the list for the next version of the contract.
- The floor and the threshold move by a few hundred gas from one signature to the next, because they depend on how
  many zero bytes the signature has. An earlier run at block 79,829,604 gave 2,355,260 and 2,371,767 for ML-DSA-87.
- anvil 1.5.1 took a transaction below the floor into its pool and never mined it, so the script reads "refused"
  from `eth_call` with the same gas limit. On the public node the floor for this withdrawal calldata was not probed
  separately; the probes of 1 Jan 2027 were for registration calldata.
- In our hand runs the wallets set the gas limit from their own estimate with a margin (Rabby: 1.5 times), which is
  well above the threshold.

To repeat the second table (the script refuses any client that is not anvil):

```
anvil --fork-url https://sepolia.base.org --chain-id 84532 --port 8571 --hardfork osaka --auto-impersonate
cd <ZKNox checkout>/js && node qb-gas-sweep.mjs http://127.0.0.1:8571 <vault address> 87    # or 65
```

## Measured gas (Base Sepolia, December 2026)

| Action | Level | Calldata | Gas |
|---|---|---|---|
| Register key | 65 | 85,028 B (through a sponsoring relayer, which roughly doubles calldata) | 3,208,389 |
| Withdraw | 65 | 41,668 B | 1,582,443 |
| Register key | 87 | 72,484 B | 2,380,317 |
| Withdraw | 87 | 72,548 B | 2,355,620 |

Deposits carry no ML-DSA signature.

Runs on 27 Dec 2026 with the backup-code page: register 65 through a sponsoring relayer 3,221,511 gas (85,028 B);
withdraw 65 through the relayer 3,234,385 gas (85,156 B); register 87 with the fee paid in ETH 2,377,968 gas
(72,484 B); withdraw 87 with the fee paid in ETH 2,386,890 gas (72,548 B). Through the relayer the same ML-DSA-87
transactions timed out.

Why: the relayed transaction calls MetaMask's delegation manager (`redeemDelegations`), and the vault call is in it
twice, once as the call to execute and once inside the signed delegation that pins that exact call. Measured on the
relayed ML-DSA-65 registration: 85,028 B = 2 x 41,604 B + 1,820 B. For ML-DSA-87 that gives 2 x 72,484 + 1,820 =
146,788 B of call data. Base Sepolia refuses a transaction above 131,072 B: probed on 1 Jan 2027 with unfunded
transactions, a 131,068 B transaction got "insufficient funds" (size accepted) and a 131,118 B one got "oversized
data: transaction size 131118, limit 131072". Sent directly, an ML-DSA-87 transaction is about 72.6 KB and fits.

Least gas: since EIP-7623 a transaction cannot be sent with less gas than its call data costs at 10 gas per token
(a zero byte is one token, any other byte four), plus 21,000. Measured on real transactions: ML-DSA-65 register
1,364,070 and withdraw 1,366,000; ML-DSA-87 register 2,355,370. On Base Sepolia an ML-DSA-87 registration offered
with a gas limit of 2,000,000 or 2,300,000 is answered "intrinsic gas too low". A wallet that replaces the page's
gas limit with a fixed 2,000,000 can therefore send ML-DSA-65 and not ML-DSA-87.

## Wycheproof vectors against a deployed verifier

`wycheproof/qb-wyche.mjs` turns the ML-DSA verify vectors of C2SP/wycheproof into calls of `verify(pk, m, sig, ctx)`;
`wycheproof/qb-wyche-run.py` sends them to a deployed verifier as `eth_call` (nothing is written to the chain) and
compares each answer with the expected one.

```
cp <this repo>/contracts/wycheproof/qb-wyche.mjs <ZKNox checkout>/js/ && cd <ZKNox checkout>/js
node qb-wyche.mjs 65 <path to>/mldsa_65_verify_test.json calls65.json
python3 <this repo>/contracts/wycheproof/qb-wyche-run.py calls65.json <verifier address> https://sepolia.base.org report65.json
```

Result on 26 Dec 2026 against the verifiers behind the public test vault (read them with `verifier65()` and
`verifier87()`): level 65, 206 of 206 as expected (79 valid accepted, 127 invalid refused); level 87, 237 of 237
(71 valid accepted, 166 invalid refused). Four vectors per level have a public key of the wrong length and cannot be
expanded into a call. Level 44 was not run. This is a vector test of code its authors label experimental; it is
not an audit.
