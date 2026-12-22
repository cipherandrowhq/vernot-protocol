# SPDX-License-Identifier: Apache-2.0
"""Cases where recording an agent must neither break it nor leave a trail that looks tampered with."""
import asyncio
import json
import threading
from urllib.error import URLError

import pytest
from langchain.agents import create_agent
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.tools import InjectedToolCallId, tool
from langgraph.types import Command
from typing import Annotated
from vernot import Stamper, Vernot

import langchain_vernot._handler as handler_module
from _trail_helpers import FakeStampService
from langchain_vernot import Trail, VernotCallbackHandler, VernotMiddleware, load_trail, sign_tools, verify_trail, vernot_handler
from test_middleware import ME, PEERS, StampsThenRefuses, ToolModel, _body, _one_tool_agent

GO = {"messages": [("user", "go")]}


def stamper(post):
    return Stamper("https://stamp.test", "test-key", post=post)


def agent_with(mw, tools, calls):
    msgs = iter([AIMessage(content="", tool_calls=calls), AIMessage(content="done")])
    return create_agent(ToolModel(messages=msgs), tools, middleware=[mw] if mw else [])


def test_a_blocked_call_leaves_a_trail_that_still_verifies():
    @tool
    def pay() -> str:
        """Pays."""
        raise AssertionError("must not run")

    mw = VernotMiddleware(Vernot(ME, PEERS), stamper=stamper(FakeStampService(status=403)), stamp="required")
    _one_tool_agent(mw, pay).invoke(GO)
    rep = verify_trail(mw.trail.records, PEERS)
    assert rep.ok, rep.problems
    assert len(rep.unanswered_calls) == 1  # refused, so it has no result


ODD = {"n": 2**60, "f": 1e300, "nan": float("nan"), "s": "bad \ud800 text", "deep": [{"\ud800": 2**53}]}


@pytest.mark.parametrize("way", ["middleware", "handler"])
def test_values_signed_json_cannot_hold_do_not_break_the_call(way):
    got = []

    @tool
    def odd(v: dict) -> dict:
        """Echo."""
        got.append(v)
        return v

    calls = [{"name": "odd", "args": {"v": ODD}, "id": "c1"}]
    if way == "middleware":
        rec = VernotMiddleware(Vernot(ME, PEERS))
        agent_with(rec, [odd], calls).invoke(GO)
    else:
        rec = VernotCallbackHandler(Vernot(ME, PEERS))
        agent_with(None, [odd], calls).invoke(GO, {"callbacks": [rec]})
    assert got and got[0]["n"] == 2**60  # the tool got the real value
    rep = verify_trail(rec.trail.records, PEERS)
    assert rep.ok and rep.unanswered_calls == [], rep.problems
    signed = _body(rec.trail.records[0])["arguments"]
    signed = json.loads(signed) if isinstance(signed, str) else signed
    assert signed["v"]["n"] == str(2**60) and signed["v"]["nan"] == "NaN" and "ud800" in signed["v"]["s"]


def test_a_handler_result_that_cannot_be_stamped_is_still_returned():
    ran = []

    @tool
    def pay() -> str:
        """Pays."""
        ran.append(1)
        return "paid"

    h = VernotCallbackHandler(Vernot(ME, PEERS), stamper=stamper(StampsThenRefuses(1)), stamp="required")
    out = agent_with(None, sign_tools([pay], h), [{"name": "pay", "args": {}, "id": "c1"}]).invoke(GO)
    assert ran == [1]
    assert [m.content for m in out["messages"] if m.type == "tool"] == ["paid"]


def test_a_handler_still_blocks_a_call_that_cannot_be_stamped():
    ran = []

    @tool
    def pay() -> str:
        """Pays."""
        ran.append(1)
        return "paid"

    h = VernotCallbackHandler(Vernot(ME, PEERS), stamper=stamper(FakeStampService(status=403)), stamp="required")
    with pytest.raises(Exception, match="key_unknown"):
        agent_with(None, [pay], [{"name": "pay", "args": {}, "id": "c1"}]).invoke(GO, {"callbacks": [h]})
    assert ran == []


