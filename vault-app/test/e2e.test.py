# End-to-end test of the Vault page: headless browser + a mock wallet that forwards to a local anvil.
# Needs: anvil --hardfork osaka --chain-id 84532 --port 8570, contracts from script/DeployVaultLocal.s.sol.
# Run: python3 test/e2e.test.py <vault address>
# The vault's token must be the faucet token (QbFaucetToken); each user claims from the page.
#
# The same checks can run against the contracts deployed on Base Sepolia, on a local fork (nothing is sent to the
# real network). Use two fresh addresses, because a level cannot be changed once an address has registered:
#   anvil --fork-url https://sepolia.base.org --chain-id 84532 --port 8571 --hardfork osaka --auto-impersonate
#   cast rpc anvil_setBalance <address 1> 0x16345785D8A0000 --rpc-url http://127.0.0.1:8571   (and address 2)
#   QB_E2E_RPC=http://127.0.0.1:8571 QB_E2E_ACCOUNTS=<address 1>,<address 2> python3 test/e2e.test.py <public vault address>
import sys, os, pathlib, re, subprocess, json, urllib.request
from playwright.sync_api import sync_playwright

PAGE = pathlib.Path(__file__).resolve().parent.parent / "dist" / "qbrellium-vault.html"
VAULT = sys.argv[1]
RPC = os.environ.get("QB_E2E_RPC", "http://127.0.0.1:8570")
A, B = os.environ.get("QB_E2E_ACCOUNTS", "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266,0x70997970C51812dc3A010C7d01b50e0d17dc79C8").split(",")
OTHER = os.environ.get("QB_E2E_OTHER", "0x000000000000000000000000000000000000E2E7")  # never registered; only read, never sends
MOCK = """
window.__sent = []; window.__h = {}; window.__acct = '%(acct)s'; window.__failNext = 0; window.__estFail = 0; window.__lowGas = 0;
window.__emit = (ev, arg) => (window.__h[ev] || []).forEach((f) => f(arg));
window.ethereum = { isMetaMask: true, on(ev, fn) { (window.__h[ev] = window.__h[ev] || []).push(fn); },
  request: async ({ method, params }) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [window.__acct];
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'eth_estimateGas' && window.__estFail && params[0].data.length > 60000) {
      // what one mobile wallet reported for a large estimate request: a transport error that quotes the whole request
      window.__estFail--; const e = new Error('HTTP request failed.\\n\\nURL: https://sepolia.base.org/\\nRequest body: ' + JSON.stringify({ method, params }) + '\\n\\nDetails: Network request failed\\nVersion: viem@2.47.6'); e.code = -32603; throw e;
    }
    if (method === 'eth_sendTransaction') {
      // what a wallet reports when its gas sponsor gives up on a large transaction
      // what a node answers when the wallet replaced the page's gas limit with one below the data's floor cost
      if (window.__lowGas) { window.__lowGas--; const e = new Error('intrinsic gas too low'); e.code = -32000; throw e; }
      if (window.__failNext) { window.__failNext--; const e = new Error('Gas Station 7702: Sentinel: Relay: transaction failed: FAILED_TIMEOUT'); e.code = -32603; throw e; }
      window.__sent.push(params[0]);
    }
    // the page's CSP blocks fetch (as it should); a real wallet talks to its extension, the mock to Python
    const j = JSON.parse(await window.__rpc(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || [] })));
    if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; throw e; }
    return j.result;
  } };
"""
results = []
def check(name, cond, extra=""):
    results.append(bool(cond)); print(("PASS  " if cond else "FAIL  ") + name + (" " + str(extra) if extra else ""))

def log(page): return page.text_content("#log")
def wait_log(page, text, t=180000): page.wait_for_function("(t) => document.getElementById('log').textContent.includes(t)", arg=text, timeout=t)

def cast_call(sig, *args):
    return subprocess.run(["cast", "call", VAULT, sig, *args, "--rpc-url", RPC], capture_output=True, text=True).stdout.strip()

