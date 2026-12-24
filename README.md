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
- So far the pages have been run with two wallets only, both at ML-DSA-65: the MetaMask extension in desktop Chrome
  and MetaMask Mobile (its in-app browser). Other wallets are not confirmed.
- ML-DSA-87 has been run on desktop only, paying the gas directly. A wallet's sponsored gas option failed for
  transactions of that size in our tests.
- We did not write any cryptography. Key generation and signing use @noble/post-quantum; verification uses ZKNox.

## Try it

The pages are served at https://qbrellium.github.io/vault-testnet/

**Public test vault (Base Sepolia testnet only):** `0x7999f9ae9ffdaeed174342a57a232df2dc23a402`

This address means nothing on any other network. There is no QBRM token.

1. Add the Base Sepolia network to your wallet. On a phone, open the site in the browser inside your wallet app.
2. Open "Try the public test vault". The address is filled in for you; press "Use this vault".
3. Press "Get test tokens" (100 per address per day, no value).
4. Choose ML-DSA-65 or ML-DSA-87. The choice is permanent for that account.
5. Write the 24 words on paper, type them back, register, deposit, withdraw.

In our runs MetaMask offered to pay the gas, so no test ETH was needed. That is the wallet's choice and can change.
You can also deploy your own set with the deploy page; that needs a little Base Sepolia test ETH.

Both pages are single HTML files with no network requests of their own.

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
| Vault page in a headless browser, both levels | 40 of 40 |
| Deploy page in a headless browser | 15 of 15 |
| Whole verifier checkout with our tests added (solc 0.8.30) | 259 of 259 |
| Vault and verifiers on Base Sepolia, both levels, by hand | register, deposit, withdraw done |
| Public site, MetaMask desktop and MetaMask Mobile, ML-DSA-65 | faucet, register, deposit, withdraw done |

The faucet token was deployed on Base Sepolia on 22 Dec 2026 and used from both wallets.
Gas numbers are in `contracts/README.md`.

## Layout

- `contracts/`: Solidity sources and tests.
- `vault-app/`: source of the vault page.
- `vault-deploy/`: source of the deploy page.
- `docs/`: the built pages, ready for static hosting.
- `LICENSE`, `THIRD-PARTY-NOTICES.md`: MIT, and the notices of the code we build on.

## Builds can be repeated

`node build.mjs` in `vault-app` and in `vault-deploy` gives the same bytes every time.

- `docs/vault.html` sha256 `99a48abda7808fae31266dda363a4f6b8502e3659f3e5ca749a4d5336cefb590`
- `docs/deploy.html` sha256 `f9615cddcb8ecdd5a48f64b15474ab84a368a8dfc0e01b18f403334e95b449af`

Check the hash of any copy before you use it. Pages that ask for your wallet's own seed phrase are not ours:
this page never asks for it.

## About the project

Qbrellium (QBRM) is a token project planned for Base. No token has been issued and there is no token contract address.
Anything claiming to be QBRM today is not from us.
