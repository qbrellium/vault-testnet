# Qbrellium Vault (testnet)

A vault contract for Base where a withdrawal needs two signatures: the normal wallet signature and a
post-quantum ML-DSA signature (FIPS 204). This repository holds the contract, a single-file web page to use it,
a single-file page to deploy it, and the tests.

**Testnet only. Not audited. The test token has no value.**

## Limits, read these first

- The ML-DSA verifier is ZKNox's ETHDILITHIUM code. Its authors label it experimental. It has not been audited.
- The vault has no key change and no key recovery. If you lose the backup code of your ML-DSA key, whatever
  you deposited stays in the vault for good.
- No mainnet deployment is planned before an external audit.
- The second signature protects tokens while they are in the vault. After a withdrawal they are protected by the
  receiving wallet's key alone.
- A withdrawal sent with too little gas fails as a whole and can be sent again with the same signature until its
  deadline; the gas of the failed transaction is still charged. In part of that range the contract reports
  `BadSignature` for a valid signature, because it cannot tell a verifier that ran out of gas from one that
  answered no. Numbers are in `contracts/README.md`.
- The vault is written for a plain token. A token that answers `true` without moving anything would not be
  detected on withdrawal; that case is kept as a test.
- So far the pages have been run by hand with four wallets only: the MetaMask extension and the Rabby extension
  in desktop Chrome, MetaMask Mobile (its in-app browser) and Rabby Mobile on Android (its in-app browser). Other
  wallets are not confirmed.
- On desktop both levels went through with the backup-code page (27 Dec 2026): ML-DSA-65 with the wallet's
  sponsored gas, ML-DSA-87 with the network fee paid in ETH.
- With the Rabby extension in desktop Chrome the full ML-DSA-87 cycle went through as plain transactions paid in
  ETH, without a sponsor (2 Jan 2027, current page): the registration carried 72,484 bytes and used 2,376,704 gas,
  the withdrawal carried 72,548 bytes and used 2,371,655 gas. The wallet set the gas limit itself, at about 3.59M.
  ML-DSA-65 has not been run in that wallet.
- ML-DSA-87 needs the network fee paid in ETH. MetaMask's gas sponsor relays a call wrapped so that the call data
  appears twice: an ML-DSA-65 registration that the page sent as 41,604 bytes is 85,028 bytes on-chain. An
  ML-DSA-87 transaction (72,484 bytes) would become about 146,800 bytes, and Base Sepolia refuses any transaction
  above 131,072 bytes. Both numbers are measured. So a sponsored ML-DSA-87 transaction is never included and the
  wallet reports a timeout. MetaMask selected the sponsored option by default, so on desktop it had to be changed
  to ETH by hand for each transaction.
- ML-DSA-87 has not gone through on MetaMask Mobile: its confirmation gives no way to change a sponsored fee to
  ETH, and three attempts went to the sponsor. In MetaMask's published code the sponsored path is chosen after
  the transaction simulation; in the current app that is governed by the "Basic functionality" setting, which
  could not be switched off on the two phones we tried. With MetaMask Mobile use ML-DSA-65: it has gone through
  there, in a run that used the earlier 24-word page.
- On Rabby Mobile the full ML-DSA-65 cycle went through as plain transactions paid in ETH, without a sponsor
  (1 and 2 Jan 2027, backup-code page). ML-DSA-87 did not go through there. In a clean retry on 2 Jan the wallet's
  confirmation appeared with the fee (about 2.4M gas) and then stopped responding: for five minutes neither Sign
  nor Cancel nor the settings row reacted, and nothing was sent. That screen prints the whole transaction, about
  145,000 hex characters for ML-DSA-87; it handled the 83,000 of ML-DSA-65. Earlier attempts failed differently:
  twice the wallet's gas-estimate request did not reach the node, and once the wallet did not know the network
  yet. Also, in Rabby Mobile's published code (read 2 Jan 2027) the confirmation for a custom network ignores the
  page's gas limit and falls back to 2,000,000 when its own estimate fails, while the data of an ML-DSA-87
  transaction alone costs 2,355,370 gas (measured). So ML-DSA-87 has not gone through on any phone yet.
