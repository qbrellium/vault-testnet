# Qbrellium Vault deploy page (testnet only)

`dist/qbrellium-vault-deploy.html` (173,315 bytes, sha256 `ff8ae1ff01ef053895c9faac8d4985cfe51385f81755ae2719e7e100df31e7af`):
one self-contained page that deploys, through the user's wallet on Base Sepolia, the Keccak helper, the ML-DSA-65
and ML-DSA-87 verifiers (ZKNox, experimental, not audited), a no-value test token VTEST with an open faucet
(100 per address per day, no premint, no owner) and QbVaultV1 (cap 100,000 tokens for 60 days).
No private key is used outside the wallet. No network requests of its own (CSP).

All deployments go through the deterministic deployment proxy `0x4e59b44847b379578588920cA78FbF26c0B4956C`.
Helper and verifiers use salt 0, so their address depends only on their code; if code is already there it is reused
(CREATE2 guarantees it is the same code). Token and vault use a random salt, kept for as long as the page is open,
so pressing Deploy again after a failed step continues with the same addresses. After deploying, the page checks the helper
code hash, that both verifiers point to the helper, and that the vault points to the token and both verifiers,
then prints a JSON record.

Bytecode: `src/data.json` (sha256 `c8b80cd7fd799dba47bf3875f2a2d6a69e0166007babd19eec749cf507f265c4`) built by
`extract.mjs` from a clean forge build of the ZKNox checkout with solc 0.8.30+commit.73712a01. The same build passes
262 of 262 tests. `QbFaucetToken.sol` is the token source.

Repeat: `ln -s ../vault-app/node_modules node_modules` (after `npm install` in `vault-app`),
`node extract.mjs <checkout>`, `node build.mjs` (twice gives the same sha256),
`python3 test/e2e.test.py` on `anvil --hardfork osaka --chain-id 84532 --port 8570` (16 checks: 5 transactions on the
first run, 2 on the second with helper and verifiers reused, and a refused vault transaction followed by a retry). Then the Vault page end-to-end against the deployed
vault: 70 of 70.
