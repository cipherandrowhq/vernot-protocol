# SPDX-License-Identifier: Apache-2.0
"""VernotCallbackHandler on real LangGraph graphs: tool call ids, LangChain run ids and OTel ids in the signed
metadata, receipts on vernot.receipt spans, and what stamp="required" really stops. Scripted model, no network."""
import asyncio
import json

import pytest

pytest.importorskip("langgraph")
otel_sdk = pytest.importorskip("opentelemetry.sdk.trace")

from langchain_core.callbacks import BaseCallbackHandler  # noqa: E402
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel  # noqa: E402
from langchain_core.messages import AIMessage  # noqa: E402
from langchain_core.tools import tool  # noqa: E402
from langgraph.graph import END, START, MessagesState, StateGraph  # noqa: E402
from langgraph.prebuilt import ToolNode, create_react_agent, tools_condition  # noqa: E402
from opentelemetry import trace  # noqa: E402
from opentelemetry.sdk.trace import TracerProvider  # noqa: E402
from opentelemetry.sdk.trace.export import SimpleSpanProcessor  # noqa: E402
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter  # noqa: E402

from vernot import Stamper, Vernot, create_identity, public_record  # noqa: E402
from vernot.langchain import VernotCallbackHandler  # noqa: E402
from vernot.trail import _decode, verify_trail  # noqa: E402

EXPORTER = InMemorySpanExporter()
if not isinstance(trace.get_tracer_provider(), TracerProvider):
    _p = TracerProvider()
    _p.add_span_processor(SimpleSpanProcessor(EXPORTER))
    trace.set_tracer_provider(_p)
else:
    trace.get_tracer_provider().add_span_processor(SimpleSpanProcessor(EXPORTER))

ME = create_identity()
PEERS = [public_record(ME)]


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    EXPORTER.clear()
    monkeypatch.delenv("TRACEPARENT", raising=False)


class FakeCloud:
    """Answers like POST /v1/stamp with a receipt that carries an attestation."""

    def __init__(self, status=200):
        self.status, self.bodies = status, []

    def __call__(self, url, headers, body, timeout):
        if url.endswith("/api/vernot/agent/stopped"):  # the question before a call, not a stamp
            return 404, b"{}"
        self.bodies.append(body)
        if self.status != 200:
            return self.status, json.dumps({"stamped": False, "reject_reason": "key_unknown"}).encode()
        receipt = {"attestation": {"log_id": "c" * 64, "log_index": len(self.bodies) - 1, "message_sha256": "d" * 64}}
        return 200, json.dumps({"stamped": True, "receipt": receipt}).encode()


class ToolModel(GenericFakeChatModel):
    def bind_tools(self, tools, **kw):
        return self


def script():
    return iter([
        AIMessage(content="", tool_calls=[{"name": "quote", "args": {"lane": "CHI-DAL", "miles": 1000}, "id": "call_q1"},
                                          {"name": "fails", "args": {"x": 1}, "id": "call_f2"}]),
        AIMessage(content="CHI-DAL is $2150.00"),
    ])


def tools(ran):
    @tool
    def quote(lane: str, miles: float) -> str:
        """Price a freight lane."""
        ran.append(lane)
        return f"{lane}: ${2.15 * miles:.2f}"

    @tool
    def fails(x: int) -> str:
        """Always fails."""
        raise ValueError("no rate")

    return [quote, fails]


class RootSpy(BaseCallbackHandler):
    root = None

    def on_chain_start(self, serialized, inputs, *, run_id, parent_run_id=None, **kw):
        if parent_run_id is None:
            self.root = str(run_id)


def msgs(h):
    out = []
    for r in h.trail.records:
        m = _decode(r, Vernot(ME, PEERS))
        assert m is not None, "signature does not verify"
        out.append((r["kind"], m))
    return out


def check_pairs(h):
    ms = msgs(h)
    calls = [m for k, m in ms if k == "tool_call"]
    results = [m for k, m in ms if k == "tool_result"]
    assert sorted(m["metadata"]["vernot.tool_call_id"] for m in calls) == ["call_f2", "call_q1"]
    for c in calls:
        r = next(x for x in results if x["metadata"].get("in_reply_to") == c["id"])
        assert r["metadata"]["vernot.tool_call_id"] == c["metadata"]["vernot.tool_call_id"]
        assert r["metadata"]["vernot.langchain.run_id"] == c["metadata"]["vernot.langchain.run_id"]
    return calls, results


