# SPDX-License-Identifier: Apache-2.0
"""vernot.letta with the real letta-client parsing Letta's response shapes from a local transport."""
import json

import pytest

pytest.importorskip("letta_client")
import httpx
from letta_client import Letta

from vernot import Trail, Vernot
from vernot.letta import VernotLetta
from vernot.message import VernotError
from vernot.stamp import StampOutcome

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v

D = {"date": "2026-12-22T00:00:00Z"}
USAGE = {"message_type": "usage_statistics"}


def tc(cid, name="search", args='{"q": "x"}'):
    return {"name": name, "arguments": args, "tool_call_id": cid}


def call(cid, kind="tool_call_message", **kw):
    return {**D, "id": f"m-{cid}", "message_type": kind, "tool_call": tc(cid, **kw), "tool_calls": [tc(cid, **kw)]}


def ret(cid, out="found", status="success"):
    r = {"tool_call_id": cid, "tool_return": out, "status": status}
    return {**D, "id": f"r-{cid}", "message_type": "tool_return_message", **r, "tool_returns": [{**r, "type": "tool"}]}


def say(text, mid="a1"):
    return {**D, "id": mid, "message_type": "assistant_message", "content": text}


def letta(*bodies):
    left, seen = list(bodies), []

    def handle(req):
        seen.append(json.loads(req.content))
        b = left.pop(0)
        if isinstance(b, tuple):  # a stream
            text = "".join(f"data: {json.dumps(e)}\n\n" for e in b) + "data: [DONE]\n\n"
            return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=text)
        stop = "requires_approval" if b[-1]["message_type"] == "approval_request_message" else "end_turn"
        return httpx.Response(200, json={"messages": b, "stop_reason": {"message_type": "stop_reason", "stop_reason": stop}, "usage": USAGE})

    c = Letta(api_key="k", base_url="http://letta.test", http_client=httpx.Client(transport=httpx.MockTransport(handle)))
    return c.agents.messages, seen


ASK = [{"role": "user", "content": "hi"}]


def test_server_tools_and_answer_are_signed():
    msgs, _ = letta([call("t1"), ret("t1"), call("t2"), ret("t2", "boom", "error"), say("All done")])
    trail = Trail(json_v())
    r = VernotLetta(trail).record(msgs.create("agent-1", messages=ASK))
    assert r.messages[-1].content == "All done"
    assert_ok(trail.records)
    k = by_kind(trail.records)
    assert k["tool_call"][0] == {"name": "search", "arguments": {"q": "x"}}
    assert k["tool_result"] == [{"output": "found", "isError": False}, {"output": "boom", "isError": True}]
    assert k["agent_output"] == [{"output": "All done"}]


def test_a_token_stream_is_joined():
    piece = lambda **kw: {**D, "id": "m1", "message_type": "tool_call_message", "tool_call": kw, "tool_calls": kw}
    msgs, _ = letta((piece(name="search", tool_call_id="t1", arguments=""), piece(arguments='{"q": ', tool_call_id="t1"),
                     piece(arguments='"x"}', tool_call_id="t1"), ret("t1"), say("All "), say("done"), USAGE))
    trail = Trail(json_v())
    seen = list(VernotLetta(trail).stream(msgs.stream("agent-1", messages=ASK, stream_tokens=True)))
    assert len(seen) == 7
    assert_ok(trail.records)
    k = by_kind(trail.records)
    assert k["tool_call"] == [{"name": "search", "arguments": {"q": "x"}}]
    assert k["agent_output"] == [{"output": "All done"}]


def client_tools_loop(trail, functions):
    msgs, seen = letta([call("t1", "approval_request_message", name="refund", args='{"cents": 1800}')], [ret("t1", "refunded"), say("Refunded")])
    vl = VernotLetta(trail)
    r = vl.record(msgs.create("agent-1", messages=ASK))
    assert r.stop_reason.stop_reason == "requires_approval"
    approvals = vl.run_client_tools(r, functions)
    vl.record(msgs.create("agent-1", messages=[{"type": "approval", "approvals": approvals}]))
    assert seen[1]["messages"][0]["approvals"] == approvals
    return approvals


