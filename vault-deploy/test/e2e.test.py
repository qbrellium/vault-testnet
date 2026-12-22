# Deploy page end-to-end on a local anvil (chain id 84532), with a mock wallet.
# python3 test/e2e.test.py   -> prints the vault address of the first run on the last line
import sys, pathlib, json, urllib.request, subprocess
from playwright.sync_api import sync_playwright
PAGE = pathlib.Path(__file__).resolve().parent.parent / "dist" / "qbrellium-vault-deploy.html"
RPC = "http://127.0.0.1:8570"
A = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
MOCK = """
window.__sent = [];
window.ethereum = { isMetaMask: true, on() {},
  request: async ({ method, params }) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['%s'];
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'eth_sendTransaction') window.__sent.push(params[0]);
    const j = JSON.parse(await window.__rpc(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || [] })));
    if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; throw e; }
    return j.result;
  } };
""" % A
res = []
def check(n, c, x=""):
    res.append(bool(c)); print(("PASS  " if c else "FAIL  ") + n + (" " + str(x) if x else ""))
def cast(*a): return subprocess.run(["cast", *a, "--rpc-url", RPC], capture_output=True, text=True).stdout.strip()

def run(b):
    ctx = b.new_context(); page = ctx.new_page(); reqs = []
    page.on("request", lambda r: reqs.append(r.url))
    page.expose_function("__rpc", lambda body: urllib.request.urlopen(urllib.request.Request(RPC, data=body.encode(), headers={"content-type": "application/json"}), timeout=300).read().decode())
    page.add_init_script(MOCK)
    page.goto(PAGE.as_uri())
    check("deploy button disabled before connect", page.is_disabled("#deploy"))
    page.click("#connect"); page.wait_for_function("() => document.getElementById('log').textContent.includes('Connected')", timeout=30000)
    page.click("#deploy")
    page.wait_for_function("() => /All done|Stopped/.test(document.getElementById('log').textContent)", timeout=900000)
    log = page.text_content("#log")
    check("deploy finished without stopping", "All done" in log, "" if "All done" in log else log[:600])
    rec = json.loads(page.input_value("#record")); sent = page.evaluate("window.__sent")
    check("page made no requests of its own", not [u for u in reqs if not u.startswith("file:")])
    ctx.close()
    return rec, sent

with sync_playwright() as p:
    b = p.chromium.launch()
    r1, s1 = run(b)
    st = r1["steps"]
    check("first run: 5 transactions (helper, v65, v87, token, vault)", len(s1) == 5, len(s1))
    check("all transactions go to the deterministic deployment proxy", all(t["to"].lower() == "0x4e59b44847b379578588920ca78fbf26c0b4956c" for t in s1))
    v = st["vault"]["address"]
    check("vault.verifier65/87/token match the record", cast("call", v, "verifier65()(address)").lower() == st["v65"]["address"].lower() and cast("call", v, "verifier87()(address)").lower() == st["v87"]["address"].lower() and cast("call", v, "token()(address)").lower() == st["token"]["address"].lower())
    check("vault deposit cap is 100,000 tokens", cast("call", v, "depositCap()(uint256)").split()[0] == "100000000000000000000000")
    check("VTEST starts with zero supply (no premint)", cast("call", st["token"]["address"], "totalSupply()(uint256)").split()[0] == "0")
    check("VTEST faucet gives 100 per claim", cast("call", st["token"]["address"], "CLAIM_AMOUNT()(uint256)").split()[0] == "100000000000000000000")
    check("VTEST name says it has no value", "no value" in cast("call", st["token"]["address"], "name()(string)"))
    r2, s2 = run(b)
    st2 = r2["steps"]
    check("second run reuses helper and both verifiers (same addresses, no tx)", all(st2[k].get("reused") and st2[k]["address"] == st[k]["address"] for k in ["helper", "v65", "v87"]))
    check("second run: only token and vault are new (2 tx)", len(s2) == 2 and st2["vault"]["address"] != v, len(s2))
    b.close()
print(f"\n{sum(res)}/{len(res)} passed")
print("VAULT", v, "TOKEN", st["token"]["address"])
sys.exit(0 if all(res) else 1)
