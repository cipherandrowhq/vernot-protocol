# SPDX-License-Identifier: Apache-2.0
"""A LangGraph agent whose every tool call and result is signed by the agent's own key.

    pip install "vernot[langchain]" langgraph
    python langchain_agent.py

Free and offline: it signs and checks a trail with the open SDK, no account, no API key. The model is
scripted so the file runs as is; swap in your own (see "YOUR MODEL" below).

The one extra line for Vernot Cloud: set VERNOT_API_KEY and each record is also stamped, so you get
receipts in the dashboard. Only a digest of each record and its signature leave your process.
"""
import os
import sys

from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from langgraph.graph import START, MessagesState, StateGraph
from langgraph.prebuilt import ToolNode, tools_condition

from vernot import Stamper, Vernot, create_identity, public_record, register_agent_key
from vernot.langchain import VernotCallbackHandler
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
    reg = register_agent_key(url, key, agent_key, f"langchain-refund-agent-{agent_key.key_id[:8]}")
    if reg.get("status") == "failed":
        sys.exit(f"could not register the agent key with Vernot Cloud: {reg.get('error')}")
    return Stamper(url, key, signer_public_key=agent_key.public_key, mode="background")


@tool
def issue_refund(order_id: str, amount_cents: int) -> str:
    """Refund part of an order."""
    return f"refunded {amount_cents} cents on {order_id}"


class ScriptedModel(GenericFakeChatModel):         # YOUR MODEL: replace with ChatOpenAI(...), ChatAnthropic(...), etc.
    def bind_tools(self, tools, **kw):
        return self


model = ScriptedModel(messages=iter([
    AIMessage(content="", tool_calls=[{"name": "issue_refund", "args": {"order_id": "A-1042", "amount_cents": 1800}, "id": "call_1"}]),
    AIMessage(content="Refunded $18.00 on order A-1042."),
]))

handler = VernotCallbackHandler(Vernot(agent_key, peers), path="trail-langchain.jsonl", stamper=cloud_stamper())  # <- the line
graph = StateGraph(MessagesState)
graph.add_node("agent", lambda state: {"messages": [model.invoke(state["messages"])]})
graph.add_node("tools", ToolNode([issue_refund]))
graph.add_edge(START, "agent")
graph.add_conditional_edges("agent", tools_condition)
graph.add_edge("tools", "agent")
agent = graph.compile()
out = agent.invoke({"messages": [("user", "Refund $18 on order A-1042")]}, config={"callbacks": [handler]})
handler.flush()

print(out["messages"][-1].content)
report = verify_trail(handler.trail.records, peers)
print(f"trail: ok={report.ok} records={report.records} (written to trail-langchain.jsonl)")
