# Qbrellium Vault (testnet)

A vault contract for Base where a withdrawal needs two signatures: the normal wallet signature and a
post-quantum ML-DSA signature (FIPS 204). This repository holds the contract, a single-file web page to use it,
a single-file page to deploy it, and the tests.

**Testnet only. Not audited. The test token has no value.**

## Limits, read these first

- The ML-DSA verifier is ZKNox's ETHDILITHIUM code. Its authors label it experimental. It has not been audited.
- The vault has no key change and no key recovery. If you lose the 24-word backup of your ML-DSA key, whatever
  you deposited stays in the vault for good.
- No mainnet deployment is planned before an external audit.
- The second signature protects tokens while they are in the vault. After a withdrawal they are protected by the
  receiving wallet's key alone.
- So far the page has been run with one wallet only: the MetaMask extension in desktop Chrome. Mobile wallets are
  not confirmed to work.
- We did not write any cryptography. Key generation and signing use @noble/post-quantum; verification uses ZKNox.

## Try it

1. Get Base Sepolia test ETH from a public faucet and add the Base Sepolia network to your wallet.
2. Open the deploy page (`docs/deploy.html`) and deploy your own set: helper, two verifiers, test token, vault.
   The helper and verifiers are reused if they are already on the network.
3. Open the vault page (`docs/vault.html`), paste your vault address, and press "Get test tokens".
4. Choose ML-DSA-65 or ML-DSA-87. The choice is permanent for that account.
5. Write the 24 words on paper, type them back, register, deposit, withdraw.

Both pages are single HTML files with no network requests of their own. You can save them and open them from disk
in a desktop browser.

## How it works

- `register(level, pk, sig)`: stores a fingerprint of your ML-DSA public key. The signature proves you hold the key.
- `deposit(amount)`: plain token transfer into the vault. No ML-DSA signature.
- `withdraw(to, amount, deadline, pk, sig)`: must come from your wallet and carry an ML-DSA signature over the
  withdrawal details. The signature is valid for at most 10 minutes and can be used once.
- ML-DSA-87 is the stronger level and costs more gas per withdrawal. Level 44 is not accepted.
- Your ML-DSA key comes from a 24-word phrase (BIP-39, 256 bits) that is separate from your wallet's phrase.

## What has been tested

| What | Result |
|---|---|
| Vault contract, local | 19 of 19 |
| Faucet token, local | 8 of 8 |
| Page code against the contract, local | 3 of 3 |
| Page logic | 13 of 13 |
| Vault page in a headless browser, both levels | 32 of 32 |
| Deploy page in a headless browser | 15 of 15 |
| Whole verifier checkout with our tests added (solc 0.8.30) | 259 of 259 |
| Vault and verifiers on Base Sepolia, both levels, by hand | register, deposit, withdraw done |

The faucet token and the faucet button are new and have been tested locally only.
Gas numbers are in `contracts/README.md`.

## Layout

- `contracts/`: Solidity sources and tests.
- `vault-app/`: source of the vault page.
- `vault-deploy/`: source of the deploy page.
- `docs/`: the built pages, ready for static hosting.
- `LICENSE`, `THIRD-PARTY-NOTICES.md`: MIT, and the notices of the code we build on.

## Builds can be repeated

`node build.mjs` in `vault-app` and in `vault-deploy` gives the same bytes every time.

- `docs/vault.html` sha256 `ac808670a26f2d22dc0de3ef9f4461ec31e924a35463ae6a5d9515b0bb080a8b`
- `docs/deploy.html` sha256 `f9615cddcb8ecdd5a48f64b15474ab84a368a8dfc0e01b18f403334e95b449af`

Check the hash of any copy before you use it. Pages that ask for your wallet's own seed phrase are not ours:
this page never asks for it.

## About the project

Qbrellium (QBRM) is a token project planned for Base. No token has been issued and there is no contract address.
Anything claiming to be QBRM today is not from us.
