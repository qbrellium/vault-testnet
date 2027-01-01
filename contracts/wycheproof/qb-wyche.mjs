// Wycheproof ML-DSA-65/87 verify vectors -> calldata for verify(pk, m, sig, ctx) on the ZKNox verifier.
// Usage: node qb-wyche.mjs <65|87> <wycheproof json> <out json>
// The standard public key is expanded to the on-chain blob with the same code the other vector sets use.
import fs from 'fs';
import { ethers } from 'ethers';
import { ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { publicKeyToBlob65 } from './mldsa65.js';
import { publicKeyToBlob87 } from './mldsa87.js';

const [level, src, out] = process.argv.slice(2);
const ref = level === '65' ? ml_dsa65 : ml_dsa87;
const toBlob = level === '65' ? publicKeyToBlob65 : publicKeyToBlob87;
const hex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));
const iface = new ethers.Interface(['function verify(bytes pk, bytes m, bytes signature, bytes ctx) view returns (bool)']);
const j = JSON.parse(fs.readFileSync(src, 'utf8'));
const calls = [];
let noKey = 0;
for (const g of j.testGroups) {
  const pk = hex(g.publicKey);
  let blob = null;
  try { blob = toBlob(pk); } catch { blob = null; }
  for (const t of g.tests) {
    const msg = hex(t.msg), sig = hex(t.sig), ctx = hex(t.ctx ?? '');
    let nobleOk;
    try { nobleOk = ref.verify(sig, msg, pk, { context: ctx }); } catch { nobleOk = false; }
    const row = { tcId: t.tcId, comment: t.comment, flags: t.flags ?? [], expected: t.result === 'valid', noble: nobleOk, pkLen: pk.length, sigLen: sig.length, ctxLen: ctx.length };
    if (blob === null) { noKey++; row.data = null; } else {
      row.data = iface.encodeFunctionData('verify', [blob.startsWith('0x') ? blob : '0x' + blob, msg, sig, ctx]);
    }
    calls.push(row);
  }
}
fs.writeFileSync(out, JSON.stringify(calls));
const nobleDiff = calls.filter((c) => c.noble !== c.expected).length;
console.log(`level ${level}: ${calls.length} cases, expected valid ${calls.filter((c) => c.expected).length}, key not expandable ${noKey}, noble differs from Wycheproof ${nobleDiff}`);
