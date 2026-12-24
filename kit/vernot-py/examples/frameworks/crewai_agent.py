# SPDX-License-Identifier: Apache-2.0
"""A CrewAI crew whose every tool call and result is signed by the agent's own key.

    pip install "vernot[crewai]"
    python crewai_agent.py

Free and offline: it signs and checks a trail with the open SDK, no account, no API key. The model is
scripted so the file runs as is; swap in your own (see "YOUR MODEL" below).

The one extra line for Vernot Cloud: set VERNOT_API_KEY and each record is also stamped, so you get
receipts in the dashboard. Only a digest of each record and its signature leave your process.
"""
import os
import sys

os.environ.setdefault("CREWAI_DISABLE_TELEMETRY", "true")
os.environ.setdefault("OTEL_SDK_DISABLED", "true")

from crewai import Agent, BaseLLM, Crew, Task
from crewai.tools import tool

from vernot import Stamper, Vernot, create_identity, public_record, register_agent_key
from vernot.crewai import VernotCrewHooks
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
    reg = register_agent_key(url, key, agent_key, f"crewai-refund-agent-{agent_key.key_id[:8]}")
    if reg.get("status") == "failed":
        sys.exit(f"could not register the agent key with Vernot Cloud: {reg.get('error')}")
    return Stamper(url, key, signer_public_key=agent_key.public_key, mode="background")


@tool("issue_refund")
def issue_refund(order_id: str, amount_cents: int) -> str:
    """Refund part of an order."""
    return f"refunded {amount_cents} cents on {order_id}"


class ScriptedModel(BaseLLM):                      # YOUR MODEL: replace with LLM(model="gpt-4o") or similar
    turns: list = []

    def call(self, messages, *args, **kwargs):
        return self.turns.pop(0)

    def supports_function_calling(self) -> bool:
        return False                               # CrewAI then reads the "Action:" text below

    def get_context_window_size(self) -> int:
        return 8192


model = ScriptedModel(model="scripted", turns=[
    'Thought: I need to refund the order.\nAction: issue_refund\n'
    'Action Input: {"order_id": "A-1042", "amount_cents": 1800}',
    "Thought: I now know the final answer\nFinal Answer: Refunded $18.00 on order A-1042.",
])

support = Agent(role="Support agent", goal="Refund orders correctly", backstory="You handle refunds.",
                tools=[issue_refund], llm=model, allow_delegation=False)
task = Task(description="Refund $18 on order A-1042", expected_output="A one-line confirmation", agent=support)
crew = Crew(agents=[support], tasks=[task], verbose=False)

with VernotCrewHooks(Vernot(agent_key, peers), path="trail-crewai.jsonl", stamper=cloud_stamper()) as hooks:  # <- the line
    out = crew.kickoff()
    hooks.output(out.raw)                          # the crew's final answer, signed

print(out.raw)
report = verify_trail(hooks.trail.records, peers)
print(f"trail: ok={report.ok} records={report.records} (written to trail-crewai.jsonl)")