def test_the_handler_refuses_required_without_a_stamper():
    with pytest.raises(ValueError, match="required"):
        VernotCallbackHandler(Vernot(ME, PEERS), stamp="required")


async def test_a_cancelled_tool_is_signed_as_cancelled():
    @tool
    async def slow() -> str:
        """Waits."""
        await asyncio.sleep(30)
        return "late"

    mw = VernotMiddleware(Vernot(ME, PEERS))
    with pytest.raises((asyncio.TimeoutError, TimeoutError)):
        await asyncio.wait_for(_one_tool_agent(mw, slow).ainvoke(GO), 1)
    await asyncio.sleep(0.2)
    assert [r["kind"] for r in mw.trail.records] == ["tool_call", "tool_result"]
    assert _body(mw.trail.records[1]) == {"output": "the run was cancelled; the tool may still have finished", "isError": True}


def test_overlapping_calls_with_the_same_model_id_stay_paired():
    both = threading.Barrier(2, timeout=10)

    @tool
    def meet() -> str:
        """Waits for the other run."""
        both.wait()
        return "ok"

    mw = VernotMiddleware(Vernot(ME, PEERS))
    runs = [threading.Thread(target=lambda: _one_tool_agent(mw, meet).invoke(GO)) for _ in range(2)]
    [t.start() for t in runs]
    [t.join() for t in runs]
    rep = verify_trail(mw.trail.records, PEERS)
    assert rep.ok and rep.unanswered_calls == [], rep.problems


@pytest.mark.parametrize("make", [VernotMiddleware, VernotCallbackHandler])
def test_a_second_run_does_not_mix_two_trails_in_one_file(make, tmp_path):
    path = str(tmp_path / "t.jsonl")
    make(Vernot(ME, PEERS), path=path).trail.output("first")
    with pytest.raises(ValueError, match="already holds a trail"):
        make(Vernot(ME, PEERS), path=path)
    make(trail=Trail.resume(Vernot(ME, PEERS), path)).trail.output("second")
    assert verify_trail(load_trail(path), PEERS).ok


@pytest.mark.parametrize("way", ["middleware", "handler"])
def test_a_command_that_reports_an_error_is_signed_as_one(way):
    @tool
    def refund(tool_call_id: Annotated[str, InjectedToolCallId]) -> Command:
        """Refunds."""
        return Command(update={"messages": [ToolMessage("declined", tool_call_id=tool_call_id, status="error")]})

    calls = [{"name": "refund", "args": {}, "id": "c1"}]
    if way == "middleware":
        rec = VernotMiddleware(Vernot(ME, PEERS))
        agent_with(rec, [refund], calls).invoke(GO)
    else:
        rec = VernotCallbackHandler(Vernot(ME, PEERS))
        agent_with(None, [refund], calls).invoke(GO, {"callbacks": [rec]})
    assert _body(rec.trail.records[1]) == {"output": "declined", "isError": True}


def test_seal_makes_a_cut_end_visible():
    @tool
    def ping() -> str:
        """Pong."""
        return "pong"

    mw = VernotMiddleware(Vernot(ME, PEERS))
    _one_tool_agent(mw, ping).invoke(GO)
    mw.seal()
    recs = mw.trail.records
    assert verify_trail(recs, PEERS, require_sealed=True).ok
    assert not verify_trail(recs[:-2], PEERS, require_sealed=True).ok


class TestCloudDownAtStart:
    @pytest.fixture(params=[URLError("no route"), TimeoutError(), {"status": "failed", "http_status": 503, "error": "http 503"}])
    def down(self, request, monkeypatch):
        def reg(*a):
            if isinstance(request.param, Exception):
                raise request.param
            return request.param
        monkeypatch.setattr(handler_module, "register_agent_key", reg)

    def test_best_effort_warns_and_starts(self, down):
        with pytest.warns(RuntimeWarning, match="could not be reached"):
            assert vernot_handler("a", identity=ME, api_key="k").trail.stamper is not None

    def test_required_refuses(self, down):
        with pytest.raises(RuntimeError, match="could not register"):
            vernot_handler("a", identity=ME, api_key="k", stamp="required")

    def test_a_bad_key_is_always_an_error(self, monkeypatch):
        monkeypatch.setattr(handler_module, "register_agent_key", lambda *a: {"status": "failed", "http_status": 401, "error": "bad key"})
        with pytest.raises(RuntimeError, match="bad key"):
            vernot_handler("a", identity=ME, api_key="k")


