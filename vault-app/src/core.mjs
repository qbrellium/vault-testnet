// Qbrellium Vault page, core: pure functions only. No network, no storage.
// Matches src/QbVaultV1.sol. Testnet only. Not audited.
import { ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { base32crockford } from '@scure/base';
import { publicKeyToBlob65 } from './vendor/mldsa65.js';
import { publicKeyToBlob87 } from './vendor/mldsa87.js';

export const CONTEXT = new TextEncoder().encode('qbrellium-vault-v1');
export const DEFAULT_VALIDITY_S = 300; // 5 minutes; the contract refuses more than 10
export const MAX_VALIDITY_S = 600;
export const CHAIN_ID = 84532; // Base Sepolia

export const LEVELS = {
  65: { scheme: ml_dsa65, blob: publicKeyToBlob65, pkLen: 38112, sigLen: 3309 },
  87: { scheme: ml_dsa87, blob: publicKeyToBlob87, pkLen: 67680, sigLen: 4627 },
};

// ---------- bytes ----------
export const toHex = (b) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export function fromHex(h) {
  const s = String(h).trim().replace(/^0x/i, '');
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('invalid hex');
  return Uint8Array.from(s.match(/.{2}/g) ?? [], (x) => parseInt(x, 16));
}
export const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
export const keccak = (b) => keccak_256(b);
const utf8 = (s) => new TextEncoder().encode(s);

export function word(n) {
  let v = BigInt(n);
  if (v < 0n || v >= 1n << 256n) throw new Error('number out of range');
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
}
export function isAddress(a) { return /^0x[0-9a-fA-F]{40}$/.test(String(a).trim()); }
export function addressWord(a) {
  if (!isAddress(a)) throw new Error('invalid address: ' + a);
  return concat([new Uint8Array(12), fromHex(a)]);
}
const padded = (b) => concat([b, new Uint8Array((32 - (b.length % 32)) % 32)]);

// ---------- backup code ----------
// The ML-DSA seed is 32 random bytes. Its paper backup is those bytes plus 3 check bytes in Crockford
// base32: 56 characters, shown as 14 groups of 4. No word list is involved.
const CODE_TAG = utf8('qbrellium-vault-backup-code-v1');
export const CODE_GROUPS = 14;
export const CODE_CHARS = 56;
const codeCheck = (seed) => sha256(concat([CODE_TAG, seed])).slice(0, 3);

/** 32 bytes from the device's cryptographic random generator. */
export function newSeed() { return randomBytes(32); }

export function codeFromSeed(seed) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('the seed must be 32 bytes');
  const s = base32crockford.encode(concat([seed, codeCheck(seed)]));
  if (s.length !== CODE_CHARS) throw new Error('unexpected code length');
  return s.match(/.{4}/g).join(' ');
}

