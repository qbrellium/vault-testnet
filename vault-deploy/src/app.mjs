// Qbrellium Vault deploy page (Base Sepolia only). Everything goes through the user's wallet.
// Deploys through the deterministic deployment proxy (CREATE2):
//   helper, ML-DSA-65 verifier, ML-DSA-87 verifier: salt 0, so their addresses depend only on their code
//   (if they already exist at the predicted address they are reused: CREATE2 guarantees the same code);
//   test token and vault: random salt.
import * as C from '../../vault-app/src/core.mjs';
import D from './data.json';

const FACTORY = '0x4e59b44847b379578588920cA78FbF26c0B4956C';
const ZERO32 = new Uint8Array(32);
const CAP = 100_000n * 10n ** 18n; // deposit cap during the first 60 days
const CAP_DURATION = 60n * 24n * 3600n;

const $ = (id) => document.getElementById(id);
const say = (t) => { $('log').textContent = t + '\n' + $('log').textContent; };
let eth = null, account = null;
const rec = { network: 'Base Sepolia (84532)', compiler: D.compiler, steps: {} };

const announced = [];
window.addEventListener('eip6963:announceProvider', (e) => announced.push(e.detail));
async function findWallet(ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (window.ethereum) return window.ethereum;
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    if (announced.length) return announced[0].provider;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}
const errText = (e) => (e && (e.code !== undefined ? `[${e.code}] ` : '') + (e.message || String(e))) || 'error';
const rpc = (method, params = []) => eth.request({ method, params });

async function ensureChain() {
  if (parseInt(await rpc('eth_chainId'), 16) === C.CHAIN_ID) return;
  try { await rpc('wallet_switchEthereumChain', [{ chainId: '0x' + C.CHAIN_ID.toString(16) }]); } catch {}
  if (parseInt(await rpc('eth_chainId'), 16) !== C.CHAIN_ID) throw new Error('Switch your wallet to Base Sepolia (chain id 84532).');
}

const create2 = (salt, initcode) =>
  '0x' + C.toHex(C.keccak(C.concat([Uint8Array.of(0xff), C.fromHex(FACTORY), salt, C.keccak(initcode)]))).slice(-40);
const randomSalt = () => { const s = new Uint8Array(32); crypto.getRandomValues(s); return s; };
// one salt per page load for the token and for the vault: pressing Deploy again after a failure continues with the
// same addresses instead of deploying a second token
const salts = {};
const saltFor = (k) => (salts[k] ||= randomSalt());
const hasCode = async (a) => { const c = await rpc('eth_getCode', [a, 'latest']); return c && c !== '0x'; };
const codehash = async (a) => C.toHex(C.keccak(C.fromHex(await rpc('eth_getCode', [a, 'latest']))));
const callAddr = async (to, fn) => '0x' + (await rpc('eth_call', [{ to, data: C.toHex(C.calldata.none(fn)) }, 'latest'])).slice(-40);

