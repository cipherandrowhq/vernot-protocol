"""VERNOT quickstart: sign what your agent does, then check it anywhere.

python agent.py runs this file. Edit the tool call below and run it again.
"""
import base64
import copy
import json
import os
import sys
from pathlib import Path

from vernot import (Stamper, Trail, Vernot, load_or_create_identity, load_trail, public_record,
                    register_agent_key, verify_trail)

API_URL = os.environ.get("VERNOT_API_URL", "https://api.vernot.dev")
DASH_URL = os.environ.get("VERNOT_DASH_URL", "https://dash.vernot.dev/account/")
API_KEY = os.environ.get("VERNOT_API_KEY", "")


def short(s: str) -> str:
    return f"{s[:12]}...{s[-6:]}" if len(s) > 20 else s


# 1. The agent's key. Made on the first run, kept in .vernot/identity.json after that.
me = load_or_create_identity(Path.cwd() / ".vernot" / "identity.json")
print(f"\n1. Agent key {me.alg}, key_id {short(me.key_id)}")

# 2. Optional: with an API key, register the key once and stamp each record (hosted receipts).
stamper = None
if API_KEY:
    reg = register_agent_key(API_URL, API_KEY, me, "quickstart-agent")
    if reg["status"] == "failed":
        print(f"   Could not register the key: {reg['error']}" + (f"\n   {reg['next']}" if reg.get("next") else ""))
    else:
        stamper = Stamper(API_URL, API_KEY, signer_public_key=me.public_key)

# 3. Sign what the agent does: a tool call, its result, then a closing record.
path = "trail.jsonl"
open(path, "w").close()
trail = Trail(Vernot(me, []), path=path, stamper=stamper, stamp="required" if stamper else "best_effort")
trail.call("c1", "pay_invoice", {"invoice": "INV-1042", "amount": 1200, "currency": "USD"})
trail.result("c1", {"paid": True, "reference": "PAY-88213"})
trail.seal()
trail.close()
print(f"2. Signed {len(trail.records)} records (tool call, result, close) into {path}")

# 4. Check the file offline, the way an auditor or partner would. Only the public key is needed.
records = load_trail(path)
report = verify_trail(records, [public_record(me)], require_sealed=True)
status = "OK" if report.ok else "FAILED " + "; ".join(report.problems)
print(f"3. Checked offline: {status}, {report.records} records, sealed, signed by {short(report.signer)}")

# 5. Change one value in a copy. The check refuses it.
forged = copy.deepcopy(records)
env = forged[0]["envelope"]
wire = bytearray(base64.urlsafe_b64decode(env["wire"] + "=" * (-len(env["wire"]) % 4)))
at = wire.find(b"1200")
if at >= 0:
    wire[at] = ord("9")
env["wire"] = base64.urlsafe_b64encode(bytes(wire)).decode().rstrip("=")
bad = verify_trail(forged, [public_record(me)], require_sealed=True)
print("4. Changed the amount 1200 to 9200 in a copy: " + ("NOT caught" if bad.ok else f"rejected, as it should be ({bad.problems[0]})"))

# 6. Hosted receipt, when an API key was set.
stamp = records[0].get("stamp")
if stamp and stamp.get("status") == "stamped":
    a = (stamp["receipt"] or {}).get("attestation", {})
    results = a.get("results") or {}
    failed = [k for k, v in results.items() if v != "pass"]
    verdict = f"failed {', '.join(failed)}" if failed else f"all {len(results)} checks passed"
    print(f"5. Stamped. Receipt #{a.get('log_index')}: {verdict} (saved in {path}).")
    print(f"   Open it: {DASH_URL}#receipt={a.get('log_index')}")
elif stamp:
    print(f"5. Stamp {stamp.get('status')}: {stamp.get('reason') or ''}")
else:
    print("5. No hosted receipt yet: set VERNOT_API_KEY to stamp each record.\n"
          "   Free sandbox key: https://cipherandrow.com/early-access.html?want=sandbox")
print("\nNext: https://vernot.dev/quickstart.html\n")
sys.exit(0 if report.ok and not bad.ok else 1)
