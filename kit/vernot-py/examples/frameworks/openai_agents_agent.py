# SPDX-License-Identifier: Apache-2.0
"""An OpenAI Agents SDK agent whose tool calls, handoffs and answer are signed by the agent's own key.

    pip install "vernot[openai-agents]"
    python openai_agents_agent.py

Free and offline: it signs and checks a trail with the open SDK, no account, no API key. The model is
scripted so the file runs as is; to use a real one, delete `model=` from the agents and set OPENAI_API_KEY.

The one extra line for Vernot Cloud: set VERNOT_API_KEY and each record is also stamped, so you get
receipts in the dashboard. Only a digest of each record and its signature leave your process.
"""
import asyncio
import json
import os
import sys

from agents import Agent, Runner, function_tool, set_tracing_disabled
from agents.items import ModelResponse
from agents.models.interface import Model
from agents.usage import Usage
from openai.types.responses import ResponseFunctionToolCall, ResponseOutputMessage, ResponseOutputText

from vernot import Stamper, Vernot, create_identity, public_record, register_agent_key
from vernot.openai_agents import VernotRunHooks
from vernot.trail import verify_trail

set_tracing_disabled(True)                         # remove this line to keep the SDK's own traces
agent_key = create_identity()                      # in real use: load_or_create_identity()
peers = [public_record(agent_key)]


def cloud_stamper():
    """Vernot Cloud stamping when VERNOT_API_KEY is set; otherwise None (signed, not stamped)."""
    key, url = os.environ.get("VERNOT_API_KEY"), os.environ.get("VERNOT_API_URL", "https://api.vernot.dev")
    if not key:
        print("VERNOT_API_KEY not set: records are signed but not stamped")
        return None
    # Agent names are unique across every account, so this one carries part of its key id.
    reg = register_agent_key(url, key, agent_key, f"openai-agents-refund-agent-{agent_key.key_id[:8]}")
    if reg.get("status") == "failed":
        sys.exit(f"could not register the agent key with Vernot Cloud: {reg.get('error')}")
    return Stamper(url, key, signer_public_key=agent_key.public_key, mode="background")


@function_tool
def issue_refund(order_id: str, amount_cents: int) -> str:
    """Refund part of an order."""
    return f"refunded {amount_cents} cents on {order_id}"


def call(name, args, cid):
    return ResponseFunctionToolCall(type="function_call", name=name, arguments=json.dumps(args), call_id=cid, id=cid)


def say(t):
    return ResponseOutputMessage(id="m", type="message", role="assistant", status="completed",
                                 content=[ResponseOutputText(type="output_text", text=t, annotations=[])])


class Scripted(Model):                             # stands in for the model so no key is needed
    def __init__(self, turns):
        self.turns = list(turns)

    async def get_response(self, *a, **kw):
        return ModelResponse(output=self.turns.pop(0), usage=Usage(), response_id=None)

    def stream_response(self, *a, **kw):
        raise NotImplementedError


refunds = Agent(name="refunds", tools=[issue_refund], model=Scripted([
    [call("issue_refund", {"order_id": "A-1042", "amount_cents": 1800}, "c1")],
    [say("Refunded $18.00 on order A-1042.")],
]))
triage = Agent(name="triage", handoffs=[refunds], model=Scripted([[call("transfer_to_refunds", {}, "h1")]]))


async def main() -> None:
    hooks = VernotRunHooks(Vernot(agent_key, peers), path="trail-openai-agents.jsonl", stamper=cloud_stamper())  # <- the line
    result = await Runner.run(triage, "Refund $18 on order A-1042", hooks=hooks)
    hooks.trail.flush()
    print(result.final_output)
    report = verify_trail(hooks.trail.records, peers)
    print(f"trail: ok={report.ok} records={report.records} (written to trail-openai-agents.jsonl)")


asyncio.run(main())
