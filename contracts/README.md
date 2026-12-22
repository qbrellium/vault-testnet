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
forge test --use 0.8.30 --match-contract "QbVaultV1Test|QbFaucetTokenTest|QbVaultAppInteropTest"
```

Expected: 19 vault tests, 8 faucet token tests, 3 page-to-contract interop tests, all passing.
The tests sign through FFI (`js/qb-sign65.mjs`, `js/qb-sign87.mjs`), which the checkout's `foundry.toml` allows.

## Measured gas (Base Sepolia, December 2026)

| Action | Level | Calldata | Gas |
|---|---|---|---|
| Register key | 65 | 85,028 B (through a sponsoring relayer, which roughly doubles calldata) | 3,208,389 |
| Withdraw | 65 | 41,668 B | 1,582,443 |
| Register key | 87 | 72,484 B | 2,380,317 |
| Withdraw | 87 | 72,548 B | 2,355,620 |

Deposits carry no ML-DSA signature.
