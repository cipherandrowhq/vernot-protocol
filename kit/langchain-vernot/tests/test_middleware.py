# SPDX-License-Identifier: Apache-2.0
"""VernotMiddleware on a real LangChain v1 agent (fake model, real tools and middleware)."""
import json

import pytest
from langchain.agents import create_agent
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from vernot import Stamper, Vernot, create_identity, public_record
from vernot.message import parse_ts
from vernot.verify import ReplayGuard, StaticKeyResolver, VerifyOptions, verify_envelope

from _trail_helpers import FakeStampService
from langchain_vernot import Trail, VernotMiddleware, load_trail, verify_trail

ME = create_identity()
PEERS = [public_record(ME)]


class ToolModel(GenericFakeChatModel):
    def bind_tools(self, tools, **kw):
        return self


def build(mw, calls):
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
    return create_agent(ToolModel(messages=msgs), [quote, fails], middleware=[mw])


def test_signs_calls_results_and_output(tmp_path):
    path = str(tmp_path / "t.jsonl")
    calls = []
    mw = VernotMiddleware(Vernot(ME, PEERS), path=path)
    try:
        build(mw, calls).invoke({"messages": [("user", "quote CHI-DAL")]})
    except ValueError:
        pass  # the failing tool re-raises by default; its error is still signed
    mw.flush()
    recs = load_trail(path)
    rep = verify_trail(recs, PEERS)
    assert rep.ok, rep.problems
    assert calls == [("CHI-DAL", 1000)]
    kinds = [r["kind"] for r in recs]
    assert kinds.count("tool_call") == 2 and kinds.count("tool_result") == 2
    assert rep.unanswered_calls == []


def test_a_changed_record_fails_verification(tmp_path):
    path = str(tmp_path / "t.jsonl")
    mw = VernotMiddleware(Vernot(ME, PEERS), path=path)
    try:
        build(mw, []).invoke({"messages": [("user", "x")]})
    except ValueError:
        pass
    mw.flush()
    recs = load_trail(path)
    del recs[1]
    assert not verify_trail(recs, PEERS).ok


def test_required_stamp_failure_blocks_the_tool():
    calls = []
    st = Stamper("https://stamp.test", "test-key", post=FakeStampService(status=403))
    mw = VernotMiddleware(Vernot(ME, PEERS, format="binary"), stamper=st, stamp="required")
    out = build(mw, calls).invoke({"messages": [("user", "quote CHI-DAL")]})
    assert calls == []  # the tool never ran
    tool_msgs = [m for m in out["messages"] if m.type == "tool"]
    assert tool_msgs and all(m.status == "error" for m in tool_msgs)
    assert "could not stamp" in tool_msgs[0].content


def test_required_stamp_success_stamps_every_record():
    svc = FakeStampService()
    st = Stamper("https://stamp.test", "test-key", post=svc)
    mw = VernotMiddleware(Vernot(ME, PEERS, format="binary"), stamper=st, stamp="required")
    try:
        build(mw, []).invoke({"messages": [("user", "x")]})
    except ValueError:
        pass
    assert len(svc.wires) >= 4
    assert all(r["stamp"]["status"] == "stamped" for r in mw.trail.records)


async def test_async_agent_is_signed(tmp_path):
    path = str(tmp_path / "t.jsonl")
    calls = []
    mw = VernotMiddleware(Vernot(ME, PEERS), path=path)
    try:
        await build(mw, calls).ainvoke({"messages": [("user", "x")]})
    except ValueError:
        pass
    mw.flush()
    assert verify_trail(load_trail(path), PEERS).ok and calls


def test_needs_a_key_or_a_trail():
    with pytest.raises(TypeError):
        VernotMiddleware()


class StampsThenRefuses:
    """Stamps the first `ok` requests, then refuses."""

    def __init__(self, ok):
        self.ok, self.good, self.bad = ok, FakeStampService(), FakeStampService(status=403)

    def __call__(self, *a):
        svc = self.good if len(self.good.wires) < self.ok else self.bad
        return svc(*a)