def test_react_agent_signs_run_ids_and_tool_call_ids():
    ran, spy = [], RootSpy()
    h = VernotCallbackHandler(Vernot(ME, PEERS))
    agent = create_react_agent(ToolModel(messages=script()), ToolNode(tools(ran), handle_tool_errors=True))
    out = agent.invoke({"messages": [("user", "quote CHI-DAL")]},
                       config={"callbacks": [h, spy], "configurable": {"thread_id": "thread-7"}})
    h.flush()
    assert out["messages"][-1].content == "CHI-DAL is $2150.00" and ran == ["CHI-DAL"]
    assert verify_trail(h.trail.records, PEERS).ok
    calls, results = check_pairs(h)
    for m in calls + results:
        md = m["metadata"]
        assert md["vernot.langchain.trace_id"] == spy.root
        assert len(md["vernot.langchain.run_id"]) == 36 and len(md["vernot.langchain.parent_run_id"]) == 36
        assert md["vernot.langgraph.thread_id"] == "thread-7"
        assert md["vernot.langgraph.node"] == "tools"
        assert "vernot.trace_id" not in md


def test_state_graph_in_otel_span_signs_span_ids_and_emits_receipt_spans():
    ran, cloud = [], FakeCloud()
    model = ToolModel(messages=script())
    g = StateGraph(MessagesState)
    g.add_node("agent", lambda s: {"messages": [model.invoke(s["messages"])]})
    g.add_node("tools", ToolNode(tools(ran), handle_tool_errors=True))
    g.add_edge(START, "agent")
    g.add_conditional_edges("agent", tools_condition, ["tools", END])
    g.add_edge("tools", "agent")
    graph = g.compile()
    h = VernotCallbackHandler(Vernot(ME, PEERS), stamper=Stamper("https://stamp.test", "k", post=cloud))
    with trace.get_tracer("app").start_as_current_span("quote_question") as root:
        graph.invoke({"messages": [("user", "quote CHI-DAL")]}, config={"callbacks": [h]})
        sc = root.get_span_context()
    h.flush()
    assert ran == ["CHI-DAL"] and verify_trail(h.trail.records, PEERS).ok
    calls, results = check_pairs(h)
    tid, sid = format(sc.trace_id, "032x"), format(sc.span_id, "016x")
    for m in calls + results:
        assert m["metadata"]["vernot.trace_id"] == tid and m["metadata"]["vernot.span_id"] == sid
    # Blind stamps: Cloud saw neither the trace id nor a run id.
    assert len(cloud.bodies) == 5
    run_id = calls[0]["metadata"]["vernot.langchain.run_id"].encode()
    for b in cloud.bodies:
        assert tid.encode() not in b and run_id not in b
    rs = [s for s in EXPORTER.get_finished_spans() if s.name == "vernot.receipt"]
    assert len(rs) == 5
    for s in rs:
        assert s.context.trace_id == sc.trace_id and s.parent.span_id == sc.span_id
        assert s.attributes["vernot.receipt_id"].startswith("c" * 64 + "/")
        assert s.attributes["vernot.trail_id"] == h.trail.trail_id
    assert sorted(s.attributes["vernot.tool_call_id"] for s in rs if s.attributes["vernot.record"] == "call") == \
        ["call_f2", "call_q1"]


def test_async_graph_signs_run_ids():
    ran = []
    h = VernotCallbackHandler(Vernot(ME, PEERS))
    agent = create_react_agent(ToolModel(messages=script()), ToolNode(tools(ran), handle_tool_errors=True))
    asyncio.run(agent.ainvoke({"messages": [("user", "quote")]}, config={"callbacks": [h]}))
    assert ran == ["CHI-DAL"] and verify_trail(h.trail.records, PEERS).ok
    check_pairs(h)


def test_refuses_a_full_message_stamper():
    st = Stamper("https://stamp.test", "k", post=FakeCloud(), blind=False)
    with pytest.raises(ValueError, match="trace_ids_need_blind"):
        VernotCallbackHandler(Vernot(ME, PEERS), stamper=st)
    VernotCallbackHandler(Vernot(ME, PEERS), stamper=st, allow_trace_ids_to_cloud=True)


@pytest.mark.parametrize("handle", [True, False])
def test_required_stamping_stops_the_tool_and_the_run(handle):
    ran = []
    h = VernotCallbackHandler(Vernot(ME, PEERS), stamper=Stamper("https://stamp.test", "k", post=FakeCloud(403)),
                              stamp="required")
    agent = create_react_agent(ToolModel(messages=script()), ToolNode(tools(ran), handle_tool_errors=handle))
    with pytest.raises(Exception, match="stamp_failed"):
        agent.invoke({"messages": [("user", "quote")]}, config={"callbacks": [h]})
    assert ran == []
    assert not [r for r in h.trail.records if r["kind"] == "tool_result"]


def test_required_stamping_stops_the_tool_in_an_async_graph():
    ran = []
    h = VernotCallbackHandler(Vernot(ME, PEERS), stamper=Stamper("https://stamp.test", "k", post=FakeCloud(403)),
                              stamp="required")
    agent = create_react_agent(ToolModel(messages=script()), ToolNode(tools(ran)))
    with pytest.raises(Exception, match="stamp_failed"):
        asyncio.run(agent.ainvoke({"messages": [("user", "quote")]}, config={"callbacks": [h]}))
    assert ran == []
