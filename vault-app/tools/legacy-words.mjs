// Older builds of the page backed up the same 32-byte ML-DSA seed as 24 words (BIP-39, English list).
// The page no longer reads words. This module turns such a backup into the seed; it is used only by
// tools/words-to-code.mjs and the tests, never by the page.
import { mnemonicToEntropy, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

export function seedFromWords(text) {
  const p = String(text).trim().toLowerCase().split(/\s+/).filter(Boolean).join(' ');
  const n = p ? p.split(' ').length : 0;
  if (n !== 24) throw new Error(`the backup must have 24 words, it has ${n}`);
  const bad = p.split(' ').filter((w) => !wordlist.includes(w));
  if (bad.length) throw new Error(`not in the word list: ${bad.join(', ')}`);
  if (!validateMnemonic(p, wordlist)) throw new Error('checksum does not match: a word is wrong or out of order');
  const seed = mnemonicToEntropy(p, wordlist);
  if (seed.length !== 32) throw new Error('unexpected seed length');
  return seed;
}
