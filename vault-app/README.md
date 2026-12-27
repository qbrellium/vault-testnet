# Qbrellium Vault page (v1, testnet only)

One self-contained HTML file: `dist/qbrellium-vault.html` (67,517 bytes). It talks to `QbVaultV1`
through the user's wallet only. Content-Security-Policy blocks every network request of its own; keys and
backup codes live only in page memory and are never stored. NOT AUDITED.

Flow: connect (Base Sepolia only; if the wallet lacks the network the page asks it to add it) -> paste vault address -> get test tokens from the faucet (shown only when
the vault's token is the faucet token) -> choose ML-DSA-65 or ML-DSA-87 (permanent) -> backup code shown
(14 groups of 4) -> code hidden -> user types it back from paper; a mismatch names the wrong groups -> key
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
ZKNOX_DIR=<ZKNox checkout> npm test   # 17 core tests (key bytes equal the ZKNox signer; calldata equals cast)
npm run build                         # two builds give the same sha256
# browser end-to-end: anvil --hardfork osaka --chain-id 84532 --port 8570, then
#   python3 ../vault-deploy/test/e2e.test.py     (deploys everything, prints the vault address)
#   python3 test/e2e.test.py <vault address>     (48 checks, both levels; the file's header shows how to run them on a fork of Base Sepolia)
```

Results 27 Dec 2026: 17/17 core, 3/3 contract interop, 48/48 browser on a local chain, 48/48 browser against the
contracts deployed on Base Sepolia (local fork, nothing sent to the real network). Transaction data measured
in the browser test: register 41,604 B (65) / 72,484 B (87); withdraw 41,668 B (65) / 72,548 B (87).
sha256 `dist/qbrellium-vault.html`: 15e321168367243e95221c8fa4a04babf49a766afac380737fb8a79235b9130d

Run by hand on Base Sepolia with two wallets: the MetaMask extension in desktop Chrome (ML-DSA-65 and 87) and
MetaMask Mobile (in-app browser, ML-DSA-65). Those runs used the earlier 24-word build; this build has not been
run by hand yet. Other wallets are not confirmed. A link may carry the vault address after `#`;
it only fills the address box.

Limits: the user copies the code by hand; the page cannot force a safe backup. Clearing the key from page
memory does not guarantee the browser drops every copy. Libraries: @noble/post-quantum 0.8.0,
@noble/hashes 2.0.1, @scure/base 2.0.0 (pinned in package-lock.json; @scure/bip39 2.0.1 for the conversion tool only). Verifiers: ZKNox code, experimental and
unaudited by its authors. No mainnet before an outside audit.