def test_client_tools_are_signed_once_around_the_run():
    trail, ran = Trail(json_v()), []

    def refund(cents):
        ran.append(len(trail.records))
        return {"ok": cents}
    a = client_tools_loop(trail, {"refund": refund})
    assert a == [{"type": "tool", "tool_call_id": "t1", "tool_return": '{"ok": 1800}', "status": "success"}]
    assert ran == [1]  # the call was on the trail before the tool ran
    assert_ok(trail.records)
    assert [r["kind"] for r in trail.records] == ["tool_call", "tool_result", "agent_output"]


def test_unknown_client_tool_is_answered_with_an_error():
    trail = Trail(json_v())
    a = client_tools_loop(trail, {})
    assert a[0]["status"] == "error" and "no client tool named refund" in a[0]["tool_return"]
    assert_ok(trail.records)


def test_required_stamping_blocks_a_client_tool():
    ran = []
    msgs, _ = letta([call("t1", "approval_request_message", name="refund")])
    vl = VernotLetta(Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))
    a = vl.run_client_tools(msgs.create("agent-1", messages=ASK), {"refund": lambda **kw: ran.append(kw)})
    assert ran == [] and a[0]["status"] == "error" and "not run" in a[0]["tool_return"]


class Stamps:
    """Passes the first `good` stamps, then refuses."""

    def __init__(self, good):
        self.good, self.no = good, failing_stamper()

    def stamp(self, *a, **kw):
        self.good -= 1
        return StampOutcome("stamped", receipt={"id": "r"}) if self.good >= 0 else self.no.stamp(*a, **kw)


def test_a_refused_result_stamp_does_not_run_the_tool_again():
    ran = []
    msgs, _ = letta([call("t1", "approval_request_message", name="refund", args='{"cents": 5}')])
    trail = Trail(Vernot(ME, PEERS), stamper=Stamps(1), stamp="required")
    vl, r = VernotLetta(trail), msgs.create("agent-1", messages=ASK)
    tools = {"refund": lambda cents: ran.append(cents) or "paid"}
    with pytest.raises(VernotError, match="stamp_failed"):
        vl.run_client_tools(r, tools)
    again = vl.run_client_tools(r, tools)
    assert ran == [5] and again[0]["tool_return"] == "paid" and again[0]["status"] == "success"
    assert_ok(trail.records)


def test_a_refused_client_tool_is_answered_even_after_record_raised():
    ran = []
    msgs, _ = letta([say("On it"), call("t1", "approval_request_message", name="refund")])
    trail = Trail(Vernot(ME, PEERS), stamper=Stamps(1), stamp="required")
    vl, r = VernotLetta(trail), msgs.create("agent-1", messages=ASK)
    with pytest.raises(VernotError):
        vl.record(r)
    a = vl.run_client_tools(r, {"refund": lambda **kw: ran.append(kw)})
    assert ran == [] and a[0]["status"] == "error" and "not run" in a[0]["tool_return"]
    assert [x["kind"] for x in trail.records] == ["agent_output", "tool_call"]


def test_run_client_tools_signs_the_rest_of_the_response_once():
    msgs, _ = letta([say("On it"), call("t1", "approval_request_message", name="refund")])
    trail = Trail(json_v())
    vl, r = VernotLetta(trail), msgs.create("agent-1", messages=ASK)
    vl.run_client_tools(r, {"refund": lambda **kw: "ok"})
    vl.record(r)
    assert_ok(trail.records)
    assert [x["kind"] for x in trail.records] == ["agent_output", "tool_call", "tool_result"]


def test_a_ping_inside_a_streamed_call_does_not_cut_it():
    piece = lambda a: {**D, "id": "m1", "message_type": "tool_call_message", "tool_call": {"name": "search", "tool_call_id": "t1", "arguments": a}}
    msgs, _ = letta((piece('{"q": '), {"message_type": "ping"}, piece('"x"}'), ret("t1"), USAGE))
    trail = Trail(json_v())
    list(VernotLetta(trail).stream(msgs.stream("agent-1", messages=ASK, stream_tokens=True)))
    assert by_kind(trail.records)["tool_call"] == [{"name": "search", "arguments": {"q": "x"}}]


