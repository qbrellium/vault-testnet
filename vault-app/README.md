# Qbrellium Vault page (v1, testnet only)

One self-contained HTML file: `dist/qbrellium-vault.html` (81,163 bytes). It talks to `QbVaultV1`
through the user's wallet only. Content-Security-Policy blocks every network request of its own; keys and
phrases live only in page memory and are never stored. NOT AUDITED.

Flow: connect (Base Sepolia only) -> paste vault address -> get test tokens from the faucet (shown only when
the vault's token is the faucet token) -> choose ML-DSA-65 or ML-DSA-87 (permanent) -> 24-word phrase shown ->
words hidden -> user types all 24 back from paper -> key registered with a proof-of-key signature ->
deposit (approves exactly the amount) -> withdraw: type the 24 words, the level is read from the vault, the
key must match the on-chain fingerprint before anything is signed; the signature is valid 5 minutes.

The ML-DSA seed is the 256-bit BIP-39 entropy of the 24-word phrase (English list). The same phrase gives a
different key at another level, which is why the page always takes the level from the contract.

Files: `src/core.mjs` (pure functions), `src/app.mjs` (wallet and UI), `template.html`, `build.mjs`,
`cli.mjs` (for the contract interop test only), `src/vendor/` (ZKNoxHQ/ETHDILITHIUM key encoders, MIT;
the only change: `ethers` replaced by `ethers-shim.mjs`, since only `hexlify` is used).

How to repeat:

```
npm install
ZKNOX_DIR=<ZKNox checkout> npm test   # 13 core tests (key bytes equal the ZKNox signer; calldata equals cast)
npm run build                         # two builds give the same sha256
# browser end-to-end: anvil --hardfork osaka --chain-id 84532 --port 8570, then
#   python3 ../vault-deploy/test/e2e.test.py     (deploys everything, prints the vault address)
#   python3 test/e2e.test.py <vault address>     (40 checks, both levels)
```

Results 22 Dec 2026, local only: 13/13 core, 3/3 contract interop, 40/40 browser. Transaction data measured
in the browser test: register 41,604 B (65) / 72,484 B (87); withdraw 41,668 B (65) / 72,548 B (87).
sha256 `dist/qbrellium-vault.html`: 99a48abda7808fae31266dda363a4f6b8502e3659f3e5ca749a4d5336cefb590

Run by hand on Base Sepolia with two wallets, both at ML-DSA-65: the MetaMask extension in desktop Chrome and
MetaMask Mobile (in-app browser). Other wallets are not confirmed. A link may carry the vault address after `#`;
it only fills the address box.

Limits: the user copies the words by hand; the page cannot force a safe backup. Clearing the key from page
memory does not guarantee the browser drops every copy. Libraries: @noble/post-quantum 0.8.0,
@noble/hashes 2.0.1, @scure/bip39 2.0.1 (pinned in package-lock.json). Verifiers: ZKNox code, experimental and
unaudited by its authors. No mainnet before an outside audit.
