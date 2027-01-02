// Qbrellium Vault page: wallet glue and UI. Keys live only in page memory. No storage of keys or backup codes.
import * as C from './core.mjs';

const $ = (id) => document.getElementById(id);
const say = (t) => { $('log').textContent = t + '\n' + $('log').textContent; };
const show = (id, on = true) => { $(id).hidden = !on; };

let eth = null, account = null, vault = null, tokenAddr = null, decimals = 18;
let faucet = 0n;   // claim amount if the vault's token has an open faucet, else 0
let draft = null;   // { level, seed, code, checked } during setup; checked = the paper was typed back correctly
let key = null;     // the account's ML-DSA key once loaded
let trusted = false; // the vault's code and its verifiers match the published build
let smart = false;   // the account is an EIP-7702 smart account (wallets then tend to use a gas sponsor)
const kb = (n) => (n / 1024).toFixed(1);
const TOO_LARGE = (n) => `This transaction carries ${kb(n)} KB. A gas sponsor sends the data twice (about ${kb(C.sponsoredSize(n))} KB), and the network takes at most ${kb(C.TX_SIZE_LIMIT)} KB per transaction, so a sponsored confirmation ("Paid by …") can never be included.`;
const PAY_ETH = ' Pay the network fee in ETH from this account. MetaMask on desktop: choose ETH in the fee row of the confirmation, for every transaction. MetaMask Mobile gave us no way to do that: see "ML-DSA-87 and sponsored gas" on this page.';
// explains a wallet error; size is the call data length of the transaction that failed, if known
const why = (e, size) => {
  const t = errText(e);
  if (C.looksLowGas(t) && lastFloor) return t + ` The wallet sent this with a gas limit below what the data alone costs. This transaction needs at least ${lastFloor.toLocaleString('en-US')} gas, and this page asked for ${lastGas.toLocaleString('en-US')}. Some wallets fall back to a fixed 2,000,000 when their own estimate fails. In the wallet's confirmation, open the advanced settings, set the gas limit to ${lastGas.toLocaleString('en-US')}, and confirm again.`;
  if (!C.looksSponsored(t)) return t;
  return t + ' The wallet sent this through its gas sponsor and it did not go through. ' + (size && !C.fitsSponsored(size) ? TOO_LARGE(size) : '') + PAY_ETH + ' Then press the button again.';
};
let lastSize = 0; // call data length of the last transaction handed to the wallet
let lastFloor = 0, lastGas = 0; // its least possible gas, and the gas limit this page asked for

// ---------- wallet ----------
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
// wallets may put the whole request, 145 KB of hex, into an error message: keep the log readable
const short = (s) => { s = String(s).replace(/Request body:[^\n]*/g, 'Request body: (left out)'); return s.length > 700 ? s.slice(0, 700) + '…' : s; };
const errText = (e) => (e && (e.code !== undefined ? `[${e.code}] ` : '') + short(e.message || String(e))) || 'error';
const rpc = (method, params = []) => eth.request({ method, params });
const call = async (to, data) => rpc('eth_call', [{ to, data: C.toHex(data) }, 'latest']);
const callU = async (to, data) => BigInt(await call(to, data));

// Network details as published in the Base documentation. They are handed to the wallet; this page contacts no server.
const CHAIN_HEX = '0x' + C.CHAIN_ID.toString(16);
const CHAIN_PARAMS = {
  chainId: CHAIN_HEX, chainName: 'Base Sepolia', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: ['https://sepolia.base.org'], blockExplorerUrls: ['https://sepolia.basescan.org'],
};
async function ensureChain() {
  const id = parseInt(await rpc('eth_chainId'), 16);
  if (id === C.CHAIN_ID) return;
  try {
    await rpc('wallet_switchEthereumChain', [{ chainId: CHAIN_HEX }]);
  } catch (e) {
    if (e && e.code === 4001) throw new Error('Please switch your wallet to Base Sepolia (chain id 84532). ' + errText(e));
    // the wallet does not know the network yet: ask it to add it; the user confirms in the wallet
    say('Your wallet does not have Base Sepolia yet. Confirm adding it in your wallet…');
    try {
      await rpc('wallet_addEthereumChain', [CHAIN_PARAMS]);
    } catch (e2) {
      throw new Error('Please add Base Sepolia to your wallet (chain id 84532, RPC https://sepolia.base.org) and switch to it. ' + errText(e2));
    }
    if (parseInt(await rpc('eth_chainId'), 16) !== C.CHAIN_ID) {
      try { await rpc('wallet_switchEthereumChain', [{ chainId: CHAIN_HEX }]); } catch {}
    }
  }
  if (parseInt(await rpc('eth_chainId'), 16) !== C.CHAIN_ID) throw new Error('This page only runs on Base Sepolia. Switch your wallet to it and try again.');
}

