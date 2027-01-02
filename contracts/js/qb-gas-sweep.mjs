// Sends one valid, signed QbVaultV1 withdrawal as a real transaction with many different gas
// limits and records what the node and the contract do with each.
//
//   node qb-gas-sweep.mjs <rpc of a LOCAL anvil fork> <vault address> [level: 65 or 87]
//
// It only talks to anvil (it checks the client name and stops otherwise): it needs
// anvil_setBalance, evm_snapshot and account impersonation (--auto-impersonate). Nothing is
// sent to a public network. The ML-DSA key is derived from a fixed seed in this file and is a
// throwaway test key.
import { ethers } from 'ethers';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const [rpc, vaultAddr, levelArg] = process.argv.slice(2);
const level = Number(levelArg || 87);
if (!rpc || !vaultAddr || ![65, 87].includes(level)) {
  console.error('usage: node qb-gas-sweep.mjs <local anvil rpc> <vault> [65|87]');
  process.exit(2);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const p = new ethers.JsonRpcProvider(rpc, undefined, { batchMaxCount: 1 });
const client = await p.send('web3_clientVersion', []);
if (!/^anvil/i.test(client)) {
  console.error(`refusing to run against "${client}": this script is for a local anvil fork only`);
  process.exit(2);
}

const X = level === 87 ? '0x00000000000000000000000000000000005EED87' : '0x00000000000000000000000000000000005EED65';
const SEED = ethers.zeroPadValue(level === 87 ? '0x5eed87' : '0x5eed65', 32);
const abi = [
  'function token() view returns (address)',
  'function CONTEXT() view returns (bytes)',
  'function registerMessage(address,uint8,bytes32) view returns (bytes)',
  'function withdrawMessage(address,address,uint256,uint256) view returns (bytes)',
  'function register(uint8,bytes,bytes)',
  'function deposit(uint256)',
  'function withdraw(address,uint256,uint256,bytes,bytes)',
  'function nonces(address) view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function levelOf(address) view returns (uint8)',
  'function totalDeposits() view returns (uint256)',
  'error BadSignature()',
];
const vault = new ethers.Contract(vaultAddr, abi, p);
const iface = vault.interface;
const tokenAddr = await vault.token();
const token = new ethers.Contract(
  tokenAddr,
  ['function claim()', 'function approve(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)'],
  p,
);
const ctx = await vault.CONTEXT();
const BAD_SIG = iface.getError('BadSignature').selector;

function sign(msg) {
  const out = execFileSync('node', [path.join(here, `qb-sign${level}.mjs`), SEED, msg, ctx], { maxBuffer: 1 << 26 }).toString();
  return ethers.AbiCoder.defaultAbiCoder().decode(['bytes', 'bytes'], out);
}
const hex = (n) => '0x' + BigInt(n).toString(16);

// returns { rejected: message } or { status, gasUsed }
async function send(to, data, gas) {
  let hash;
  try {
    hash = await p.send('eth_sendTransaction', [{ from: X, to, data, gas: hex(gas) }]);
  } catch (e) {
    return { rejected: (e?.error?.message || e?.info?.error?.message || e?.shortMessage || String(e)).slice(0, 160) };
  }
  for (let i = 0; i < 120; i++) {
    const r = await p.send('eth_getTransactionReceipt', [hash]);
    if (r) return { status: Number(r.status), gasUsed: Number(r.gasUsed), hash };
    await new Promise((s) => setTimeout(s, 25));
  }
  // anvil took it into its pool but cannot put it in a block: clear the pool and report it
  await p.send('anvil_dropAllTransactions', []);
  return { rejected: 'taken into the local pool but never included' };
}
async function must(to, data, gas, what) {
  const r = await send(to, data, gas);
  if (r.rejected || r.status !== 1) throw new Error(`${what} failed: ${JSON.stringify(r)}`);
  return r;
}
async function state() {
  const [nonce, inVault, inWallet, total] = await Promise.all([
    vault.nonces(X),
    vault.balanceOf(X),
    token.balanceOf(X),
    vault.totalDeposits(),
  ]);
  return { nonce, inVault, inWallet, total };
}
const same = (a, b) => a.nonce === b.nonce && a.inVault === b.inVault && a.inWallet === b.inWallet && a.total === b.total;

// ---------- set up: fund, register, claim, deposit ----------
await p.send('anvil_setBalance', [X, hex(10n ** 18n)]);
const [pk] = sign('0x00');
const [, regSig] = sign(await vault.registerMessage(X, level, ethers.keccak256(pk)));
const reg = await must(vaultAddr, iface.encodeFunctionData('register', [level, pk, regSig]), 4_000_000, 'register');
await must(tokenAddr, token.interface.encodeFunctionData('claim'), 300_000, 'claim');
await must(tokenAddr, token.interface.encodeFunctionData('approve', [vaultAddr, ethers.MaxUint256]), 300_000, 'approve');
const DEP = 60n * 10n ** 18n;
const OUT = 40n * 10n ** 18n;
await must(vaultAddr, iface.encodeFunctionData('deposit', [DEP]), 400_000, 'deposit');

// ---------- one signed withdrawal, valid for nine minutes ----------
const now = (await p.getBlock('latest')).timestamp;
const deadline = now + 540;
const [, sig] = sign(await vault.withdrawMessage(X, X, OUT, deadline));
const data = iface.encodeFunctionData('withdraw', [X, OUT, deadline, pk, sig]);
const bytes = ethers.getBytes(data);
const zeros = bytes.reduce((n, b) => n + (b === 0 ? 1 : 0), 0);
const nonzeros = bytes.length - zeros;
const floor = 21000 + 10 * (zeros + 4 * nonzeros); // EIP-7623
const intrinsic = 21000 + 4 * zeros + 16 * nonzeros; // EIP-2028
const before = await state();

// what one gas limit does; the chain is rolled back afterwards
const seen = new Map();
async function probe(gas) {
  if (seen.has(gas)) return seen.get(gas);
  const snap = await p.send('evm_snapshot', []);
  // what eth_call says with the same gas: the revert reason, or that the gas limit is below what
  // the transaction must pay before it runs at all (anvil's pool does not check that itself)
  let reason = '';
  let tooLow = '';
  {
    const res = await fetch(rpc, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ from: X, to: vaultAddr, data, gas: hex(gas) }, 'latest'] }),
    });
    const j = await res.json();
    if (j.error) {
      const d = typeof j.error.data === 'string' ? j.error.data : '';
      const m = String(j.error.message || '');
      if (/intrinsic gas|gas floor|GasLimit/i.test(m)) tooLow = m.slice(0, 90);
      if (d.startsWith(BAD_SIG)) reason = 'revert BadSignature()';
      else if (d.length > 2) reason = 'revert ' + d.slice(0, 10);
      else if (/revert/i.test(m)) reason = 'revert with empty data';
      else reason = m.replace(/^EVM error /, '').slice(0, 90);
    }
  }
  const r = tooLow ? { rejected: tooLow } : await send(vaultAddr, data, gas);
  const after = await state();
  let kind;
  if (r.rejected) {
    kind = 'refused';
    if (!same(before, after)) throw new Error(`gas ${gas}: refused but state changed`);
  } else if (r.status === 1) {
    kind = 'done';
    if (after.nonce !== before.nonce + 1n || after.inVault !== before.inVault - OUT || after.inWallet !== before.inWallet + OUT || after.total !== before.total - OUT)
      throw new Error(`gas ${gas}: succeeded but state is not the full withdrawal`);
  } else {
    kind = 'failed';
    if (!same(before, after)) throw new Error(`gas ${gas}: FAILED TRANSACTION LEFT A TRACE ${JSON.stringify(after, (k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  }
  const out = { gas, kind, gasUsed: r.gasUsed ?? null, note: r.rejected || reason };
  seen.set(gas, out);
  if (!(await p.send('evm_revert', [snap]))) throw new Error('evm_revert failed');
  return out;
}

// smallest gas whose outcome is not `lowKind`, between lo (lowKind) and hi (something else)
async function boundary(lo, hi, lowKind) {
  if ((await probe(lo)).kind !== lowKind) throw new Error(`expected ${lowKind} at ${lo}`);
  if ((await probe(hi)).kind === lowKind) throw new Error(`expected not ${lowKind} at ${hi}`);
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if ((await probe(mid)).kind === lowKind) lo = mid;
    else hi = mid;
  }
  return hi;
}

const TOP = 4_000_000;
const firstIncluded = await boundary(100_000, TOP, 'refused');
const firstDone = (await probe(firstIncluded)).kind === 'done' ? firstIncluded : await boundary(firstIncluded, TOP, 'failed');

// a table across the interesting range, and the all-or-nothing check at every point of it
const points = new Set([100_000, 1_000_000, 2_000_000, firstIncluded - 1, firstIncluded, firstDone - 1, firstDone, firstDone + 50_000, 3_000_000, TOP]);
for (let g = firstIncluded; g < firstDone; g += Math.max(250, Math.floor((firstDone - firstIncluded) / 40))) points.add(g);
for (let g = firstDone - 40; g <= firstDone + 5; g++) points.add(g);
for (const g of points) await probe(g);
const rows = [...seen.values()].sort((a, b) => a.gas - b.gas);
// outcomes must be ordered: refused, then failed, then done
const order = { refused: 0, failed: 1, done: 2 };
for (let i = 1; i < rows.length; i++) if (order[rows[i].kind] < order[rows[i - 1].kind]) throw new Error(`not monotonic at gas ${rows[i].gas}`);
const failedRows = rows.filter((r) => r.kind === 'failed');
const reasons = {};
for (const r of failedRows) reasons[r.note || '(none)'] = (reasons[r.note || '(none)'] || 0) + 1;

// ---------- for real, without rolling back ----------
let replay = 'no failing window: the first included gas limit already completes';
if (firstDone > firstIncluded) {
  const r1 = await send(vaultAddr, data, firstDone - 1);
  const mid = await state();
  if (r1.rejected || r1.status !== 0 || !same(before, mid)) throw new Error('starved transaction: unexpected outcome ' + JSON.stringify(r1));
  const r2 = await send(vaultAddr, data, firstDone + 200_000);
  const end = await state();
  if (r2.rejected || r2.status !== 1 || end.nonce !== before.nonce + 1n || end.inVault !== before.inVault - OUT || end.inWallet !== before.inWallet + OUT)
    throw new Error('the same signature did not go through after a starved attempt: ' + JSON.stringify(r2));
  replay = `starved tx (gas ${firstDone - 1}) included and failed, gas charged ${r1.gasUsed}; same signature then completed with gas used ${r2.gasUsed}`;
}

console.log(JSON.stringify({
  client, chainId: Number((await p.getNetwork()).chainId), block: await p.getBlockNumber(), vault: vaultAddr, level,
  registerGasUsed: reg.gasUsed,
  withdrawDataBytes: bytes.length, zeroBytes: zeros, nonzeroBytes: nonzeros,
  floorGasByFormula: floor, standardIntrinsicByFormula: intrinsic,
  firstGasTheNodeIncludes: firstIncluded, firstGasThatCompletes: firstDone, failingWindow: firstDone - firstIncluded,
  probed: rows.length, refused: rows.filter((r) => r.kind === 'refused').length, includedButFailed: failedRows.length, completed: rows.filter((r) => r.kind === 'done').length,
  failedReasons: reasons,
  everyFailureLeftStateUnchanged: true,
  replay,
}, null, 2));
console.log('\n gas limit | outcome | gas charged | note');
// the first and last row of every run of identical outcomes
const keyOf = (r) => (r ? r.kind + '|' + (r.note || '') : '');
rows.forEach((r, i) => {
  if (keyOf(r) !== keyOf(rows[i - 1]) || keyOf(r) !== keyOf(rows[i + 1]))
    console.log(`${String(r.gas).padStart(10)} | ${r.kind.padEnd(7)} | ${String(r.gasUsed ?? '-').padStart(11)} | ${r.note || ''}`);
});
