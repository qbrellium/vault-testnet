// Builds src/data.json from the ZKNox checkout's forge artifacts (solc 0.8.30, clean build).
// node extract.mjs <path to the ZKNox checkout>
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { keccak_256 } from '@noble/hashes/sha3.js';
const ed = process.argv[2];
const art = (n) => JSON.parse(fs.readFileSync(`${ed}/out/${n}.sol/${n}.json`, 'utf8'));
const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const kh = (h) => hex(keccak_256(Buffer.from(h.slice(2), 'hex')));
const runtime = fs.readFileSync(`${ed}/test/f1600_170.hex`, 'utf8').trim().replace(/^0x/, '');
const rlen = runtime.length / 2;
const helperInit = '0x61' + rlen.toString(16).padStart(4, '0') + '8061000b5f395ff3' + runtime;
const out = { compiler: null, helper: { initcode: helperInit, runtimeCodehash: kh('0x' + runtime) } };
for (const [k, n] of [['v65', 'ZKNOX_dilithium65'], ['v87', 'ZKNOX_dilithium87'], ['token', 'QbFaucetToken'], ['vault', 'QbVaultV1']]) {
  const a = art(n);
  const v = a.metadata.compiler.version;
  if (!v.startsWith('0.8.30')) throw new Error(`${n} was compiled with ${v}, not 0.8.30`);
  out.compiler = v;
  out[k] = { creation: a.bytecode.object, bytes: (a.bytecode.object.length - 2) / 2 };
}
if (out.helper.runtimeCodehash !== '0xc81c32521076a8d972e911488f29316721043e88b33e02914caae8432b89c20b') throw new Error('helper codehash differs from the verifiers\' F1600_CODEHASH');
fs.writeFileSync('src/data.json', JSON.stringify(out));
console.log('src/data.json', fs.statSync('src/data.json').size, 'bytes, compiler', out.compiler, 'sha256', createHash('sha256').update(fs.readFileSync('src/data.json')).digest('hex'));