async function connect() {
  say('Looking for a wallet…');
  eth = await findWallet();
  if (!eth) { say('No wallet found. On a computer, open this page in a browser with a wallet extension. On a phone, open it in the browser inside your wallet app.'); return false; }
  try {
    const accs = await rpc('eth_requestAccounts');
    account = accs[0];
    await ensureChain();
  } catch (e) { say('Connect failed: ' + errText(e)); return false; }
  $('account').textContent = account;
  hookWallet();
  show('s-vault');
  // a link may carry the vault address after '#'. It only fills the box; the user still presses the button
  const fromLink = location.hash.slice(1);
  if (C.isAddress(fromLink) && !$('vault').value) $('vault').value = fromLink;
  try { const v = localStorage.getItem('qb-vault-v1'); if (v && !$('vault').value) $('vault').value = v; } catch {}
  say('Connected: ' + account);
  return true;
}

// The wallet, not this page, decides which account is active. Follow it, and never keep a key across accounts.
let hooked = false;
function clearSecrets() {
  key = null; draft = null;
  for (const id of ['retype', 'w-code', 'w-to', 'w-amount', 'd-amount']) $(id).value = '';
  $('code').textContent = '';
  show('w-load'); show('w-ready', false); show('p-code', false); show('p-check', false);
}
function hookWallet() {
  if (hooked || typeof eth.on !== 'function') return;
  hooked = true;
  eth.on('accountsChanged', (accs) => {
    const a = accs && accs[0];
    if (!account || (a && a.toLowerCase() === account.toLowerCase())) return;
    clearSecrets();
    if (!a) {
      account = null; $('account').textContent = '-';
      for (const id of ['s-vault', 's-status', 's-setup', 's-deposit', 's-withdraw']) show(id, false);
      say('The wallet disconnected this site. Press "Connect wallet" to continue.');
      return;
    }
    account = a; $('account').textContent = a;
    say('The wallet switched to ' + a + '. Keys and codes were removed from this page.');
    if (vault) refresh().catch((e) => say('Could not read the vault: ' + errText(e)));
  });
  eth.on('chainChanged', () => { if (account) say('The wallet changed network. This page only runs on Base Sepolia and will ask to switch back before the next step.'); });
}

