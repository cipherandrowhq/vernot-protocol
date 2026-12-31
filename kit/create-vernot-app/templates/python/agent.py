"""VERNOT quickstart: sign what your agent does, then check it anywhere.

python agent.py runs this file. Edit the tool call below and run it again.
"""
import base64
import copy
import json
import os
import sys
from pathlib import Path
from urllib.parse import urlparse

from vernot import (Stamper, Trail, Vernot, load_or_create_identity, load_trail, public_record,
                    register_agent_key, verify_trail)

API_URL = os.environ.get("VERNOT_API_URL", "https://api.vernot.dev")
# Every call below carries the API key, so it only goes over https (plain http only on this machine).
_u = urlparse(API_URL)
if not (_u.scheme == "https" or (_u.scheme == "http" and _u.hostname in ("localhost", "127.0.0.1", "::1"))):
    sys.exit("VERNOT_API_URL must be https (http only for localhost). Unset it to use https://api.vernot.dev.")
DASH_URL = os.environ.get("VERNOT_DASH_URL", "https://dash.vernot.dev/account/")


def saved_key() -> str:
    """The key from the browser sign in (npx create-vernot-app): the key that --cloud saved for this
    user outside the project, then .vernot/api-key in this folder. Your own key comes first, so a key
    file in a repo you cloned cannot send your records to another account."""
    # A saved key goes only to VERNOT Cloud or this computer. For any other address, set VERNOT_API_KEY.
    u = urlparse(API_URL)
    if (u.scheme, u.netloc) != ("https", "api.vernot.dev") and u.hostname not in ("localhost", "127.0.0.1", "::1"):
        return ""
    env = os.environ
    if env.get("VERNOT_CONFIG_DIR"):
        user_dir = Path(env["VERNOT_CONFIG_DIR"])
    elif sys.platform == "win32" and env.get("APPDATA"):
        user_dir = Path(env["APPDATA"]) / "vernot"
    else:
        user_dir = Path(env.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "vernot"
    for f in (user_dir / "api-key", Path.cwd() / ".vernot" / "api-key"):
        if f.is_file() and f.read_text().strip():
            return f.read_text().strip()
    return ""


# Made with --offline: nothing goes to VERNOT Cloud from this folder, whatever key is around.
OFFLINE = (Path.cwd() / ".vernot" / "offline").exists()
API_KEY = "" if OFFLINE else os.environ.get("VERNOT_API_KEY") or saved_key()


def short(s: str) -> str:
    return f"{s[:12]}...{s[-6:]}" if len(s) > 20 else s


# 1. The agent's key. Made on the first run, kept in .vernot/identity.json after that.
me = load_or_create_identity(Path.cwd() / ".vernot" / "identity.json")
print(f"\n1. Agent key {me.alg}, key_id {short(me.key_id)}")

# 2. Optional: with an API key, register the key once and stamp each record (hosted receipts).
stamper = None
if API_KEY:
    # Agent names are global across every VERNOT account, so each project gets its own: a fixed name
    # would belong to whoever ran the starter first and fail for everyone else.
    reg = register_agent_key(API_URL, API_KEY, me, f"quickstart-{me.key_id[:12]}")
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

# 6. Hosted receipts, when an API key was set: one per record (tool call, result, close).
stamps = [r.get("stamp") for r in records if r.get("stamp")]
stamped = [(s.get("receipt") or {}).get("attestation", {}) for s in stamps if s.get("status") == "stamped"]
if stamped:
    failed = [f"#{a.get('log_index')} {k}" for a in stamped for k, v in (a.get("results") or {}).items() if v != "pass"]
    verdict = f"failed {', '.join(failed)}" if failed else "every check passed"
    ids = ", ".join(f"#{a.get('log_index')}" for a in stamped)
    print(f"5. Stamped {len(stamped)} of {len(records)} records. Receipts {ids}: {verdict} (saved in {path}).")
    print(f"   Open the first: {DASH_URL}#{'test-' if API_KEY.startswith('vn_test_') else ''}receipt={stamped[0].get('log_index')}")
    for s in stamps:
        if s.get("status") != "stamped":
            print(f"   Not stamped: {s.get('status')} {s.get('reason') or ''}")
elif stamps:
    print(f"5. Stamp {stamps[0].get('status')}: {stamps[0].get('reason') or ''}")
elif API_KEY:
    print("5. No hosted receipt: the API key is set, but the agent key was not registered (see step 1).")
elif OFFLINE:
    print("5. Offline: nothing was sent to VERNOT Cloud. For hosted receipts, delete the file .vernot/offline and run this again.")
else:
    print("5. No hosted receipt yet: set VERNOT_API_KEY to stamp each record, or sign in once with npx create-vernot-app --cloud.\n"
          "   Free account, no card: https://dash.vernot.dev/account/")
print("\nNext: https://vernot.dev/quickstart.html\n")
sys.exit(0 if report.ok and not bad.ok else 1)