def run_user(b, acct, level, amount_in, amount_out):
    ctx = b.new_context(viewport={"width": 390, "height": 860})
    page = ctx.new_page()
    reqs = []
    page.on("request", lambda r: reqs.append(r.url))
    page.expose_function("__rpc", lambda body: urllib.request.urlopen(urllib.request.Request(RPC, data=body.encode(), headers={"content-type": "application/json"}), timeout=120).read().decode())
    page.add_init_script(MOCK % {"acct": acct, "rpc": RPC})
    page.goto(PAGE.as_uri())
    page.click("#connect"); wait_log(page, "Connected")
    page.fill("#vault", VAULT); page.click("#use-vault"); wait_log(page, "Vault loaded")
    check(f"[{level}] vault code and verifiers recognised as the published build", "match the published build" in log(page) and not page.is_visible("#v-warn"))
    check(f"[{level}] not registered at first, setup shown", page.text_content("#st-level") == "not registered" and page.is_visible("#s-setup"))
    # faucet: one claim works, a second one the same day sends nothing
    check(f"[{level}] faucet shown for the faucet token", page.is_visible("#p-faucet") and page.text_content("#f-amount") == "100")
    n0 = page.evaluate("window.__sent.length")
    page.evaluate("() => { const b = document.getElementById('claim'); b.click(); b.click(); b.click(); }")
    wait_log(page, "Claim test tokens: done")
    check(f"[{level}] three fast clicks on the faucet send one transaction", page.evaluate("window.__sent.length") == n0 + 1 and "Still working on the previous step" in page.text_content("#log"), page.evaluate("window.__sent.length") - n0)
    try: page.wait_for_function("() => document.getElementById('st-wallet').textContent === '100'", timeout=60000)
    except Exception: pass
    check(f"[{level}] claim puts 100 in the wallet", page.text_content("#st-wallet") == "100", page.text_content("#st-wallet"))
    n_claim = page.evaluate("window.__sent.length")
    page.click("#claim"); wait_log(page, "already claimed today")
    check(f"[{level}] second claim the same day sends nothing", page.evaluate("window.__sent.length") == n_claim)
    # refuses to create without confirming permanence
    page.check(f"input[name=level][value='{level}']"); page.click("#create")
    check(f"[{level}] refuses to start without the permanence checkbox", "confirm that the level" in log(page) and not page.is_visible("#p-code"))
    page.check("#permanent"); page.click("#create")
    groups = [w.split(". ", 1)[1] for w in page.eval_on_selector_all("#code .w", "els => els.map(e => e.textContent)")]
    check(f"[{level}] 14 groups of 4 characters shown", len(groups) == 14 and all(re.fullmatch(r"[0-9A-HJKMNP-TV-Z]{4}", g) for g in groups), groups if len(groups) != 14 else "")
    page.click("#hide")
    check(f"[{level}] code stays until the paper checkbox is ticked", page.is_visible("#p-code"))
    page.check("#wrote"); page.click("#hide")
    check(f"[{level}] code removed from the page after hiding", page.eval_on_selector_all("#code .w", "e => e.length") == 0 and " ".join(groups[:3]) not in page.evaluate("document.body.innerText") and groups[0] + groups[1] not in page.content())
    sent0 = page.evaluate("window.__sent.length")
    bad = list(groups); bad[7] = ("0" if bad[7][0] != "0" else "1") + bad[7][1:]
    page.fill("#retype", " ".join(bad)); page.click("#register"); wait_log(page, "group 8 does not match")
    two = list(bad); two[11] = two[11][:3] + ("Z" if two[11][3] != "Z" else "Y")
    page.fill("#retype", " ".join(two)); page.click("#register"); wait_log(page, "group 8, 12 do not match")
    page.fill("#retype", " ".join(groups[:13])); page.click("#register"); wait_log(page, "you typed 52")
    check(f"[{level}] a wrong backup names the wrong groups and sends nothing", page.evaluate("window.__sent.length") == sent0)
    # the paper is right but the wallet's gas sponsor fails: the code must be off the screen, and a retry needs no typing
    page.evaluate("window.__failNext = 1")
    page.fill("#retype", "-".join(groups).lower().replace("0", "o")); page.click("#register")
    wait_log(page, "press the button again, you do not need to type it", 300000)
    body = page.evaluate("document.body.innerText") + page.input_value("#retype")
    check(f"[{level}] after a correct check the typed code is gone from the page, also when the registration fails", not page.is_visible("#retype") and page.input_value("#retype") == "" and page.is_visible("#p-checked") and groups[0] not in body.upper().replace("O", "0") and page.evaluate("window.__sent.length") == sent0)
    check(f"[{level}] a gas-sponsor failure is explained in plain words", "Pay the network fee in ETH" in log(page) and "Then press the button again" in log(page))
    check(f"[{level}] size limit: {'told before sending that a sponsor cannot carry this transaction' if level == 87 else 'no size warning at this level'}", ("can never be included" in log(page)) == (level == 87) and ("131" not in log(page) if level == 65 else "128.0 KB per transaction" in log(page)))
    page.evaluate("window.__lowGas = 1")
    page.click("#register"); wait_log(page, "set the gas limit to", 300000)
    check(f"[{level}] wallet sends with too little gas: the page names the least gas and the limit to set", "needs at least" in log(page) and "intrinsic gas too low" in log(page) and page.evaluate("window.__sent.length") == sent0)
    page.click("#register")
    wait_log(page, f"Register ML-DSA-{level}: done", 300000)
    page.wait_for_function("(l) => document.getElementById('st-level').textContent === 'ML-DSA-' + l", arg=str(level), timeout=60000)
    check(f"[{level}] registered on-chain at the chosen level", page.text_content("#st-level") == f"ML-DSA-{level}" and cast_call("levelOf(address)(uint8)", acct) == str(level))
    # deposit
    # with the key still loaded after registering: a withdrawal before any deposit is refused with a plain reason
    page.fill("#w-amount", "1"); page.fill("#w-to", acct); page.click("#withdraw"); wait_log(page, "you have 0 in the vault")
    check(f"[{level}] withdraw before deposit is refused with a plain reason, nothing sent", page.evaluate("window.__sent.length") == sent0 + 1)
    page.fill("#w-amount", "")
    page.check("#d-have"); page.fill("#d-amount", "1000000"); page.click("#deposit"); wait_log(page, "so you cannot deposit")
    check(f"[{level}] deposit above the wallet balance is refused, nothing sent", page.evaluate("window.__sent.length") == sent0 + 1)
    page.uncheck("#d-have")
    page.fill("#d-amount", amount_in); page.click("#deposit"); wait_log(page, "confirm that you still have your backup code")
    check(f"[{level}] deposit refused until the backup-code box is ticked", page.evaluate("window.__sent.length") == sent0 + 1)
    page.check("#d-have"); page.click("#deposit"); wait_log(page, "Deposit: done")
    try: page.wait_for_function("(v) => document.getElementById('st-vault').textContent === v", arg=amount_in, timeout=60000)
    except Exception: pass
    check(f"[{level}] deposit shows in the vault", page.text_content("#st-vault") == amount_in, page.text_content("#st-vault"))
    sends = page.evaluate("window.__sent.length")
    # forget the key, then load it back from the code; first try a mistyped code and a different code
    page.click("#forget")
    typo = list(groups); typo[3] = typo[3][:2] + ("7" if typo[3][2] != "7" else "8") + typo[3][3]
    page.fill("#w-code", " ".join(typo)); page.click("#load"); wait_log(page, "check characters do not match")
    check(f"[{level}] a mistyped code is caught by its check characters", not page.is_visible("#w-ready"))
    page.fill("#w-code", "legal winner thank year wave sausage worth useful legal winner thank year"); page.click("#load"); wait_log(page, "looks like a list of words")
    check(f"[{level}] words typed instead of a code get a plain answer", not page.is_visible("#w-ready"))
    other_code = page.evaluate("window.QbApp.C.codeFromSeed(window.QbApp.C.newSeed())")
    page.fill("#w-code", other_code); page.click("#load"); wait_log(page, "not the key registered")
    check(f"[{level}] a different code is refused before signing", not page.is_visible("#w-ready"))
    page.fill("#w-code", " ".join(groups)); page.click("#load"); wait_log(page, "Key loaded")
    n_before = page.evaluate("window.__sent.length")
    page.fill("#w-amount", amount_out); page.fill("#w-to", VAULT); page.click("#withdraw"); wait_log(page, "cannot be the vault")
    check(f"[{level}] withdrawing into the vault itself is refused before signing", page.evaluate("window.__sent.length") == n_before)
    page.fill("#w-to", acct)
    # the wallet cannot carry the large estimate request to its node: the page goes on with a fixed gas limit
    page.evaluate("window.__estFail = 1")
    page.click("#withdraw"); wait_log(page, "Withdraw (signature valid 5 minutes): done", 300000)
    last = page.evaluate("window.__sent[window.__sent.length - 1]")
    check(f"[{level}] wallet fails to estimate gas for the large request: fixed gas limit used, withdrawal still done, log stays short", "Going on with a fixed gas limit" in log(page) and int(last["gas"], 16) == 3600000 and len(log(page)) < 20000)
    left = str(round(float(amount_in) - float(amount_out), 6)).rstrip("0").rstrip(".")
    try: page.wait_for_function("(v) => document.getElementById('st-vault').textContent === v", arg=left, timeout=60000)
    except Exception: pass
    check(f"[{level}] withdraw done, vault balance {left}", page.text_content("#st-vault") == left, page.text_content("#st-vault"))
    tx = page.evaluate("window.__sent")
    sizes = [len(t["data"]) // 2 - 1 for t in tx]
    print("    tx data sizes (bytes):", sizes)
    # the wallet switches account while a key is loaded: the key must go, the page must show the new account
    page.fill("#w-amount", "1")
    page.evaluate("(a) => { window.__acct = a; window.__emit('accountsChanged', [a]); }", OTHER)
    wait_log(page, "The wallet switched to")
    try: page.wait_for_function("() => document.getElementById('st-level').textContent === 'not registered'", timeout=60000)
    except Exception: pass
    check(f"[{level}] wallet switches account: key removed, page follows the new account", page.text_content("#account").lower() == OTHER.lower() and page.text_content("#st-level") == "not registered" and not page.is_visible("#w-ready") and not page.is_visible("#s-withdraw") and page.is_visible("#s-setup") and page.input_value("#w-amount") == "")
    page.evaluate("(a) => { window.__acct = a; window.__emit('accountsChanged', [a]); }", acct)
    try: page.wait_for_function("(l) => document.getElementById('st-level').textContent === 'ML-DSA-' + l", arg=str(level), timeout=60000)
    except Exception: pass
    check(f"[{level}] switching back shows the registered account, with the key not loaded", page.text_content("#st-level") == f"ML-DSA-{level}" and page.is_visible("#w-load") and not page.is_visible("#w-ready") and page.input_value("#w-to").lower() == acct.lower())
    page.evaluate("window.__emit('accountsChanged', [])")
    wait_log(page, "The wallet disconnected this site")
    check(f"[{level}] wallet disconnects: all sections close", not page.is_visible("#s-status") and not page.is_visible("#s-withdraw") and page.text_content("#account") == "-")
    external = [u for u in reqs if not u.startswith("file:")]
    check(f"[{level}] page made no requests other than the mock wallet's", not external, external)
    ctx.close()

def rpc_raw(method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    return json.loads(urllib.request.urlopen(urllib.request.Request(RPC, data=body, headers={"content-type": "application/json"}), timeout=120).read())["result"]

def open_vault(b, acct, vault):
    ctx = b.new_context(viewport={"width": 390, "height": 860}); page = ctx.new_page()
    page.expose_function("__rpc", lambda body: urllib.request.urlopen(urllib.request.Request(RPC, data=body.encode(), headers={"content-type": "application/json"}), timeout=120).read().decode())
    page.add_init_script(MOCK % {"acct": acct, "rpc": RPC})
    page.goto(PAGE.as_uri()); page.click("#connect"); wait_log(page, "Connected")
    page.fill("#vault", vault); page.click("#use-vault"); wait_log(page, "Vault loaded")
    return ctx, page

def run_trust_cases(b):
    # these cases rewrite code on the test chain (anvil only) and undo it afterwards
    snap = rpc_raw("evm_snapshot", [])
    code = rpc_raw("eth_getCode", [VAULT, "latest"])
    # 1. the same vault code with one byte changed in its metadata trailer, at another address
    fake = "0x00000000000000000000000000000000000fa4e1"
    tail = code[:-10] + ("0" if code[-10] != "0" else "1") + code[-9:]
    rpc_raw("anvil_setCode", [fake, tail])
    ctx, page = open_vault(b, OTHER, fake)
    n0 = page.evaluate("window.__sent.length")
    check("a contract that is not the published vault code: warning shown, no setup, no deposit", page.is_visible("#v-warn") and not page.is_visible("#s-setup") and not page.is_visible("#s-deposit") and "do not match the published build" in log(page) and page.evaluate("window.__sent.length") == n0)
    ctx.close()
    # 2. the published vault code pointing at a verifier whose code was changed
    v65 = "0x" + rpc_raw("eth_call", [{"to": VAULT, "data": "0x" + subprocess.run(["cast", "sig", "verifier65()"], capture_output=True, text=True).stdout.strip()[2:]}, "latest"])[-40:]
    rpc_raw("anvil_setCode", [v65, rpc_raw("eth_getCode", [v65, "latest"]) + "00"])
    ctx, page = open_vault(b, OTHER, VAULT)
    check("the published vault code with a different verifier behind it: warning shown, no setup", page.is_visible("#v-warn") and not page.is_visible("#s-setup"))
    ctx.close()
    rpc_raw("evm_revert", [snap])
    # 3. the real vault again, from an account that is an EIP-7702 smart account
    snap = rpc_raw("evm_snapshot", [])
    rpc_raw("anvil_setCode", [OTHER, "0xef0100" + "7702770277027702770277027702770277027702"])
    ctx, page = open_vault(b, OTHER, VAULT)
    check("smart account (EIP-7702): the page says so before a level is chosen, and the vault is still trusted", page.is_visible("#smart-note") and page.is_visible("#s-setup") and not page.is_visible("#v-warn"))
    ctx.close()
    rpc_raw("evm_revert", [snap])
    ctx, page = open_vault(b, OTHER, VAULT)
    check("ordinary account: no smart-account note", not page.is_visible("#smart-note") and page.is_visible("#s-setup"))
    # an account without ETH chooses ML-DSA-87: it is told at once that it needs ETH, before it writes a code down
    page.check("input[name=level][value='65']"); page.check("#permanent"); page.click("#create"); wait_log(page, "A new ML-DSA-65 backup code")
    no65 = "holds no ETH" not in log(page)
    page.check("input[name=level][value='87']"); page.click("#create"); wait_log(page, "A new ML-DSA-87 backup code")
    try: wait_log(page, "holds no ETH", 20000)
    except Exception: pass
    check("account without ETH: warned when it chooses ML-DSA-87, not for ML-DSA-65", no65 and "holds no ETH" in log(page))
    page.click("#h87 summary")
    check("the page explains ML-DSA-87 and sponsored gas", page.is_visible("#h87 p") and "131,072 bytes" in page.text_content("#h87"))
    ctx.close()

NET_MOCK = """
window.__asked = []; window.__chain = '0x1';
window.ethereum = { isMetaMask: true, on() {},
  request: async ({ method, params }) => {
    window.__asked.push(method);
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['%(acct)s'];
    if (method === 'eth_chainId') return window.__chain;
    if (method === 'wallet_switchEthereumChain') {
      if (window.__known) { window.__chain = params[0].chainId; return null; }
      const e = new Error('Unrecognized chain ID "0x14a34". Try adding the chain using wallet_addEthereumChain first.'); e.code = %(code)s; throw e;
    }
    if (method === 'wallet_addEthereumChain') {
      if (%(refuse)s) { const e = new Error('User rejected the request.'); e.code = 4001; throw e; }
      window.__added = params[0]; window.__known = true; if (%(autoswitch)s) window.__chain = params[0].chainId; return null;
    }
    const j = JSON.parse(await window.__rpc(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || [] })));
    if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; throw e; }
    return j.result;
  } };
"""
def run_network_cases(b):
    def start(code, refuse, autoswitch):
        ctx = b.new_context(viewport={"width": 390, "height": 860}); page = ctx.new_page()
        page.expose_function("__rpc", lambda body: urllib.request.urlopen(urllib.request.Request(RPC, data=body.encode(), headers={"content-type": "application/json"}), timeout=120).read().decode())
        page.add_init_script(NET_MOCK % {"acct": A, "code": code, "refuse": refuse, "autoswitch": autoswitch})
        page.goto(PAGE.as_uri()); page.click("#connect"); return page
    page = start("4902", "false", "true"); wait_log(page, "Connected")
    added = page.evaluate("window.__added")
    check("network missing in the wallet: the page asks to add Base Sepolia, then connects", added and added["chainId"] == "0x14a34" and added["rpcUrls"] == ["https://sepolia.base.org"] and added["chainName"] == "Base Sepolia" and added["blockExplorerUrls"] == ["https://sepolia.basescan.org"], added)
    page = start("-32603", "false", "false"); wait_log(page, "Connected")
    check("wallet adds the network without switching (and reports another error code): the page switches, then connects", page.evaluate("window.__chain") == "0x14a34" and page.evaluate("window.__asked.filter(m => m === 'wallet_switchEthereumChain').length") == 2)
    page = start("4902", "true", "true"); wait_log(page, "Please add Base Sepolia to your wallet")
    check("user refuses to add the network: plain instruction, vault section stays closed", not page.is_visible("#use-vault") and "chain id 84532, RPC https://sepolia.base.org" in log(page))

html = PAGE.read_text()
check("page carries no word list and no word-backup input", "abandon" not in html and "ability" not in html and "w-phrase" not in html and "24 words" not in html and "24-word" not in html)
with sync_playwright() as p:
    b = p.chromium.launch()
    run_network_cases(b)
    run_user(b, A, 65, "100", "40")
    run_user(b, B, 87, "60.5", "0.5")
    run_trust_cases(b)
    for frag, want in ((VAULT, VAULT), ("not-an-address", "")):
        ctx = b.new_context(viewport={"width": 390, "height": 860}); page = ctx.new_page()
        page.expose_function("__rpc", lambda body: urllib.request.urlopen(urllib.request.Request(RPC, data=body.encode(), headers={"content-type": "application/json"}), timeout=120).read().decode())
        page.add_init_script(MOCK % {"acct": A, "rpc": RPC})
        page.goto(PAGE.as_uri() + "#" + frag)
        page.click("#connect"); wait_log(page, "Connected")
        check(f"vault address after '#' in the link: {'filled in' if want else 'ignored when it is not an address'}", page.input_value("#vault") == want, page.input_value("#vault"))
        ctx.close()
    b.close()
print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
