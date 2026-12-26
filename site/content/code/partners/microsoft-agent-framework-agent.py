import asyncio
import json
import time

from agent_framework import Agent, tool
from agent_framework.openai import OpenAIChatClient
from vernot import Trail, Vernot, load_or_create_identity, public_record
from vernot.agent_framework import VernotFunctionMiddleware

# the agent's signing key, made on the first run
me = load_or_create_identity()
peers = [public_record(me)]
# the public half, for whoever checks the record
with open("agent-key.json", "w") as f:
    json.dump(peers[0].to_json(), f)
trail = Trail(Vernot(me, peers), path=f"trail-{int(time.time())}.jsonl")


@tool(approval_mode="never_require")
def approve_invoice(invoice: str, amount: float) -> dict:
    """Approve an invoice for payment, in dollars."""
    return {"invoice": invoice, "amount": amount, "approved": True}


async def main():
    signing = VernotFunctionMiddleware(trail=trail)
    agent = Agent(
        client=OpenAIChatClient(model="gpt-4.1-mini"),
        tools=[approve_invoice],
        middleware=[signing],
    )
    result = await agent.run("Approve invoice INV-77 for 310 dollars.")
    # the final answer, signed too
    signing.output(result.text)
    # signs a closing record, so a missing ending shows
    trail.seal()
    print(result.text)


asyncio.run(main())
