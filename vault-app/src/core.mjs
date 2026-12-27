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