@pytest.mark.parametrize("stamper", [None, Stamper("https://stamp.test", "test-key", mode="background")])
def test_required_refuses_a_setup_that_cannot_stamp_before_the_tool_runs(stamper):
    with pytest.raises(ValueError, match="required"):
        VernotMiddleware(Vernot(ME, PEERS), stamper=stamper, stamp="required")


@pytest.mark.parametrize("stamper", [None, Stamper("https://stamp.test", "test-key", mode="background")])
def test_required_check_also_covers_a_ready_trail(stamper):
    with pytest.raises(ValueError, match="required"):
        VernotMiddleware(trail=Trail(Vernot(ME, PEERS), stamper=stamper, stamp="required"))


def _body(rec):
    """The signed content of one record."""
    ts = parse_ts(rec["signed_at"])
    r = verify_envelope(rec["envelope"], VerifyOptions(StaticKeyResolver(PEERS), ReplayGuard(now=lambda: ts), [ME.key_id]))
    assert r.verified
    return json.loads(r.msg["content"])


def _one_tool_agent(mw, fn):
    msgs = iter([AIMessage(content="", tool_calls=[{"name": fn.name, "args": {}, "id": "c1"}]), AIMessage(content="done")])
    return create_agent(ToolModel(messages=msgs), [fn], middleware=[mw])


def test_a_result_that_cannot_be_stamped_is_still_returned():
    """The tool already acted, so losing its answer would invite the agent to run it twice."""
    @tool
    def pay() -> str:
        """Pays."""
        return "paid"

    st = Stamper("https://stamp.test", "test-key", post=StampsThenRefuses(1))
    mw = VernotMiddleware(Vernot(ME, PEERS), stamper=st, stamp="required")
    out = _one_tool_agent(mw, pay).invoke({"messages": [("user", "pay")]})
    assert [m.content for m in out["messages"] if m.type == "tool"] == ["paid"]
    assert [r["stamp"]["status"] for r in mw.trail.records] == ["stamped", "rejected", "rejected"]
    assert verify_trail(mw.trail.records, PEERS).ok


def test_the_tools_own_error_survives_a_failed_stamp():
    @tool
    def boom() -> str:
        """Fails."""
        raise RuntimeError("bank is down")

    st = Stamper("https://stamp.test", "test-key", post=StampsThenRefuses(1))
    mw = VernotMiddleware(Vernot(ME, PEERS), stamper=st, stamp="required")
    with pytest.raises(RuntimeError, match="bank is down"):
        _one_tool_agent(mw, boom).invoke({"messages": [("user", "x")]})


def test_a_tool_that_pauses_for_a_person_is_not_signed_as_an_error():
    from langgraph.checkpoint.memory import InMemorySaver
    from langgraph.types import Command, interrupt

    @tool
    def refund() -> str:
        """Refunds after a person says so."""
        return f"refunded: {interrupt('ok?')}"

    mw = VernotMiddleware(Vernot(ME, PEERS))
    msgs = iter([AIMessage(content="", tool_calls=[{"name": "refund", "args": {}, "id": "c1"}]), AIMessage(content="done")])
    agent = create_agent(ToolModel(messages=msgs), [refund], middleware=[mw], checkpointer=InMemorySaver())
    cfg = {"configurable": {"thread_id": "t"}}
    agent.invoke({"messages": [("user", "x")]}, cfg)
    agent.invoke(Command(resume="yes"), cfg)
    bodies = [_body(r) for r in mw.trail.records if r["kind"] == "tool_result"]
    rep = verify_trail(mw.trail.records, PEERS)
    assert rep.ok and rep.unanswered_calls == []
    assert [b["isError"] for b in bodies] == [False, False]
    assert "paused" in str(bodies[0]["output"]) and "refunded: yes" in str(bodies[1]["output"])
