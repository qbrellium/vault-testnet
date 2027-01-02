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
forge test --use 0.8.30 --match-contract "QbVaultV1Test|QbVaultV1InvariantTest|QbFaucetTokenTest|QbVaultAppInteropTest"
```

Expected: 19 vault tests, 3 vault invariants, 8 faucet token tests, 3 page-to-contract interop tests, all passing.

The invariants (`test/QbVaultV1.invariant.t.sol`) run random sequences of deposits, signed withdrawals, forged
withdrawals, direct token transfers and time jumps, and check after every call that the vault holds exactly what
its users are owed (plus tokens sent to it by mistake), that no forged withdrawal went through, and that deposits
stay under the cap while it is in force. The signatures are real ML-DSA signatures made through FFI, so the
sequences are short: 8 runs of 30 calls per invariant.
The tests sign through FFI (`js/qb-sign65.mjs`, `js/qb-sign87.mjs`), which the checkout's `foundry.toml` allows.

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