async function send(label, data) {
  const tx = { from: account, to: FACTORY, data: C.toHex(data) };
  const est = BigInt(await rpc('eth_estimateGas', [tx]));
  let gas = (est * 12n) / 10n; if (gas > 16_000_000n) gas = 16_000_000n;
  tx.gas = '0x' + gas.toString(16);
  say(`${label}: confirm in your wallet (${(data.length / 1024).toFixed(1)} KB)…`);
  const hash = await rpc('eth_sendTransaction', [tx]);
  say(`${label}: sent ${hash}, waiting…`);
  for (let i = 0; i < 180; i++) {
    const r = await rpc('eth_getTransactionReceipt', [hash]);
    if (r) {
      if (parseInt(r.status, 16) !== 1) throw new Error(`${label} reverted on-chain. ${hash}`);
      return { hash, gasUsed: parseInt(r.gasUsed, 16) };
    }
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error(`${label}: no receipt after 6 minutes. ${hash}`);
}

/** Deploys initcode with salt unless code already exists at the CREATE2 address. */
async function step(key, label, initcode, salt) {
  const addr = create2(salt, initcode);
  if (await hasCode(addr)) {
    rec.steps[key] = { address: addr, reused: true, initcodeKeccak: C.toHex(C.keccak(initcode)) };
    say(`${label}: already deployed at ${addr} (same code, reused)`);
  } else {
    const r = await send(label, C.concat([salt, initcode]));
    if (!(await hasCode(addr))) throw new Error(`${label}: no code at ${addr} after the transaction`);
    rec.steps[key] = { address: addr, tx: r.hash, gasUsed: r.gasUsed, initcodeKeccak: C.toHex(C.keccak(initcode)) };
    say(`${label}: deployed at ${addr}`);
  }
  $('a-' + key).textContent = addr;
  render();
  return addr;
}

function render() { $('record').value = JSON.stringify(rec, null, 2); }

async function connect() {
  eth = await findWallet();
  if (!eth) { say('No wallet found. Use a desktop browser with a wallet extension.'); return; }
  try {
    account = (await rpc('eth_requestAccounts'))[0];
    await ensureChain();
    const bal = BigInt(await rpc('eth_getBalance', [account, 'latest']));
    $('account').textContent = `${account} (${C.formatAmount(bal)} ETH)`;
    if (!(await hasCode(FACTORY))) throw new Error('the deterministic deployment proxy is missing on this network');
    rec.deployer = account;
    $('deploy').disabled = false;
    say('Connected.');
  } catch (e) { say('Connect failed: ' + errText(e)); }
}

async function deployAll() {
  $('deploy').disabled = true;
  try {
    await ensureChain();
    const helperInit = C.fromHex(D.helper.initcode);
    const helper = await step('helper', 'Keccak helper', helperInit, ZERO32);
    if ((await codehash(helper)) !== D.helper.runtimeCodehash) throw new Error('helper code hash is not the one the verifiers expect');
    const hw = C.addressWord(helper);
    const v65 = await step('v65', 'ML-DSA-65 verifier', C.concat([C.fromHex(D.v65.creation), hw]), ZERO32);
    const v87 = await step('v87', 'ML-DSA-87 verifier', C.concat([C.fromHex(D.v87.creation), hw]), ZERO32);
    for (const [v, n] of [[v65, 'ML-DSA-65'], [v87, 'ML-DSA-87']]) {
      if ((await callAddr(v, 'f1600Helper')).toLowerCase() !== helper.toLowerCase()) throw new Error(`${n} verifier points to another helper`);
    }
    let token = $('token').value.trim();
    if (token) {
      if (!C.isAddress(token) || !(await hasCode(token))) throw new Error('the token address has no contract');
      rec.steps.token = { address: token, reused: true, note: 'existing token given by the user' };
      $('a-token').textContent = token;
    } else {
      token = await step('token', 'Test token VTEST (no value, open faucet)', C.fromHex(D.token.creation), saltFor('token'));
    }
    const vaultInit = C.concat([C.fromHex(D.vault.creation), C.addressWord(token), C.addressWord(v65), C.addressWord(v87), C.word(CAP), C.word(CAP_DURATION)]);
    const vault = await step('vault', 'QbVaultV1', vaultInit, saltFor('vault'));
    const checks = [['token', token], ['verifier65', v65], ['verifier87', v87]];
    for (const [fn, want] of checks) {
      if ((await callAddr(vault, fn)).toLowerCase() !== want.toLowerCase()) throw new Error(`vault.${fn}() does not match`);
    }
    rec.vaultParams = { depositCap: '100000 tokens for the first 60 days', context: 'qbrellium-vault-v1' };
    rec.checked = 'helper code hash, verifiers point to the helper, vault points to the token and both verifiers';
    render();
    $('done').hidden = false;
    $('vault-addr').textContent = vault;
    say('All done. Copy the record below and send it back.');
  } catch (e) {
    say('Stopped: ' + errText(e) + '\nNothing that already succeeded is lost: press Deploy again to continue.');
    $('deploy').disabled = false;
  }
}

$('connect').addEventListener('click', connect);
$('deploy').addEventListener('click', deployAll);
$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('record').value); say('Record copied.'); }
  catch { $('record').select(); say('Select-all done: press Ctrl+C.'); }
});
render();
