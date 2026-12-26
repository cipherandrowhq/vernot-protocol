import json
import time

from agents import Agent, Runner, function_tool
from vernot import Trail, Vernot, load_or_create_identity, public_record
from vernot.openai_agents import VernotRunHooks

# the agent's signing key, made on the first run
me = load_or_create_identity()
peers = [public_record(me)]
# the public half, for whoever checks the record
with open("agent-key.json", "w") as f:
    json.dump(peers[0].to_json(), f)
trail = Trail(Vernot(me, peers), path=f"trail-{int(time.time())}.jsonl")


@function_tool
def issue_refund(order: str, amount: float) -> str:
    """Refund part of an order, in dollars."""
    return f"refunded {amount} on {order}"


agent = Agent(
    name="refunds",
    instructions="You refund orders.",
    model="gpt-4.1-mini",
    tools=[issue_refund],
)
result = Runner.run_sync(
    agent,
    "Refund 18 dollars on order A-1042.",
    hooks=VernotRunHooks(trail=trail),
)
# signs a closing record, so a missing ending shows
trail.seal()
print(result.final_output)
