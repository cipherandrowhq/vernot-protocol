# SPDX-License-Identifier: Apache-2.0
"""VernotCallbackHandler on a real LangGraph agent loop (fake model, real tools and callbacks)."""
import pytest

pytest.importorskip("langgraph")
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from langgraph.prebuilt import ToolNode, create_react_agent

from vernot import Stamper, Vernot, create_identity, public_record
from vernot.langchain import VernotCallbackHandler
from vernot.trail import load_trail, verify_trail

from _trail_helpers import FakeStampService

ME = create_identity()
PEERS = [public_record(ME)]


class ToolModel(GenericFakeChatModel):
    def bind_tools(self, tools, **kw):
        return self


def agent(calls):
    @tool
    def quote(lane: str, miles: float) -> str:
        """Price a freight lane."""
        calls.append((lane, miles))
        return f"{lane}: ${2.15 * miles:.2f}"

    @tool
    def fails(x: int) -> str:
        """Always fails."""
        raise ValueError("no rate")

    msgs = iter([
        AIMessage(content="", tool_calls=[{"name": "quote", "args": {"lane": "CHI-DAL", "miles": 1000}, "id": "c1"},
                                          {"name": "fails", "args": {"x": 1}, "id": "c2"}]),
        AIMessage(content="CHI-DAL is $2150.00"),
    ])
    return create_react_agent(ToolModel(messages=msgs), ToolNode([quote, fails], handle_tool_errors=True))


def run(handler, calls):
    return agent(calls).invoke({"messages": [("user", "quote CHI-DAL")]}, config={"callbacks": [handler]})


def test_one_line_trail(tmp_path):
    path = str(tmp_path / "t.jsonl")
    calls = []
    run(VernotCallbackHandler(Vernot(ME, PEERS), path=path), calls)
    recs = load_trail(path)
    rep = verify_trail(recs, PEERS)
    assert rep.ok, rep.problems
    assert calls == [("CHI-DAL", 1000)]
    kinds = [r["kind"] for r in recs]
    assert kinds.count("tool_call") == 2 and kinds.count("tool_result") == 2 and kinds[-1] == "agent_output"
    assert rep.unanswered_calls == []


def test_signed_content_matches_what_ran(tmp_path):
    h = VernotCallbackHandler(Vernot(ME, PEERS, format="json"))
    run(h, [])
    import json
    by_kind = {}
    for r in h.trail.records:
        by_kind.setdefault(r["kind"], []).append(json.loads(r["envelope"]["message"]["content"]))
    assert {"name": "quote", "arguments": {"lane": "CHI-DAL", "miles": 1000}} in by_kind["tool_call"]
    outs = {json.dumps(x["output"]): x["isError"] for x in by_kind["tool_result"]}
    assert outs['"CHI-DAL: $2150.00"'] is False
    assert any(err for out, err in outs.items() if "no rate" in out)
    assert by_kind["agent_output"][0]["output"] == "CHI-DAL is $2150.00"


def test_required_stamping_stops_the_tool():
    calls = []
    st = Stamper("https://stamp.test", "test-key", post=FakeStampService(status=403))
    with pytest.raises(Exception, match="stamp_failed"):
        run(VernotCallbackHandler(Vernot(ME, PEERS), stamper=st, stamp="required"), calls)
    assert calls == []


def test_required_stamping_when_the_service_answers():
    svc = FakeStampService()
    h = VernotCallbackHandler(Vernot(ME, PEERS), stamper=Stamper("https://stamp.test", "test-key", post=svc), stamp="required")
    run(h, [])
    assert len(svc.wires) == len(h.trail.records) >= 5
    assert verify_trail(h.trail.records, PEERS).ok
