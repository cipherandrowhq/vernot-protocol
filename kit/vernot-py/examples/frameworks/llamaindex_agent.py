# SPDX-License-Identifier: Apache-2.0
"""A LlamaIndex agent whose every tool call and result is signed by the agent's own key.

    pip install "vernot[llamaindex]"
    python llamaindex_agent.py

Free and offline: it signs and checks a trail with the open SDK, no account, no API key. The model is
scripted so the file runs as is; swap in your own (see "YOUR MODEL" below).

The one extra line for Vernot Cloud: set VERNOT_API_KEY and each record is also stamped, so you get
receipts in the dashboard. Only a digest of each record and its signature leave your process.
"""
import asyncio
import os
import sys
from typing import Any

from llama_index.core.agent.workflow import ReActAgent
from llama_index.core.llms import CompletionResponse, CustomLLM, LLMMetadata
from llama_index.core.llms.callbacks import llm_completion_callback

from vernot import Stamper, Trail, Vernot, create_identity, public_record, register_agent_key
from vernot.llamaindex import vernot_tools
from vernot.trail import verify_trail

agent_key = create_identity()                      # in real use: load_or_create_identity()
peers = [public_record(agent_key)]


def cloud_stamper():
    """Vernot Cloud stamping when VERNOT_API_KEY is set; otherwise None (signed, not stamped)."""
    key, url = os.environ.get("VERNOT_API_KEY"), os.environ.get("VERNOT_API_URL", "https://api.vernot.dev")
    if not key:
        print("VERNOT_API_KEY not set: records are signed but not stamped")
        return None
    # Agent names are unique across every account, so this one carries part of its key id.
    reg = register_agent_key(url, key, agent_key, f"llamaindex-refund-agent-{agent_key.key_id[:8]}")
    if reg.get("status") == "failed":
        sys.exit(f"could not register the agent key with Vernot Cloud: {reg.get('error')}")
    return Stamper(url, key, signer_public_key=agent_key.public_key, mode="background")


def issue_refund(order_id: str, amount_cents: int) -> str:
    """Refund part of an order."""
    return f"refunded {amount_cents} cents on {order_id}"


class ScriptedModel(CustomLLM):                    # YOUR MODEL: replace with OpenAI(...), Anthropic(...), etc.
    turns: list = []

    @property
    def metadata(self) -> LLMMetadata:
        return LLMMetadata(model_name="scripted")

    @llm_completion_callback()
    def complete(self, prompt: str, formatted: bool = False, **kw: Any) -> CompletionResponse:
        return CompletionResponse(text=self.turns.pop(0))

    @llm_completion_callback()
    def stream_complete(self, prompt: str, formatted: bool = False, **kw: Any):
        yield self.complete(prompt)


model = ScriptedModel(turns=[
    'Thought: I need to refund the order.\nAction: issue_refund\n'
    'Action Input: {"order_id": "A-1042", "amount_cents": 1800}',
    "Thought: I can answer without using any more tools.\nAnswer: Refunded $18.00 on order A-1042.",
])


async def main() -> None:
    trail = Trail(Vernot(agent_key, peers), path="trail-llamaindex.jsonl", stamper=cloud_stamper())
    agent = ReActAgent(tools=vernot_tools([issue_refund], trail), llm=model)  # <- the line: wrap the tools
    out = await agent.run("Refund $18 on order A-1042")
    trail.output(str(out))                         # the final answer, signed
    trail.flush()

    print(out)
    report = verify_trail(trail.records, peers)
    print(f"trail: ok={report.ok} records={report.records} (written to trail-llamaindex.jsonl)")


asyncio.run(main())