@pytest.mark.parametrize("value,signed", [({"price": 5}, {"price": 5}), (None, None), ((1, 2), [1, 2]), (10**5000, "<unserialisable int>")], ids=["dict", "none", "tuple", "huge"])
def test_a_tool_called_directly_signs_its_real_answer(value, signed):
    @tool
    def give() -> object:
        """Gives."""
        return value

    h = VernotCallbackHandler(Vernot(ME, PEERS))
    give.invoke({}, {"callbacks": [h]})
    assert _body(h.trail.records[1])["output"] == signed


@pytest.mark.parametrize("make", [VernotMiddleware, VernotCallbackHandler])
@pytest.mark.parametrize("extra", [{"stamp": "required"}, {"stamper": stamper(FakeStampService())}, {"path": "x.jsonl"}, {"redactable": True}])
def test_options_a_ready_trail_would_ignore_are_refused(make, extra):
    with pytest.raises(TypeError, match="on the Trail itself"):
        make(trail=Trail(Vernot(ME, PEERS)), **extra)


@pytest.mark.parametrize("make", [VernotMiddleware, VernotCallbackHandler])
def test_seal_survives_a_refused_closing_stamp(make):
    rec = make(Vernot(ME, PEERS), stamper=stamper(FakeStampService(status=403)), stamp="required")
    rec.seal()
    assert rec.trail.records[-1]["stamp"]["status"] == "rejected"
    assert verify_trail(rec.trail.records, PEERS, require_sealed=True).ok


def test_a_tool_that_finishes_after_the_seal_still_answers():
    mw = VernotMiddleware(Vernot(ME, PEERS))

    @tool
    def pay() -> str:
        """Pays."""
        mw.seal()
        return "paid"

    with pytest.warns(RuntimeWarning, match="after the trail was sealed"):
        out = _one_tool_agent(mw, pay).invoke(GO)
    assert [m.content for m in out["messages"] if m.type == "tool"] == ["paid"]


@pytest.mark.parametrize("make", [VernotMiddleware, VernotCallbackHandler])
def test_stamps_held_up_by_an_outage_are_sent_again(make):
    svc = FakeStampService(status=503)
    st = stamper(svc)
    rec = make(Vernot(ME, PEERS), stamper=st)
    rec.trail.output("during the outage")
    rec.trail.flush()
    assert st.stats()["pending"] == 1
    svc.status = 200
    rec.seal()
    assert st.stats()["pending"] == 0 and len(svc.wires) == 2


def test_a_handoff_is_not_signed_as_waiting_for_a_person():
    from langgraph.errors import ParentCommand

    @tool
    def transfer() -> str:
        """Hands over."""
        raise ParentCommand(Command(graph=Command.PARENT, goto="other"))

    mw = VernotMiddleware(Vernot(ME, PEERS))
    with pytest.raises(ParentCommand):
        _one_tool_agent(mw, transfer).invoke(GO)
    assert _body(mw.trail.records[1])["output"] == "no answer: the tool passed control back to the graph"


def test_a_command_that_only_routes_signs_where_it_went():
    @tool
    def route() -> Command:
        """Routes."""
        return Command(goto="billing")

    h = VernotCallbackHandler(Vernot(ME, PEERS))
    route.invoke({}, {"callbacks": [h]})
    assert "billing" in _body(h.trail.records[1])["output"]


def test_flush_with_a_timeout_does_not_wait_on_a_resend():
    st = stamper(FakeStampService(status=503))
    mw = VernotMiddleware(Vernot(ME, PEERS), stamper=st)
    mw.trail.output("x")
    # The Stamper retries on its own thread too; only a resend on this one would make the caller wait.
    st.flush = lambda **k: here.append(1) if threading.current_thread() is threading.main_thread() else None
    here = []
    mw.flush(timeout=5)
    assert here == [], "resent under a timeout"
