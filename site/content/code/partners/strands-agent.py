import json
import time

from strands import Agent, tool
from vernot import Trail, Vernot, load_or_create_identity, public_record
from vernot.strands import VernotStrandsHooks

# the agent's signing key, made on the first run
me = load_or_create_identity()
peers = [public_record(me)]
# the public half, for whoever checks the record
with open("agent-key.json", "w") as f:
    json.dump(peers[0].to_json(), f)
trail = Trail(Vernot(me, peers), path=f"trail-{int(time.time())}.jsonl")


@tool
def restart_service(name: str) -> str:
    """Restart one service."""
    return f"{name} restarted"


agent = Agent(tools=[restart_service], hooks=[VernotStrandsHooks(trail=trail)])
answer = agent("Restart the billing service.")
# signs a closing record, so a missing ending shows
trail.seal()
