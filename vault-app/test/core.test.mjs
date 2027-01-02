// node test/core.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import * as C from '../src/core.mjs';
import { seedFromWords } from '../tools/legacy-words.mjs';

// ZKNOX_DIR: a checkout of ZKNoxHQ/ETHDILITHIUM with contracts/js/qb-sign65.mjs and qb-sign87.mjs copied into its js/ folder
const ED = (process.env.ZKNOX_DIR || '../../ETHDILITHIUM') + '/js';
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('PASS  ' + name); };

const ZERO = new Uint8Array(32);
const ZERO_CODE = '0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0006 TTJY';
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

t('new seed is 32 bytes; its code has 14 groups of 4 and round-trips', () => {
  const s = C.newSeed();
  assert.equal(s.length, 32);
  const code = C.codeFromSeed(s);
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{4} ){13}[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.equal(C.codeGroups(code).length, C.CODE_GROUPS);
  assert.deepEqual(C.seedFromCode(code), s);
  assert.notDeepEqual(C.newSeed(), s);
});
t('fixed vectors: 32 zero bytes and 32 bytes of 0x7f', () => {
  assert.equal(C.codeFromSeed(ZERO), ZERO_CODE);
  assert.deepEqual(C.seedFromCode(ZERO_CODE), ZERO);
  assert.equal(C.codeFromSeed(new Uint8Array(32).fill(0x7f)), 'FXZQ YZVZ FXZQ YZVZ FXZQ YZVZ FXZQ YZVZ FXZQ YZVZ FXZQ YZVZ FXZP 3EX8');
});
t('lower case, hyphens, line breaks, O for zero and I or L for one are accepted', () => {
  assert.deepEqual(C.seedFromCode('\n oooo-OOOO-0000 0000\n0000 0000 0000 0000 0000 0000 0000 0000 0006-ttjy  '), ZERO);
  const s = C.newSeed(), code = C.codeFromSeed(s);
  assert.deepEqual(C.seedFromCode(code.replace(/1/g, 'l').replace(/0/g, 'o').toLowerCase()), s);
  assert.deepEqual(C.seedFromCode(code.replace(/1/g, 'I').replace(/ /g, '')), s);
});
t('wrong length refused, saying how many characters were typed', () => {
  assert.throws(() => C.seedFromCode(ZERO_CODE.slice(0, -5)), /you typed 52/);
  assert.throws(() => C.seedFromCode(ZERO_CODE + ' 0000'), /you typed 60/);
  assert.throws(() => C.seedFromCode(''), /you typed 0/);
});
t('characters that are never in a code are refused, naming them', () => {
  assert.throws(() => C.seedFromCode(ZERO_CODE.replace('TTJY', 'TTUY')), /never in a code: U/);
  assert.throws(() => C.seedFromCode(ZERO_CODE.replace('TTJY', 'TT!Y')), /never in a code: !/);
});
t('every single-character change and every swap of two neighbouring groups fails the check', () => {
  const code = C.normalizeCode(C.codeFromSeed(C.newSeed()));
  let passed = 0, tried = 0;
  for (let i = 0; i < code.length; i++) for (const ch of ALPHABET) {
    if (ch === code[i]) continue;
    tried++;
    try { C.seedFromCode(code.slice(0, i) + ch + code.slice(i + 1)); passed++; } catch (e) { assert.match(e.message, /check characters/); }
  }
  assert.equal(tried, 56 * 31);
  assert.equal(passed, 0); // 24 check bits: one wrong code in about 16.7 million slips through
  const g = code.match(/.{4}/g);
  for (let i = 0; i < 13; i++) {
    if (g[i] === g[i + 1]) continue;
    const sw = [...g]; [sw[i], sw[i + 1]] = [sw[i + 1], sw[i]];
    assert.throws(() => C.seedFromCode(sw.join(' ')), /check characters/);
  }
});
t('a list of words is told apart from a code', () => {
  assert.ok(C.looksLikeWords('abandon '.repeat(23) + 'art'));
  assert.ok(C.looksLikeWords(' Legal winner thank year wave sausage worth useful legal winner thank year \n'));
  assert.ok(!C.looksLikeWords(ZERO_CODE));
  assert.ok(!C.looksLikeWords('FXZQ YZVZ FXZQ YZVZ FXZQ YZVZ FXZQ YZVZ FXZQ YZVZ FXZQ YZVZ FXZP KKKK'));
  assert.ok(!C.looksLikeWords('abcd efgh jkmn pqrs tvwx yzab cdef ghjk mnpq rstv wxyz abcd efgh jkmn'));
  assert.ok(!C.looksLikeWords('legal winner thank'));
  assert.ok(!C.looksLikeWords(''));
});
t('an older 24-word backup converts to the code of the same seed (tools/legacy-words.mjs)', () => {
  assert.deepEqual(seedFromWords('abandon '.repeat(23) + 'art'), ZERO); // standard BIP-39 vector
  assert.equal(C.codeFromSeed(seedFromWords('  ' + ('abandon '.repeat(23) + 'art').toUpperCase())), ZERO_CODE);
  assert.equal(C.codeFromSeed(seedFromWords('legal winner thank year wave sausage worth useful '.repeat(2) + 'legal winner thank year wave sausage worth title')), 'FXZQ YZVZ FXZQ YZVZ FXZQ YZVZ FXZQ YZVZ FXZQ YZVZ FXZQ YZVZ FXZP 3EX8');
  assert.throws(() => seedFromWords('abandon '.repeat(11) + 'about'), /24 words/);
  assert.throws(() => seedFromWords('abandon '.repeat(23) + 'zoo'), /checksum/);
});
t('the page core does not load the word list', () => {
  const src = fs.readFileSync(new URL('../src/core.mjs', import.meta.url), 'utf8') + fs.readFileSync(new URL('../src/app.mjs', import.meta.url), 'utf8');
  assert.ok(!/bip39|wordlist|legacy-words/.test(src));
});
for (const level of [65, 87]) {
  t(`level ${level}: expanded key identical to the ZKNox signer used by the contract tests`, () => {
    const seed = ZERO;
    const k = C.keyFromSeed(level, seed);
    assert.equal(k.pk.length, C.LEVELS[level].pkLen);
    const out = execFileSync('node', [`qb-sign${level}.mjs`, C.toHex(seed), '0x00', C.toHex(C.CONTEXT)], { cwd: ED }).toString();
    const raw = C.fromHex(out);
    const off = Number(BigInt(C.toHex(raw.slice(0, 32))));
    const len = Number(BigInt(C.toHex(raw.slice(off, off + 32))));
    assert.deepEqual(k.pk, raw.slice(off + 32, off + 32 + len));
    assert.deepEqual(k.fingerprint, C.keccak(C.concat([Uint8Array.of(level), k.pk])));
  });
  t(`level ${level}: signature length and self-check`, () => {
    const k = C.keyFromSeed(level, ZERO);
    const sig = C.sign(k, new Uint8Array([1, 2, 3]));
    assert.equal(sig.length, C.LEVELS[level].sigLen);
  });
}
t('level 44 and others refused', () => {
  for (const l of [44, 0, 66, '']) assert.throws(() => C.keyFromSeed(l, new Uint8Array(32)), /65 or 87/);
});
t('deadline rules', () => {
  assert.throws(() => C.checkDeadline(100, 100), /passed/);
  assert.throws(() => C.checkDeadline(701, 100), /10 minutes/);
  assert.equal(C.checkDeadline(700, 100), 700n);
});
t('amounts', () => {
  assert.equal(C.parseAmount('1.5'), 1500000000000000000n);
  assert.equal(C.formatAmount(1500000000000000000n), '1.5');
  assert.throws(() => C.parseAmount('0'), /more than zero/);
  assert.throws(() => C.parseAmount('1e3'), /invalid/);
});
t('calldata matches cast for register, withdraw, deposit, approve', () => {
  const cast = (...a) => execFileSync('cast', ['calldata', ...a]).toString().trim();
  const pk = new Uint8Array(37).fill(7), sig = new Uint8Array(5).fill(9);
  const v = '0x1111111111111111111111111111111111111111';
  assert.equal(C.toHex(C.calldata.register(87, pk, sig)), cast('register(uint8,bytes,bytes)', '87', C.toHex(pk), C.toHex(sig)));
  assert.equal(C.toHex(C.calldata.withdraw(v, 5n, 99n, pk, sig)), cast('withdraw(address,uint256,uint256,bytes,bytes)', v, '5', '99', C.toHex(pk), C.toHex(sig)));
  assert.equal(C.toHex(C.calldata.deposit(12n)), cast('deposit(uint256)', '12'));
  assert.equal(C.toHex(C.calldata.approve(v, 3n)), cast('approve(address,uint256)', v, '3'));
});
t('published vault code: the deployed runtime matches, a changed byte or another contract does not', () => {
  // eth_getCode of the Base Sepolia test vault, with the constructor's immutables zeroed
  const code = fs.readFileSync(new URL('./vault-runtime.hex', import.meta.url), 'utf8').trim();
  assert.equal(C.isPublishedVaultCode(code), true);
  const b = C.fromHex(code);
  const other = Uint8Array.from(b); other.fill(0xab, C.VAULT_CODE.immutables[0], C.VAULT_CODE.immutables[0] + 32);
  assert.equal(C.isPublishedVaultCode(C.toHex(other)), true, 'immutables differ per deployment and must not matter');
  const flipped = Uint8Array.from(b); flipped[100] ^= 1;
  assert.equal(C.isPublishedVaultCode(C.toHex(flipped)), false);
  const meta = Uint8Array.from(b); meta[meta.length - 5] ^= 1;
  assert.equal(C.isPublishedVaultCode(C.toHex(meta)), false);
  for (const bad of ['0x', '0x60806040', 'zz', C.toHex(b.slice(1))]) assert.equal(C.isPublishedVaultCode(bad), false);
});
t('published vault code: the constant equals the build artifact of this repository', () => {
  const art = (process.env.ZKNOX_DIR || '../../ETHDILITHIUM') + '/out/QbVaultV1.sol/QbVaultV1.json';
  const a = JSON.parse(fs.readFileSync(art, 'utf8')).deployedBytecode;
  const ranges = Object.values(a.immutableReferences).flat();
  assert.deepEqual(ranges.map((r) => r.start).sort((x, y) => x - y), C.VAULT_CODE.immutables);
  assert.ok(ranges.every((r) => r.length === 32));
  assert.equal(C.fromHex(a.object).length, C.VAULT_CODE.length);
  assert.equal(C.isPublishedVaultCode(a.object), true);
});
t('smart-account and sponsor detection', () => {
  assert.equal(C.isDelegated('0xef0100' + '7702770277027702770277027702770277027702'), true);
  for (const c of ['0x', '0xef0100', '0x6080', '0xef0100' + '00'.repeat(21)]) assert.equal(C.isDelegated(c), false);
  assert.equal(C.looksSponsored('[-32603] Gas Station 7702: Sentinel: Relay: FAILED_TIMEOUT'), true);
  assert.equal(C.looksSponsored('[4001] User rejected the request.'), false);
  assert.equal(C.looksSponsored('execution reverted'), false);
  assert.equal(C.codeHash('0x'), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
});
t('sponsored size: ML-DSA-65 fits under the network limit, ML-DSA-87 does not', () => {
  assert.equal(C.TX_SIZE_LIMIT, 131072);
  // measured on Base Sepolia: register 65 sent as 41,604 B arrived as 85,028 B through MetaMask's relayer; withdraw 41,668 -> 85,156
  assert.ok(C.sponsoredSize(41604) >= 85028 && C.sponsoredSize(41668) >= 85156);
  for (const n of [41604, 41668]) assert.equal(C.fitsSponsored(n), true);
  for (const n of [72484, 72548]) assert.equal(C.fitsSponsored(n), false);
  // the real call data sizes, from the calldata builders
  const k65 = new Uint8Array(38112), s65 = new Uint8Array(3309), k87 = new Uint8Array(67680), s87 = new Uint8Array(4627);
  const a = '0x1111111111111111111111111111111111111111';
  assert.equal(C.calldata.register(65, k65, s65).length, 41604);
  assert.equal(C.calldata.withdraw(a, 1n, 2n, k65, s65).length, 41668);
  assert.equal(C.calldata.register(87, k87, s87).length, 72484);
  assert.equal(C.calldata.withdraw(a, 1n, 2n, k87, s87).length, 72548);
  assert.equal(C.fitsSponsored(64384), true);
  assert.equal(C.fitsSponsored(64385), false);
});
t('transport errors are told apart from reverts', () => {
  assert.equal(C.looksTransport('[-32603] HTTP request failed.\n\nURL: https://sepolia.base.org/\nDetails: Network request failed'), true);
  assert.equal(C.looksTransport('Failed to fetch'), true);
  assert.equal(C.looksTransport('[3] execution reverted: HTTP request failed'), false);
  assert.equal(C.looksTransport('[4001] User rejected the request.'), false);
  assert.ok(C.FALLBACK_GAS * 12n / 10n > 2_400_000n && C.FALLBACK_GAS * 12n / 10n < 16_000_000n);
});
t('floor gas: what the call data alone costs', () => {
  assert.equal(C.floorGas(new Uint8Array(0)), 21000);
  assert.equal(C.floorGas(new Uint8Array(100)), 21000 + 1000);
  assert.equal(C.floorGas(new Uint8Array(100).fill(7)), 21000 + 4000);
  // measured on Base Sepolia: an ML-DSA-87 registration with 18,833 zero and 53,651 other bytes has a floor of 2,355,370
  const d = new Uint8Array(72484).fill(1); d.fill(0, 0, 18833);
  assert.equal(C.floorGas(d), 2355370);
  assert.ok(C.floorGas(d) > 2000000, 'a fixed 2,000,000 gas limit can never carry ML-DSA-87');
  assert.equal(C.looksLowGas('[-32000] intrinsic gas too low'), true);
  assert.equal(C.looksLowGas('execution reverted'), false);
});
console.log(`\n${n} passed`);