/** Upper case, no spaces or hyphens; O reads as zero, I and L as one (none of the three is ever in a code). */
export function normalizeCode(text) {
  return String(text).toUpperCase().replace(/[\s-]+/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}
export function codeGroups(text) { return normalizeCode(text).match(/.{1,4}/g) ?? []; }

/** True when the text is a dozen or more plain words rather than a code (an older word backup typed by habit). */
export function looksLikeWords(text) {
  const t = String(text).trim().split(/\s+/).filter(Boolean);
  return t.length >= 12 && t.every((w) => /^[a-z]+$/i.test(w)) && t.some((w) => w.length !== 4);
}

export function seedFromCode(text) {
  const s = normalizeCode(text);
  const bad = [...new Set(s.replace(/[0-9A-HJKMNP-TV-Z]/g, ''))];
  if (bad.length) throw new Error(`these characters are never in a code: ${bad.join(' ')}`);
  if (s.length !== CODE_CHARS) throw new Error(`the code has 14 groups of 4 characters (56), you typed ${s.length}`);
  const raw = base32crockford.decode(s);
  const seed = raw.slice(0, 32);
  if (toHex(raw.slice(32)) !== toHex(codeCheck(seed))) throw new Error('the check characters do not match: at least one character is wrong');
  return seed;
}

// ---------- keys ----------
export function levelInfo(level) {
  const L = LEVELS[Number(level)];
  if (!L) throw new Error('level must be 65 or 87');
  return L;
}

/** ML-DSA key pair from the seed, its expanded on-chain form (pk) and the fingerprint the vault stores. */
export function keyFromSeed(level, seed) {
  const L = levelInfo(level);
  const { publicKey, secretKey } = L.scheme.keygen(seed);
  const pk = fromHex(L.blob(publicKey));
  if (pk.length !== L.pkLen) throw new Error('unexpected key length');
  const pkHash = keccak(pk);
  const fingerprint = keccak(concat([Uint8Array.of(Number(level)), pk]));
  return { level: Number(level), publicKey, secretKey, pk, pkHash, fingerprint };
}

export function sign(key, msg) {
  const L = levelInfo(key.level);
  const sig = L.scheme.sign(msg, key.secretKey, { context: CONTEXT });
  if (sig.length !== L.sigLen) throw new Error('unexpected signature length');
  if (!L.scheme.verify(sig, msg, key.publicKey, { context: CONTEXT })) throw new Error('self-check of the signature failed');
  return sig;
}

// ---------- messages (must match QbVaultV1) ----------
export const TAG_REGISTER = keccak(utf8('qbrellium.vault.v1.register'));
export const TAG_WITHDRAW = keccak(utf8('qbrellium.vault.v1.withdraw'));

export function registerMessage({ chainId, vault, account, level, pkHash }) {
  return concat([TAG_REGISTER, word(chainId), addressWord(vault), addressWord(account), word(level), pkHash]);
}
export function withdrawMessage({ chainId, vault, account, to, amount, nonce, deadline }) {
  return concat([TAG_WITHDRAW, word(chainId), addressWord(vault), addressWord(account), addressWord(to), word(amount), word(nonce), word(deadline)]);
}

export function checkDeadline(deadline, nowS) {
  const d = BigInt(deadline), n = BigInt(nowS);
  if (d <= n) throw new Error('the deadline has passed');
  if (d - n > BigInt(MAX_VALIDITY_S)) throw new Error('the deadline is more than 10 minutes away');
  return d;
}

// ---------- is this the published vault code? ----------
// Runtime code of QbVaultV1 as built from this repository (solc 0.8.30). The twelve 32-byte ranges hold the
// constructor's immutables (token, the two verifiers, the cap and its end); they differ per deployment and are
// zeroed before hashing. The verifier hashes are the runtime code of the ZKNox verifiers deployed through the
// deterministic deployment proxy; they are the same on every chain.
export const VAULT_CODE = {
  length: 6286,
  immutables: [450, 560, 706, 1037, 1083, 1633, 2430, 2790, 3587, 3799, 5455, 5953],
  hash: '0x071507d71e158c4d54a99641525a446b2449ae8d951ccc28960945490d7e131c',
};
export const VERIFIER_CODE_HASH = {
  65: '0x212893c6edf36c3d556dbf8a15b7de1779668b00368012a731f676ee87e0498a',
  87: '0x73f3399db8a65cdc3b3abce8fb485a8d32d28d507736139914f8fc946f0baf35',
};
export const codeHash = (codeHex) => toHex(keccak(fromHex(codeHex)));
export function isPublishedVaultCode(codeHex) {
  let b;
  try { b = fromHex(codeHex); } catch { return false; }
  if (b.length !== VAULT_CODE.length) return false;
  for (const s of VAULT_CODE.immutables) b.fill(0, s, s + 32);
  return toHex(keccak(b)) === VAULT_CODE.hash;
}
/** EIP-7702: an account whose code is 0xef0100 + address has delegated to a smart-account contract. */
export const isDelegated = (codeHex) => /^0xef0100[0-9a-f]{40}$/i.test(String(codeHex).trim());
// Why a sponsored ML-DSA-87 transaction cannot work. Measured on Base Sepolia (1 Jan 2027): the network refuses a
// transaction above 131,072 bytes ("oversized data"). A wallet's gas sponsor does not send the call as it is: in
// MetaMask's relayed transactions the call data appears twice (once as the call, once in the signed delegation that
// pins the call), plus about 1.8 KB. Measured: ML-DSA-65 register 41,604 B became 85,028 B. ML-DSA-87 (72,484 B)
// would become about 146,800 B, above the limit, so it is never included and the wallet reports a timeout.
export const TX_SIZE_LIMIT = 131072;
export const SPONSOR_OVERHEAD = 2304; // measured 1,820 B of wrapping plus room for the transaction envelope
export const sponsoredSize = (dataLength) => 2 * dataLength + SPONSOR_OVERHEAD;
export const fitsSponsored = (dataLength) => sponsoredSize(dataLength) <= TX_SIZE_LIMIT;
// Some wallets fail to carry a large eth_estimateGas request to their node (seen with one mobile wallet, 1 Jan 2027:
// "HTTP request failed … Network request failed" for a 145 KB request, while the same request answered in under a
// second when sent to the node directly). That is a transport failure, not a verdict on the transaction, so the page
// goes on with a fixed limit. Measured gas for ML-DSA transactions is 1.5M to 2.4M; unused gas is not charged.
export const LARGE_TX = 30000;
export const FALLBACK_GAS = 3_000_000n;
export const looksTransport = (text) => /HTTP request failed|Network request failed|Failed to fetch|fetch failed|timed? ?out|ECONN|socket hang/i.test(String(text)) && !/revert/i.test(String(text));
// EIP-7623: the least gas a transaction can be sent with, from its call data alone (10 gas per token; a zero byte
// is one token, any other byte four). For an ML-DSA-87 transaction that is about 2.36M gas, for ML-DSA-65 about
// 1.37M. A wallet that ignores the page's gas limit and falls back to a fixed 2,000,000 when its own estimate
// fails (read in one mobile wallet's code, 2 Jan 2027) therefore sends ML-DSA-65 fine and ML-DSA-87 never: the
// node answers "intrinsic gas too low" (measured on Base Sepolia for 2,000,000 and 2,300,000).
export function floorGas(data) { let z = 0; for (const b of data) if (b === 0) z++; return 21000 + 10 * (z + 4 * (data.length - z)); }
export const looksLowGas = (text) => /intrinsic gas too low|floor data gas|gas limit too low|insufficient gas for floor/i.test(String(text));
/** Wallet errors that come from a gas sponsor or relayer rather than from the chain. */
export const looksSponsored = (text) => /relay|gas station|sponsor|paymaster|FAILED_TIMEOUT/i.test(String(text));

// ---------- calldata ----------
export const selector = (sig) => keccak(utf8(sig)).slice(0, 4);
const dyn = (b) => concat([word(b.length), padded(b)]);

export const calldata = {
  register(level, pk, sig) {
    const head = 3 * 32;
    const a = dyn(pk);
    return concat([selector('register(uint8,bytes,bytes)'), word(level), word(head), word(head + a.length), a, dyn(sig)]);
  },
  deposit(amount) { return concat([selector('deposit(uint256)'), word(amount)]); },
  withdraw(to, amount, deadline, pk, sig) {
    const head = 5 * 32;
    const a = dyn(pk);
    return concat([selector('withdraw(address,uint256,uint256,bytes,bytes)'), addressWord(to), word(amount), word(deadline), word(head), word(head + a.length), a, dyn(sig)]);
  },
  approve(spender, amount) { return concat([selector('approve(address,uint256)'), addressWord(spender), word(amount)]); },
  // views
  addr(fn, a) { return concat([selector(fn + '(address)'), addressWord(a)]); },
  addr2(fn, a, b) { return concat([selector(fn + '(address,address)'), addressWord(a), addressWord(b)]); },
  none(fn) { return selector(fn + '()'); },
};

// ---------- amounts ----------
export function parseAmount(text, decimals = 18) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(text).trim());
  if (!m) throw new Error('invalid amount');
  const frac = m[2] ?? '';
  if (frac.length > decimals) throw new Error('too many decimals');
  const v = BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
  if (v === 0n) throw new Error('the amount must be more than zero');
  return v;
}
export function formatAmount(v, decimals = 18) {
  const b = BigInt(v), base = 10n ** BigInt(decimals);
  const frac = (b % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return (b / base).toString() + (frac ? '.' + frac : '');
}
