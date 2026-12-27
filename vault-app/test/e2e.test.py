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
MOCK = """
window.__sent = [];
window.ethereum = { isMetaMask: true, on() {},
  request: async ({ method, params }) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['%(acct)s'];
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'eth_sendTransaction') window.__sent.push(params[0]);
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
    page.fill("#retype", "-".join(groups).lower().replace("0", "o")); page.click("#register")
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
    page.click("#withdraw"); wait_log(page, "Withdraw (signature valid 5 minutes): done", 300000)
    left = str(round(float(amount_in) - float(amount_out), 6)).rstrip("0").rstrip(".")
    try: page.wait_for_function("(v) => document.getElementById('st-vault').textContent === v", arg=left, timeout=60000)
    except Exception: pass
    check(f"[{level}] withdraw done, vault balance {left}", page.text_content("#st-vault") == left, page.text_content("#st-vault"))
    tx = page.evaluate("window.__sent")
    sizes = [len(t["data"]) // 2 - 1 for t in tx]
    print("    tx data sizes (bytes):", sizes)
    external = [u for u in reqs if not u.startswith("file:")]
    check(f"[{level}] page made no requests other than the mock wallet's", not external, external)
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
