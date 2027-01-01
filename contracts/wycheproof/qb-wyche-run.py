# Runs the calls from qb-wyche.mjs as eth_call against a deployed verifier and compares with Wycheproof.
# Usage: python3 -I qb-wyche-run.py <calls json> <verifier address> <rpc url> <report json>
import json, subprocess, sys, tempfile, os, time
from concurrent.futures import ThreadPoolExecutor

calls_path, addr, rpc, report = sys.argv[1:5]
calls = json.load(open(calls_path))
tmp = tempfile.mkdtemp(prefix="wy")


def one(i):
    c = calls[i]
    if c["data"] is None:
        return i, "nokey", None
    body = {"jsonrpc": "2.0", "id": i, "method": "eth_call", "params": [{"to": addr, "data": c["data"]}, "latest"]}
    p = os.path.join(tmp, f"{i}.json")
    with open(p, "w") as f:
        json.dump(body, f)
    last = None
    for attempt in range(6):
        r = subprocess.run(["curl", "-sS", "-m", "60", "-H", "content-type: application/json", "--data-binary", "@" + p, rpc], capture_output=True, text=True)
        try:
            j = json.loads(r.stdout)
        except Exception:
            last = ("http", (r.stdout or r.stderr)[:200])
            time.sleep(1.5 * (attempt + 1))
            continue
        if "result" in j:
            v = j["result"]
            os.remove(p)
            if v == "0x" + "0" * 63 + "1":
                return i, "true", None
            if v == "0x" + "0" * 64:
                return i, "false", None
            return i, "other", v[:80]
        err = j.get("error", {})
        msg = str(err.get("message", ""))
        if "revert" in msg.lower() or err.get("code") == 3:
            os.remove(p)
            return i, "revert", msg[:120]
        last = ("rpc", msg[:200])
        time.sleep(1.5 * (attempt + 1))
    return i, "error", last


t0 = time.time()
with ThreadPoolExecutor(max_workers=3) as ex:
    res = list(ex.map(one, range(len(calls))))
rows = []
for i, verdict, detail in res:
    c = calls[i]
    accepted = verdict == "true"
    if verdict in ("error", "other"):
        status = "unknown"
    elif verdict == "nokey":
        status = "offchain"
    else:
        status = "ok" if accepted == c["expected"] else "WRONG"
    rows.append({"tcId": c["tcId"], "flags": c["flags"], "expected": c["expected"], "verdict": verdict, "status": status, "detail": detail, "comment": c["comment"]})
json.dump(rows, open(report, "w"))
from collections import Counter
print("seconds", round(time.time() - t0), "status", dict(Counter(r["status"] for r in rows)), "verdict", dict(Counter(r["verdict"] for r in rows)))
for r in rows:
    if r["status"] in ("WRONG", "unknown"):
        print(r["status"], r["tcId"], r["flags"], "expected", r["expected"], "got", r["verdict"], r["detail"], "|", r["comment"])
fl = Counter()
for r in rows:
    if r["status"] == "ok" and not r["expected"]:
        for f in r["flags"]:
            fl[f] += 1
print("rejected correctly by flag", dict(fl))
print("offchain (key not expandable):", [(r["tcId"], r["flags"], r["expected"]) for r in rows if r["status"] == "offchain"])
