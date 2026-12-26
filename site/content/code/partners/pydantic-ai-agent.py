import json
import time

from pydantic_ai import Agent
from vernot import Trail, Vernot, load_or_create_identity, public_record
from vernot.pydantic_ai import VernotCapability

# the agent's signing key, made on the first run
me = load_or_create_identity()
peers = [public_record(me)]
# the public half, for whoever checks the record
with open("agent-key.json", "w") as f:
    json.dump(peers[0].to_json(), f)
trail = Trail(Vernot(me, peers), path=f"trail-{int(time.time())}.jsonl")


def set_price(sku: str, price: float) -> str:
    """Set the price of a product, in dollars."""
    return f"{sku} now costs {price}"


# your own rule, checked before the tool runs
def limit(tool: str, args: dict) -> None:
    if tool == "set_price" and args["price"] < 5:
        raise ValueError("no price under 5 dollars")


signing = VernotCapability(trail=trail, before_call=limit)
agent = Agent("openai:gpt-4.1-mini", tools=[set_price], capabilities=[signing])
result = agent.run_sync("Set the price of SKU MUG-01 to 14 dollars.")
# the final answer, signed too
signing.output(result.output)
# signs a closing record, so a missing ending shows
trail.seal()
print(result.output)