async function sendTx(label, to, data) {
  await ensureChain();
  const tx = { from: account, to, data: C.toHex(data) };
  say(label + ': estimating gas…');
  let est;
  try { est = BigInt(await rpc('eth_estimateGas', [tx])); } catch (e) {
    // a transport failure on a large request says nothing about the transaction itself: go on with a fixed limit
    if (data.length < C.LARGE_TX || !C.looksTransport(errText(e))) throw e;
    est = C.FALLBACK_GAS;
    say(`${label}: the wallet could not reach its node to estimate gas for ${kb(data.length)} KB of data. Going on with a fixed gas limit. If the wallet fails again at the next step, its connection cannot carry a transaction of this size.`);
  }
  let gas = (est * 12n) / 10n; if (gas > 16_000_000n) gas = 16_000_000n;
  tx.gas = '0x' + gas.toString(16);
  lastSize = data.length; lastFloor = C.floorGas(data); lastGas = Number(gas);
  if (!C.fitsSponsored(data.length)) say(`${label}: ${TOO_LARGE(data.length)}${PAY_ETH}`);
  say(`${label}: confirm in your wallet (${kb(data.length)} KB of data)…`);
  const hash = await rpc('eth_sendTransaction', [tx]);
  say(label + ': sent ' + hash + ', waiting…');
  for (let i = 0; i < 180; i++) {
    const r = await rpc('eth_getTransactionReceipt', [hash]);
    if (r) {
      if (parseInt(r.status, 16) !== 1) throw new Error(label + ' failed on-chain (reverted). ' + hash);
      say(label + ': done. ' + hash);
      return r;
    }
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error(label + ': no receipt after 6 minutes. ' + hash);
}

// ---------- state ----------
async function refresh() {
  if (!vault) return;
  const level = Number(await callU(vault, C.calldata.addr('levelOf', account)));
  const bal = await callU(vault, C.calldata.addr('balanceOf', account));
  const tbal = await callU(tokenAddr, C.calldata.addr('balanceOf', account));
  $('st-level').textContent = level ? 'ML-DSA-' + level : 'not registered';
  $('st-vault').textContent = C.formatAmount(bal, decimals);
  $('st-wallet').textContent = C.formatAmount(tbal, decimals);
  try { smart = C.isDelegated(await rpc('eth_getCode', [account, 'latest'])); } catch { smart = false; }
  show('smart-note', smart && level !== 65);
  show('s-setup', !level && trusted);
  show('s-deposit', !!level && trusted);
  show('s-withdraw', !!level);
  if (level && $('w-to').value === '') $('w-to').value = account;
  return level;
}

async function useVault() {
  const v = $('vault').value.trim();
  if (!C.isAddress(v)) { say('That is not a contract address.'); return; }
  try {
    const code = await rpc('eth_getCode', [v, 'latest']);
    if (!code || code === '0x') { say('No contract at that address on Base Sepolia.'); return; }
    const t = await call(v, C.calldata.none('token'));
    tokenAddr = '0x' + t.slice(-40);
    decimals = Number(await callU(tokenAddr, C.calldata.none('decimals')));
    vault = v;
    // Is this the vault code published in the repository, with the published verifiers? A link can carry any
    // address, and a look-alike contract could take a deposit. Without a match this page only lets you withdraw.
    trusted = false;
    try {
      if (C.isPublishedVaultCode(code)) {
        const v65 = '0x' + (await call(v, C.calldata.none('verifier65'))).slice(-40);
        const v87 = '0x' + (await call(v, C.calldata.none('verifier87'))).slice(-40);
        trusted = C.codeHash(await rpc('eth_getCode', [v65, 'latest'])) === C.VERIFIER_CODE_HASH[65]
          && C.codeHash(await rpc('eth_getCode', [v87, 'latest'])) === C.VERIFIER_CODE_HASH[87];
      }
    } catch { trusted = false; }
    show('v-warn', !trusted);
    // only our test token has claim(); for any other token this call reverts and the faucet stays hidden
    try { faucet = await callU(tokenAddr, C.calldata.none('CLAIM_AMOUNT')); } catch { faucet = 0n; }
    show('p-faucet', faucet > 0n);
    if (faucet > 0n) $('f-amount').textContent = C.formatAmount(faucet, decimals);
    try { localStorage.setItem('qb-vault-v1', v); } catch {}
    show('s-status');
    await refresh();
    say(trusted ? 'Vault loaded. Its code and verifiers match the published build.' : 'Vault loaded, but its code or its verifiers do not match the published build. This page will not register or deposit into it.');
  } catch (e) { say('Could not read the vault: ' + errText(e)); }
}

async function doClaim() {
  if (!vault || faucet === 0n) return;
  try {
    const next = await callU(tokenAddr, C.calldata.addr('nextClaimAt', account));
    const block = await rpc('eth_getBlockByNumber', ['latest', false]);
    if (BigInt(block.timestamp) < next) {
      say('This address already claimed today. You can claim again after ' + new Date(Number(next) * 1000).toISOString().replace('.000Z', ' UTC').replace('T', ' ') + '.');
      return;
    }
    await sendTx('Claim test tokens', tokenAddr, C.calldata.none('claim'));
    await refresh();
  } catch (e) { say('Claim failed: ' + errText(e)); }
}

// ---------- setup: level, backup code, backup check, register ----------
async function startSetup() {
  if (!trusted) { say('This page does not register a key in a contract it cannot match to the published vault code.'); return; }
  const level = Number(document.querySelector('input[name=level]:checked')?.value);
  if (![65, 87].includes(level)) { say('Choose a level first.'); return; }
  if (!$('permanent').checked) { say('Please confirm that the level and the key are permanent.'); return; }
  const seed = C.newSeed();
  draft = { level, seed, code: C.codeFromSeed(seed) };
  const box = $('code'); box.textContent = '';
  C.codeGroups(draft.code).forEach((g, i) => {
    const d = document.createElement('div'); d.className = 'w';
    d.textContent = `${i + 1}. ${g}`; box.appendChild(d);
  });
  show('p-code'); show('p-check', false); show('p-retype'); show('p-checked', false);
  $('wrote').checked = false;
  say(`A new ML-DSA-${level} backup code was created in this page's memory.`);
  if (level === 87) {
    // ML-DSA-87 cannot go through a gas sponsor (see TOO_LARGE), so the account itself needs ETH for the fee
    try {
      if (BigInt(await rpc('eth_getBalance', [account, 'latest'])) === 0n) say('This account holds no ETH. An ML-DSA-87 transaction is too large for a gas sponsor, so the account needs a little Base Sepolia test ETH to pay the fee itself. With ML-DSA-65 a sponsored confirmation fits.');
    } catch {}
  }
}

function hideCode() {
  if (!$('wrote').checked) { say('Write the 14 groups on paper first.'); return; }
  $('code').textContent = '';
  show('p-code', false); show('p-check');
  $('retype').value = '';
  say('Code hidden. Type it back from your paper.');
}

async function checkAndRegister() {
  if (!draft) { say('Create a backup code first.'); return; }
  if (!trusted) { say('This page does not register a key in a contract it cannot match to the published vault code.'); return; }
  if (!draft.checked) {
    // compare with the code that was shown, group by group, so a copying mistake can be found on the paper
    const shown = C.codeGroups(draft.code), typed = C.codeGroups($('retype').value);
    const chars = typed.join('').length;
    if (chars !== C.CODE_CHARS) { say(`Code check failed: the code has 14 groups of 4 characters (56), you typed ${chars}.`); return; }
    const wrong = shown.map((g, i) => (g === typed[i] ? 0 : i + 1)).filter(Boolean);
    if (wrong.length) { say(`Code check failed: group ${wrong.join(', ')} ${wrong.length > 1 ? 'do' : 'does'} not match the code you were shown. Check your paper. If the paper is wrong, press "Create my backup code" again and start over with a new code.`); return; }
    let typedSeed;
    try { typedSeed = C.seedFromCode($('retype').value); } catch (e) { say('Code check failed: ' + e.message); return; }
    if (C.toHex(typedSeed) !== C.toHex(draft.seed)) { say('Code check failed: this is not the code you were shown.'); return; }
    // the paper is right: take the code off the screen at once, so that it cannot end up in a screenshot
    draft.checked = true;
    $('retype').value = '';
    show('p-retype', false); show('p-checked');
  }
  const seed = draft.seed;
  try {
    say('Code matches. Building your key (this can take a few seconds)…');
    await new Promise((r) => setTimeout(r, 30));
    const k = C.keyFromSeed(draft.level, seed);
    const msg = C.registerMessage({ chainId: C.CHAIN_ID, vault, account, level: k.level, pkHash: k.pkHash });
    const sig = C.sign(k, msg);
    await sendTx('Register ML-DSA-' + k.level, vault, C.calldata.register(k.level, k.pk, sig));
    key = k; draft = null; $('retype').value = '';
    show('p-check', false); show('w-load', false); show('w-ready');
    await refresh();
  } catch (e) { say('Register failed: ' + why(e, lastSize) + (draft && draft.checked ? ' Your code is still in this page: press the button again, you do not need to type it.' : '')); }
}

// ---------- deposit ----------
async function doDeposit() {
  try {
    if (!trusted) throw new Error('this page does not deposit into a contract it cannot match to the published vault code');
    const amount = C.parseAmount($('d-amount').value, decimals);
    if (!$('d-have').checked) throw new Error('confirm that you still have your backup code; without it a deposit can never be withdrawn');
    const inWallet = await callU(tokenAddr, C.calldata.addr('balanceOf', account));
    if (amount > inWallet) throw new Error(`you have ${C.formatAmount(inWallet, decimals)} in your wallet, so you cannot deposit ${C.formatAmount(amount, decimals)}`);
    const allowance = await callU(tokenAddr, C.calldata.addr2('allowance', account, vault));
    if (allowance < amount) await sendTx('Approve exactly this amount', tokenAddr, C.calldata.approve(vault, amount));
    await sendTx('Deposit', vault, C.calldata.deposit(amount));
    $('d-amount').value = ''; $('d-have').checked = false;
    await refresh();
  } catch (e) { say('Deposit failed: ' + errText(e)); }
}

// ---------- withdraw ----------
async function loadKey() {
  try {
    if (C.looksLikeWords($('w-code').value)) throw new Error('this looks like a list of words. This page reads the backup code only (14 groups of 4 characters). An older word backup is the same key: the repository README explains how to convert it on your own machine');
    const seed = C.seedFromCode($('w-code').value);
    const level = Number(await callU(vault, C.calldata.addr('levelOf', account)));
    if (!level) throw new Error('this account is not registered in the vault');
    say(`Building your ML-DSA-${level} key…`);
    await new Promise((r) => setTimeout(r, 30));
    const k = C.keyFromSeed(level, seed); // the level always comes from the contract
    const onchain = (await call(vault, C.calldata.addr('pqKeyHash', account))).toLowerCase();
    if (C.toHex(k.fingerprint) !== onchain) throw new Error('this code is not the key registered for this account');
    key = k; $('w-code').value = '';
    show('w-load', false); show('w-ready');
    say('Key loaded. It matches the key registered on-chain.');
  } catch (e) { say('Could not load the key: ' + errText(e)); }
}

async function doWithdraw() {
  try {
    if (!key) throw new Error('load your key first');
    const to = $('w-to').value.trim();
    if (!C.isAddress(to)) throw new Error('invalid recipient address');
    if ([vault, tokenAddr].some((a) => a.toLowerCase() === to.toLowerCase())) throw new Error('the recipient cannot be the vault or the token contract');
    const amount = C.parseAmount($('w-amount').value, decimals);
    // say plainly why a withdrawal cannot work, before the wallet reports an opaque simulation error
    const inVault = await callU(vault, C.calldata.addr('balanceOf', account));
    if (amount > inVault) throw new Error(`you have ${C.formatAmount(inVault, decimals)} in the vault, so you cannot withdraw ${C.formatAmount(amount, decimals)}. Deposit first`);
    const nonce = await callU(vault, C.calldata.addr('nonces', account));
    const block = await rpc('eth_getBlockByNumber', ['latest', false]);
    const now = BigInt(block.timestamp);
    const deadline = C.checkDeadline(now + BigInt(C.DEFAULT_VALIDITY_S), now);
    const msg = C.withdrawMessage({ chainId: C.CHAIN_ID, vault, account, to, amount, nonce, deadline });
    const sig = C.sign(key, msg);
    await sendTx(`Withdraw (signature valid 5 minutes)`, vault, C.calldata.withdraw(to, amount, deadline, key.pk, sig));
    $('w-amount').value = '';
    await refresh();
  } catch (e) { say('Withdraw failed: ' + why(e, lastSize)); }
}

function forget() {
  clearSecrets();
  if (account) $('w-to').value = account;
  say('Key removed from this page. (The browser may still hold copies in memory until the tab is closed.)');
}

// ---------- wire up ----------
// one action at a time: a second click while a step is still running is ignored, so the same
// transaction can never be queued twice in the wallet
let running = false;
const on = (id, fn) => $(id).addEventListener('click', async () => {
  if (running) { say('Still working on the previous step. Finish or cancel it in your wallet first.'); return; }
  running = true;
  try { await fn(); } finally { running = false; }
});
on('connect', connect);
on('use-vault', useVault);
on('create', startSetup);
on('hide', hideCode);
on('register', checkAndRegister);
on('deposit', doDeposit);
on('claim', doClaim);
on('load', loadKey);
on('withdraw', doWithdraw);
on('forget', forget);
window.addEventListener('beforeunload', () => { key = null; draft = null; });
window.QbApp = { C };