def test_a_call_that_could_not_be_saved_never_runs_unsigned(tmp_path):
    ran = []
    msgs, _ = letta([call("t1", "approval_request_message", name="refund")])
    vl, r = VernotLetta(Trail(json_v(), path=str(tmp_path / "gone" / "t.jsonl"))), msgs.create("agent-1", messages=ASK)
    for _ in range(2):
        with pytest.raises(OSError):
            vl.run_client_tools(r, {"refund": lambda **kw: ran.append(kw)})
    assert ran == []


def test_outputs_survive_a_failed_send_and_odd_results_run_once():
    ran = []
    msgs, _ = letta([call("t1", "approval_request_message", name="refund")])
    trail = Trail(json_v())
    vl, r = VernotLetta(trail), msgs.create("agent-1", messages=ASK)
    tools = {"refund": lambda **kw: ran.append(1) or {(1, 2): 3}}
    first = vl.run_client_tools(r, tools)
    assert vl.run_client_tools(r, tools) == first and first[0]["tool_return"] == "{(1, 2): 3}"
    assert ran == [1]
    assert_ok(trail.records)


def test_an_async_client_tool_is_refused():
    async def refund(**kw):
        return "paid"
    msgs, _ = letta([call("t1", "approval_request_message", name="refund")])
    a = VernotLetta(Trail(json_v())).run_client_tools(msgs.create("agent-1", messages=ASK), {"refund": refund})
    assert a[0]["status"] == "error" and "async" in a[0]["tool_return"]


def test_a_failed_result_stamp_loses_no_earlier_output():
    ran = []
    msgs, _ = letta([call("t1", "approval_request_message", name="a"), call("t2", "approval_request_message", name="b"), call("t3", "approval_request_message", name="c")])
    trail = Trail(json_v())
    vl, r, real = VernotLetta(trail), msgs.create("agent-1", messages=ASK), trail.result
    fail = [False, True, True]

    def result(*a, **kw):
        rec = real(*a, **kw)
        if fail and fail.pop(0):
            raise VernotError("stamp_failed", "no")
        return rec
    trail.result = result
    tools = {n: lambda n=n, **kw: ran.append(n) or n for n in "abc"}
    for _ in range(2):
        with pytest.raises(VernotError):
            vl.run_client_tools(r, tools)
    assert [o["tool_return"] for o in vl.run_client_tools(r, tools)] == ran == ["a", "b", "c"]


def test_an_argument_with_no_exact_json_form_is_signed_as_text():
    big, ran = '{"user_id": 1234567890123456789}', []
    msgs, _ = letta([call("s1", args=big), ret("s1"), call("t1", "approval_request_message", name="refund", args=big)])
    trail = Trail(json_v())
    out = VernotLetta(trail).run_client_tools(msgs.create("agent-1", messages=ASK), {"refund": lambda user_id: ran.append(user_id) or "ok"})
    assert ran == [1234567890123456789] and out[0]["status"] == "success"
    assert_ok(trail.records)
    assert "1234567890123456789" in by_kind(trail.records)["tool_call"][0]["arguments"]["input"]


def test_an_output_with_no_text_form_does_not_make_the_tool_run_again():
    class Row:
        def __str__(self):
            raise RuntimeError("detached")
        __repr__ = __str__

    class Odd(Exception):
        def __str__(self):
            raise RuntimeError("no text")

    def fail(**kw):
        ran.append("fail")
        raise Odd
    ran = []
    msgs, _ = letta([call("t1", "approval_request_message", name="row"), call("t2", "approval_request_message", name="fail")])
    trail = Trail(json_v())
    vl, r = VernotLetta(trail), msgs.create("agent-1", messages=ASK)
    tools = {"row": lambda **kw: ran.append("row") or Row(), "fail": fail}
    out = vl.run_client_tools(r, tools)
    assert vl.run_client_tools(r, tools) == out and ran == ["row", "fail"]
    assert [o["status"] for o in out] == ["success", "error"]
    assert_ok(trail.records)
