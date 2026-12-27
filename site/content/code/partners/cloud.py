import os

from vernot import Stamper, register_agent_key

url, key = "https://api.vernot.dev", os.environ["VERNOT_API_KEY"]
# Agent names are shared by every account, so make yours unique.
reg = register_agent_key(url, key, me, f"my-agent-{me.key_id[:8]}")
if reg["status"] == "failed":
    raise SystemExit(reg.get("next") or reg["error"])

trail = Trail(
    Vernot(me, peers),
    path=f"trail-{int(time.time())}.jsonl",
    stamper=Stamper(url, key),
)
# ... run the agent as above, then before the program ends:
# waits for the last receipts
trail.flush()