- This version of the page (1 Jan 2027) adds the checks listed under "What the page checks". It has passed the
  headless-browser tests, also against the deployed contracts on a local fork of Base Sepolia; it has not been run
  by hand with a real wallet yet.
- The test vault's deposit cap (100,000 test tokens until 20 Feb 2027) is shared by everyone and the faucet is
  open, so anyone can fill the cap. If that happens, deposits stop until a new test vault is deployed;
  withdrawals keep working.
- We did not write any cryptography. Key generation and signing use @noble/post-quantum; verification uses ZKNox.

## Try it

The pages are served at https://qbrellium.github.io/vault-testnet/

**Public test vault (Base Sepolia testnet only):** `0x7999f9ae9ffdaeed174342a57a232df2dc23a402`

This address means nothing on any other network. There is no QBRM token.

1. On a phone, open the site in the browser inside your wallet app. If your wallet does not have the Base Sepolia
   network yet, the page asks the wallet to add it and you confirm there.
2. Open "Try the public test vault". The address is filled in for you; press "Use this vault".
3. Press "Get test tokens" (100 per address per day, no value).
4. Choose ML-DSA-65 or ML-DSA-87. The choice is permanent for that account. On a phone choose ML-DSA-65.
5. Write the backup code on paper (14 groups of 4 characters), type it back, register, deposit, withdraw.

In our runs MetaMask offered to pay the gas, so no test ETH was needed. That is the wallet's choice and can change.
For ML-DSA-87 choose to pay the gas yourself; that needs a little Base Sepolia test ETH.
You can also deploy your own set with the deploy page; that needs a little Base Sepolia test ETH.

Both pages are single HTML files with no network requests of their own.

## How it works

- `register(level, pk, sig)`: stores a fingerprint of your ML-DSA public key. The signature proves you hold the key.
- `deposit(amount)`: plain token transfer into the vault. No ML-DSA signature.
- `withdraw(to, amount, deadline, pk, sig)`: must come from your wallet and carry an ML-DSA signature over the
  withdrawal details. The signature is valid for at most 10 minutes and can be used once.
- ML-DSA-87 is the stronger level and costs more gas per withdrawal. Level 44 is not accepted.
- Your ML-DSA key comes from 32 random bytes made in your browser. It has nothing to do with your wallet's key.

## Backup code

The paper backup of the ML-DSA key is a code: the 32 bytes plus 3 check bytes in Crockford base32, 56 characters
shown as 14 groups of 4. The letters I, L, O and U are never used. The check bytes catch a mistyped character
before anything is signed. No word list is involved, and it is not a wallet seed phrase.

Earlier builds of the page (until 26 Dec 2026) wrote the same 32 bytes as 24 words. We removed that: a page that
asks for 24 words looks like a page that steals wallet phrases. The key is the same, so an older backup still
works after one conversion on your own machine, offline:

```
cd vault-app
npm install
node tools/words-to-code.mjs
```

It asks for the 24 words on the keyboard and prints the code for the same key. Never type the words or the code
into a website, a chat or a form.

## What the page checks

- Before it registers a key or deposits, the page compares the contract's code with the vault code built from
  this repository, and the code of both verifiers with the published verifier builds. If they differ it shows a
  warning and only lets you withdraw. A link can carry any address after `#`; with this check a look-alike
  contract behind a crafted link gets no deposit from this page. It is a comparison of code, not an audit.
- Once the code you type matches your paper, the page takes it off the screen. If the registration then fails,
  you press the button again without typing the code.
- If the wallet switches account or disconnects, the page removes the loaded key and follows the wallet.
- If the account is an EIP-7702 smart account, the page says so before a level is chosen, because wallets then
  tend to use a gas sponsor.
- Before it hands a transaction to the wallet, the page works out whether a sponsored copy of it would pass the
  network's size limit. For ML-DSA-87 it says so, says how to pay the fee in ETH, and warns an account that
  holds no ETH when it chooses that level.
- If a wallet cannot carry the large gas-estimate request to its node (a transport error, seen with one mobile
  wallet), the page goes on with a fixed gas limit instead of stopping. Error messages that quote the whole
  request are shortened in the log.
- If the node refuses a transaction because the wallet sent it with too little gas, the page says how much gas
  the data alone needs and which gas limit to set in the wallet.

