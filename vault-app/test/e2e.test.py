# End-to-end test of the Vault page: headless browser + a mock wallet that forwards to a local anvil.
# Needs: anvil --hardfork osaka --chain-id 84532 --port 8570, contracts from script/DeployVaultLocal.s.sol.
# Run: python3 test/e2e.test.py <vault address>
# The vault's token must be the faucet token (QbFaucetToken); each user claims from the page.
import sys, pathlib, re, subprocess, json, urllib.request
from playwright.sync_api import sync_playwright

PAGE = pathlib.Path(__file__).resolve().parent.parent / "dist" / "qbrellium-vault.html"
VAULT = sys.argv[1]
RPC = "http://127.0.0.1:8570"
A = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
B = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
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
    check(f"[{level}] refuses to start without the permanence checkbox", "confirm that the level" in log(page) and not page.is_visible("#p-words"))
    page.check("#permanent"); page.click("#create")
    words = [w.split(". ", 1)[1] for w in page.eval_on_selector_all("#words .w", "els => els.map(e => e.textContent)")]
    check(f"[{level}] 24 words shown", len(words) == 24)
    page.click("#hide")
    check(f"[{level}] words stay until the paper checkbox is ticked", page.is_visible("#p-words"))
    page.check("#wrote"); page.click("#hide")
    check(f"[{level}] words removed from the page after hiding", page.eval_on_selector_all("#words .w", "e => e.length") == 0 and " ".join(words[:3]) not in page.evaluate("document.body.innerText"))
    sent0 = page.evaluate("window.__sent.length")
    bad = list(words); bad[7] = "zoo" if bad[7] != "zoo" else "zone"
    page.fill("#retype", " ".join(bad)); page.click("#register"); wait_log(page, "Phrase check failed")
    page.fill("#retype", " ".join(words[:23])); page.click("#register"); wait_log(page, "it has 23")
    other = list(words); other[0], other[1] = other[1], other[0]
    check(f"[{level}] a wrong backup sends nothing", page.evaluate("window.__sent.length") == sent0)
    page.fill("#retype", "  ".join(words).upper()); page.click("#register")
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
    page.fill("#d-amount", amount_in); page.click("#deposit"); wait_log(page, "confirm that you still have your 24 words")
    check(f"[{level}] deposit refused until the 24-words box is ticked", page.evaluate("window.__sent.length") == sent0 + 1)
    page.check("#d-have"); page.click("#deposit"); wait_log(page, "Deposit: done")
    try: page.wait_for_function("(v) => document.getElementById('st-vault').textContent === v", arg=amount_in, timeout=60000)
    except Exception: pass
    check(f"[{level}] deposit shows in the vault", page.text_content("#st-vault") == amount_in, page.text_content("#st-vault"))
    sends = page.evaluate("window.__sent.length")
    # forget the key, then load it back from the words; first try a different phrase
    page.click("#forget")
    other_phrase = page.evaluate("window.QbApp.C.newPhrase()")
    page.fill("#w-phrase", other_phrase); page.click("#load"); wait_log(page, "not the key registered")
    check(f"[{level}] a different phrase is refused before signing", not page.is_visible("#w-ready"))
    page.fill("#w-phrase", " ".join(words)); page.click("#load"); wait_log(page, "Key loaded")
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

with sync_playwright() as p:
    b = p.chromium.launch()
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
