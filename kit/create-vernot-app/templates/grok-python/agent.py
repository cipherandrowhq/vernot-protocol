"""VERNOT + Grok: every model call and tool call is signed, then checked offline.

python agent.py runs this file. Set XAI_API_KEY to talk to xAI; without it a built-in stand-in answers.
"""
import base64
import copy
import json
import os
import sys
from pathlib import Path
from urllib.parse import urlparse

import openai
from openai import OpenAI

from vernot import (Stamper, Trail, Vernot, load_or_create_identity, load_trail, public_record, register_agent_key,
                    verify_trail)
from vernot.xai import XAI_BASE_URL, run_grok_tool_calls, with_vernot_grok

# The stand-in needs the HTTP library the openai package itself uses: httpx2 from openai 3, httpx before that.
if int(openai.__version__.split(".")[0]) >= 3:
    import httpx2 as httpx
else:
    import httpx

API_URL = os.environ.get("VERNOT_API_URL", "https://api.vernot.dev")
MODEL = os.environ.get("XAI_MODEL", "grok-4.7")  # current names: https://docs.x.ai


def saved_key() -> str:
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
short = lambda s: f"{s[:12]}...{s[-6:]}" if len(s) > 20 else s  # noqa: E731

# 1. The agent's key, kept in .vernot/identity.json.
me = load_or_create_identity(Path.cwd() / ".vernot" / "identity.json")
print(f"\n1. Agent key {me.alg}, key_id {short(me.key_id)}")

# 2. Optional: with a VERNOT API key, register the key and stamp each record (hosted receipts).
stamper = None
if API_KEY:
    reg = register_agent_key(API_URL, API_KEY, me, f"grok-quickstart-{me.key_id[:12]}")
    if reg["status"] == "failed":
        print(f"   Could not register the key: {reg['error']}")
    else:
        stamper = Stamper(API_URL, API_KEY, signer_public_key=me.public_key)


def stand_in(request: httpx.Request) -> httpx.Response:
    """Used when no XAI_API_KEY is set: the first reply asks for the tool, the second answers."""
    body = json.loads(request.content)
    done = any(m["role"] == "tool" for m in body["messages"])
    message = ({"role": "assistant", "content": "CHI-DAL for 1000 miles is $2150.00."} if done else
               {"role": "assistant", "content": None, "tool_calls": [{"id": "call_demo1", "type": "function", "function": {
                   "name": "quote", "arguments": '{"lane":"CHI-DAL","miles":1000}'}}]})
    return httpx.Response(200, json={"id": "demo", "object": "chat.completion", "created": 1, "model": body["model"],
                                     "choices": [{"index": 0, "message": message, "finish_reason": "stop" if done else "tool_calls"}],
                                     "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}})


# 3. Your Grok client, wrapped. This is the whole change: the client and the trail.
path = "trail.jsonl"
open(path, "w").close()
trail = Trail(Vernot(me, []), path=path, stamper=stamper, stamp="required" if stamper else "best_effort")
live = bool(os.environ.get("XAI_API_KEY"))
client = OpenAI(base_url=XAI_BASE_URL, api_key=os.environ.get("XAI_API_KEY", "demo"),
                **({} if live else {"http_client": httpx.Client(transport=httpx.MockTransport(stand_in))}))
grok = with_vernot_grok(client, trail)

tools = [{"type": "function", "function": {"name": "quote", "description": "Price a freight lane", "parameters": {
    "type": "object", "properties": {"lane": {"type": "string"}, "miles": {"type": "number"}}, "required": ["lane", "miles"]}}}]


def quote(args: dict) -> str:
    return f"{args['lane']}: ${2.15 * args['miles']:.2f}"


messages: list = [{"role": "user", "content": "Quote lane CHI-DAL, 1000 miles."}]
print(f"2. Asking Grok ({MODEL + ' on xAI' if live else 'built-in stand-in, no XAI_API_KEY set'})")
for _ in range(4):
    res = grok.chat.completions.create(model=MODEL, messages=messages, tools=tools)
    msg = res.choices[0].message
    messages.append(msg)
    if not msg.tool_calls:
        print(f"   Grok: {msg.content}")
        break
    messages += run_grok_tool_calls(trail, res, {"quote": quote})
trail.seal()
trail.close()
print(f"   Signed {len(trail.records)} records (model calls, tool call, results, close) into {path}")

# 4. Check the file offline, the way an auditor would. Only the public key is needed.
records = load_trail(path)
report = verify_trail(records, [public_record(me)], require_sealed=True)
status = "OK" if report.ok else "FAILED " + "; ".join(report.problems)
print(f"3. Checked offline: {status}, {report.records} records, sealed, signed by {short(report.signer)}")

# 5. Change one value in a copy. The check refuses it.
forged = copy.deepcopy(records)
env = forged[0]["envelope"]
wire = bytearray(base64.urlsafe_b64decode(env["wire"] + "=" * (-len(env["wire"]) % 4)))
at = wire.find(b"1000")
if at >= 0:
    wire[at] = ord("9")
env["wire"] = base64.urlsafe_b64encode(bytes(wire)).decode().rstrip("=")
bad = verify_trail(forged, [public_record(me)], require_sealed=True)
print("4. Changed 1000 miles to 9000 in a copy: " + ("NOT caught" if bad.ok else f"rejected, as it should be ({bad.problems[0]})"))

stamped = sum(1 for r in records if (r.get("stamp") or {}).get("status") == "stamped")
print(f"5. Stamped {stamped} of {len(records)} records with VERNOT Cloud." if stamped else
      "5. Offline: nothing was sent to VERNOT Cloud. For hosted receipts, delete the file .vernot/offline and run this again." if OFFLINE else
      "5. No hosted receipts: set VERNOT_API_KEY (free account, no card: https://dash.vernot.dev/account/).")
print("\nNext: https://vernot.dev/blog/grok-xai-agents-signed-tool-calls.html\n")
sys.exit(0 if report.ok and not bad.ok else 1)