## What has been tested

| What | Result |
|---|---|
| Vault contract, local | 19 of 19 |
| Vault contract, random sequences of deposits, withdrawals and forged withdrawals with real ML-DSA signatures (3 invariants, 8 runs of 30 calls each) | 3 of 3 |
| Faucet token, local | 8 of 8 |
| Page code against the contract, local | 3 of 3 |
| Page logic | 23 of 23 |
| Vault page in a headless browser, both levels | 72 of 72 |
| Same checks against the contracts deployed on Base Sepolia, on a local fork | 72 of 72 |
| Deploy page in a headless browser | 16 of 16 |
| Whole verifier checkout with our tests added (solc 0.8.30) | 262 of 262 |
| Wycheproof ML-DSA verify vectors sent to the deployed verifiers as `eth_call` | level 65: 206 of 206, level 87: 237 of 237 |
| Vault and verifiers on Base Sepolia, both levels, by hand | register, deposit, withdraw done |
| Public site, backup-code page, MetaMask desktop, ML-DSA-65, sponsored gas (27 Dec 2026) | faucet, register, deposit, withdraw done |
| Public site, backup-code page, MetaMask desktop, ML-DSA-87, fee paid in ETH (27 Dec 2026) | faucet, register, deposit, withdraw done |
| Public site, earlier 24-word page, MetaMask Mobile, ML-DSA-65 | faucet, register, deposit, withdraw done |
| Transaction size limit of Base Sepolia, probed with unfunded transactions (1 Jan 2027) | accepted at 131,068 bytes, refused at 131,118 bytes: "oversized data … limit 131072" |
| Public site, MetaMask Mobile, ML-DSA-87 | not through in 3 attempts: the sponsored transaction would be above that limit |
| Public site, backup-code page, Rabby Mobile (Android), ML-DSA-65, fee paid in ETH (1 and 2 Jan 2027) | faucet, register, deposit, withdraw done |
| Public site, Rabby Mobile (Android), ML-DSA-87 (2 Jan 2027) | not through: the wallet's confirmation screen stopped responding; nothing was sent |
| Public site, current page, Rabby extension in desktop Chrome, ML-DSA-87, fee paid in ETH (2 Jan 2027) | faucet, register, deposit, withdraw done |
| Withdrawal while the token refuses the transfer (reverts, or returns `false`), both levels, local tests (2 Jan 2027) | reverts as a whole: balance and vault nonce unchanged, and the same signature goes through afterwards |
| One valid withdrawal sent with too little gas: local sweeps, and real transactions against the deployed vault's code on a local copy of Base Sepolia (2 Jan 2027) | every one either completed in full or changed nothing |

The Wycheproof vectors are from C2SP/wycheproof at commit `cb2308fa`, run on 26 Dec 2026. Four vectors per level
carry a public key of the wrong length and cannot be sent to the verifier; the vault refuses such keys by their
length. The scripts are in `contracts/wycheproof/`. Passing these vectors does not replace an audit of the verifier.

The faucet token was deployed on Base Sepolia on 22 Dec 2026 and used from both wallets. The contract and the
transaction format have not changed since the first hand runs. Gas numbers are in `contracts/README.md`.

## Layout

- `contracts/`: Solidity sources and tests.
- `vault-app/`: source of the vault page.
- `vault-deploy/`: source of the deploy page.
- `docs/`: the built pages, ready for static hosting.
- `LICENSE`, `THIRD-PARTY-NOTICES.md`: MIT, and the notices of the code we build on.

## Builds can be repeated

`node build.mjs` in `vault-app` and in `vault-deploy` gives the same bytes every time.

- `docs/vault.html` sha256 `a196642818f9c336a5ab5d5f8139b4b898537af1de9f565324c87dae7d5f4338`
- `docs/deploy.html` sha256 `a9bbe6fb6a370ba24964fa55075369f65038a22135b43377eb926be2a05f91d4`

Check the hash of any copy before you use it. Pages that ask for your wallet's own seed phrase are not ours:
these pages never ask for it, and they no longer ask for words of any kind.

## About the project

Qbrellium (QBRM) is a token project planned for Base. No token has been issued and there is no token contract address.
Anything claiming to be QBRM today is not from us.
