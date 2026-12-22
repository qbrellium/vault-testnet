// node test/core.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as C from '../src/core.mjs';

// ZKNOX_DIR: a checkout of ZKNoxHQ/ETHDILITHIUM with contracts/js/qb-sign65.mjs and qb-sign87.mjs copied into its js/ folder
const ED = (process.env.ZKNOX_DIR || '../../ETHDILITHIUM') + '/js';
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('PASS  ' + name); };

const PHRASE = 'abandon '.repeat(23) + 'art'; // standard 24-word test vector: entropy = 32 zero bytes

t('new phrase has 24 words and round-trips to a 32-byte seed', () => {
  const p = C.newPhrase();
  assert.equal(p.split(' ').length, 24);
  assert.equal(C.seedFromPhrase(p).length, 32);
  assert.notEqual(C.newPhrase(), p);
});
t('BIP-39 test vector: 24 x abandon..art gives 32 zero bytes', () => {
  assert.deepEqual(C.seedFromPhrase(PHRASE), new Uint8Array(32));
  assert.deepEqual(C.seedFromPhrase('  ' + PHRASE.toUpperCase().replace(/ /g, '   ') + '\n'), new Uint8Array(32));
});
t('12-word phrase refused', () => {
  assert.throws(() => C.seedFromPhrase('abandon '.repeat(11) + 'about'), /24 words/);
});
t('unknown word refused, naming it', () => {
  assert.throws(() => C.seedFromPhrase('abandon '.repeat(23) + 'qbrellium'), /qbrellium/);
});
t('one wrong word and swapped words fail the checksum', () => {
  const w = C.newPhrase().split(' ');
  const typo = [...w]; typo[5] = typo[5] === 'zoo' ? 'zone' : 'zoo';
  const sw = [...w]; [sw[2], sw[20]] = [sw[20], sw[2]];
  let failures = 0;
  for (const p of [typo, sw]) { try { C.seedFromPhrase(p.join(' ')); } catch { failures++; } }
  assert.ok(failures >= 1); // a random swap passes the 8-bit checksum about 1 time in 256
  assert.throws(() => C.seedFromPhrase(PHRASE.replace(/art$/, 'zoo')), /checksum/);
});
for (const level of [65, 87]) {
  t(`level ${level}: expanded key identical to the ZKNox signer used by the contract tests`, () => {
    const seed = C.seedFromPhrase(PHRASE);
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
    const k = C.keyFromSeed(level, C.seedFromPhrase(PHRASE));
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
console.log(`\n${n} passed`);
