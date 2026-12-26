# Third-party notices

Everything Qbrellium wrote in this repository is under the MIT License (see `LICENSE`).
The works below are used here. Every one of them is MIT-licensed, checked on 2026-12-21
against the license file and the SPDX header of each file that is compiled or bundled.

| Work | Version or commit | Copyright line | Where it ends up |
|---|---|---|---|
| ZKNoxHQ/ETHDILITHIUM | commit `3c8a728c` (2026-12-13) | Copyright (c) 2025 ZKNoxHQ; file headers: Copyright (C) 2026 - ZKNOX | Verifier bytecode (ML-DSA-65, ML-DSA-87), Keccak helper bytecode, key encoders in the pages |
| Fireblocks (portions of `ZKNOX_shake_fast.sol`) | same commit | Portions Copyright (c) 2026 Fireblocks Ltd. | Verifier bytecode |
| ZKNOXHQ/InterfaceVerifier | commit `5ec0596c` | Copyright (c) 2026 ZKNoxHQ | Verifier interface |
| dilithium-py (in ZKNox `pythonref/`) | as vendored by ZKNox | Copyright (c) 2022 Giacomo Pope | Generator of the Keccak helper bytecode; not shipped here |
| OpenZeppelin Contracts | 5.4.0 | Copyright (c) 2016-2025 Zeppelin Group Ltd | Vault and test-token bytecode |
| @noble/post-quantum | 0.8.0 | Copyright (c) 2024 Paul Miller (https://paulmillr.com) | Pages (ML-DSA keygen and signing) |
| @noble/hashes | 2.0.1 | Copyright (c) 2022 Paul Miller (https://paulmillr.com) | Pages |
| @scure/bip39 | 2.0.1 | Copyright (c) 2022 Patricio Palladino, Paul Miller (paulmillr.com) | `vault-app/tools/words-to-code.mjs` and tests only; not in the pages |
| @scure/base | 2.0.0 | Copyright (c) 2022 Paul Miller (https://paulmillr.com) | Pages (backup code encoding) |
| forge-std (tests only) | commit `8ba9031f` | Copyright Contributors to Forge Standard Library (MIT OR Apache-2.0) | Not shipped in bytecode or pages |

## Changes we made to third-party files

- `vault-app/src/vendor/mldsa65.js` and `mldsa87.js`: one line each. The `ethers` import is replaced by
  `ethers-shim.mjs`, because only `hexlify` is used. Headers are kept as they were.
- `ntt_mldsa.js` and `utils_mldsa.js`: unchanged copies.
- No ZKNox Solidity file is modified. The verifiers are compiled as published.

## Status of the verifier code

The ZKNox verifiers are labelled experimental by their authors and have not been audited.

## MIT License text

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
