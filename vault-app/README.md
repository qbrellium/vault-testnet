# Qbrellium Vault page (v1, testnet only)

One self-contained HTML file: `dist/qbrellium-vault.html` (74,721 bytes). It talks to `QbVaultV1`
through the user's wallet only. Content-Security-Policy blocks every network request of its own; keys and
backup codes live only in page memory and are never stored. NOT AUDITED.

Flow: connect (Base Sepolia only; if the wallet lacks the network the page asks it to add it) -> paste vault address
(the page compares the contract's code and its two verifiers with the published builds; without a match it shows a
warning and only lets the user withdraw) -> get test tokens from the faucet (shown only when
the vault's token is the faucet token) -> choose ML-DSA-65 or ML-DSA-87 (permanent) -> backup code shown
(14 groups of 4) -> code hidden -> user types it back from paper; a mismatch names the wrong groups; on a match the
typed code is cleared at once and a failed registration is retried without typing -> key
registered with a proof-of-key signature -> deposit (approves exactly the amount) -> withdraw: type the code,
the level is read from the vault, the key must match the on-chain fingerprint before anything is signed; the
signature is valid 5 minutes.

The ML-DSA seed is 32 bytes from the browser's cryptographic random generator. The backup code is the seed plus
3 check bytes (first bytes of SHA-256 over a fixed tag and the seed) in Crockford base32, 56 characters. The page
holds no word list. The same code gives a different key at another level, which is why the page always takes the
level from the contract. Builds before 26 Dec 2026 wrote the same seed as 24 words (BIP-39);
`tools/words-to-code.mjs` converts such a backup offline, and `tools/legacy-words.mjs` is used by nothing else.

Files: `src/core.mjs` (pure functions), `src/app.mjs` (wallet and UI), `template.html`, `build.mjs`,
`cli.mjs` (for the contract interop test only), `tools/` (conversion of older backups), `src/vendor/` (ZKNoxHQ/ETHDILITHIUM key encoders, MIT;
the only change: `ethers` replaced by `ethers-shim.mjs`, since only `hexlify` is used).

How to repeat:

```
npm install
ZKNOX_DIR=<ZKNox checkout> npm test   # 23 core tests (key bytes equal the ZKNox signer; calldata equals cast; vault code constant equals the forge artifact)
npm run build                         # two builds give the same sha256
# browser end-to-end: anvil --hardfork osaka --chain-id 84532 --port 8570, then
#   python3 ../vault-deploy/test/e2e.test.py     (deploys everything, prints the vault address)
#   python3 test/e2e.test.py <vault address>     (72 checks, both levels; the file's header shows how to run them on a fork of Base Sepolia)
```

Results 2 Jan 2027: 23/23 core, 3/3 contract interop, 72/72 browser on a local chain, 72/72 browser against the
contracts deployed on Base Sepolia (local fork, nothing sent to the real network). Transaction data measured
in the browser test: register 41,604 B (65) / 72,484 B (87); withdraw 41,668 B (65) / 72,548 B (87).
sha256 `dist/qbrellium-vault.html`: a196642818f9c336a5ab5d5f8139b4b898537af1de9f565324c87dae7d5f4338

Run by hand on Base Sepolia with two wallets: the MetaMask extension in desktop Chrome (ML-DSA-65 and 87, also
with the backup-code build of 27 Dec 2026) and MetaMask Mobile (in-app browser, ML-DSA-65, earlier 24-word build).
ML-DSA-87 has not gone through on MetaMask Mobile: three attempts went to the wallet's gas sponsor, whose
transaction would be above the network's size limit (`TX_SIZE_LIMIT` and `sponsoredSize` in `src/core.mjs`; the
numbers are in `contracts/README.md`). This
build (1 Jan 2027) has not been run by hand yet. Rabby Mobile on Android ran the full ML-DSA-65 cycle with the
backup-code build of 27 Dec 2026, paying the fee in ETH; its confirmation screen stopped responding on the ML-DSA-87 transaction and nothing was sent. Other wallets
are not confirmed.

The page also follows the wallet: on `accountsChanged` it removes the loaded key and shows the new account. It
reads the account's code and, for an EIP-7702 smart account, says that wallets then tend to use a gas sponsor.
The vault code check uses `VAULT_CODE` and `VERIFIER_CODE_HASH` in `src/core.mjs`; a vault compiled with other
settings does not match, and whoever builds one changes those constants in their own build of the page. A link may carry the vault address after `#`;
it only fills the address box.

Limits: the user copies the code by hand; the page cannot force a safe backup. Clearing the key from page
memory does not guarantee the browser drops every copy. Libraries: @noble/post-quantum 0.8.0,
@noble/hashes 2.0.1, @scure/base 2.0.0 (pinned in package-lock.json; @scure/bip39 2.0.1 for the conversion tool only). Verifiers: ZKNox code, experimental and
unaudited by its authors. No mainnet before an outside audit.
