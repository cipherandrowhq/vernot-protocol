import asyncio
import json
import time

from autogen_agentchat.agents import AssistantAgent
from autogen_ext.models.openai import OpenAIChatCompletionClient
from vernot import Trail, Vernot, load_or_create_identity, public_record
from vernot.autogen import vernot_stream

# the agent's signing key, made on the first run
me = load_or_create_identity()
peers = [public_record(me)]
# the public half, for whoever checks the record
with open("agent-key.json", "w") as f:
    json.dump(peers[0].to_json(), f)
trail = Trail(Vernot(me, peers), path=f"trail-{int(time.time())}.jsonl")


async def order_part(part: str, count: int) -> str:
    """Order a spare part."""
    return f"ordered {count} of {part}"


async def main():
    model = OpenAIChatCompletionClient(model="gpt-4.1-mini")
    agent = AssistantAgent(
        "workshop",
        model_client=model,
        tools=[order_part],
        reflect_on_tool_use=True,
    )
    async for message in vernot_stream(
        agent.run_stream(task="Order 4 of part BRK-22."), trail
    ):
        last = message
    # signs a closing record, so a missing ending shows
    trail.seal()
    print(last.messages[-1].content)


asyncio.run(main())
