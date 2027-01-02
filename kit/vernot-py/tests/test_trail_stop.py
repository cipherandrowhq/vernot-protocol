"""Stop in the VERNOT Cloud dashboard also halts an agent that only uses the free package: its next tool never runs."""
import asyncio
import json
import os
import threading
import time
from types import SimpleNamespace

import pytest

from vernot import AgentStoppedError, SpendLimit, StopUnknownError, ToolRefusedError, Trail, Vernot, VernotError, create_identity, public_record, signed_tool, verify_trail
from vernot.stamp import Stamper, StampOutcome


class Cloud:
    """A stamper as Cloud would answer it: `stopped` is the button, `hang` never answers in time."""
    mode, blind = "inline", True

    def __init__(self, delay=0.0):
        self.stopped = self.down = False
        self.delay, self.hang = delay, None

    def stamp(self, wire, **kw):
        if self.hang:
            self.hang.wait(10)
        time.sleep(self.delay)
        if self.down:
            return StampOutcome("pending", reason="fetch failed")
        return StampOutcome("rejected", reason="agent_stopped") if self.stopped else StampOutcome("stamped", receipt={})


def make(cloud, **kw):
    me = create_identity()
    peers = [public_record(me)]
    return Trail(Vernot(me, peers), stamper=cloud, **kw), peers


def pay(trail, key, ran):
    trail.call(key, "pay", {"amount": 5})
    ran.append(key)
    trail.result(key, "ok")


@pytest.mark.parametrize("stamp", ["best_effort", "required"])
def test_halts_the_next_call_and_start_lets_it_work(stamp):
    c, ran = Cloud(), []
    trail, peers = make(c, stamp=stamp)
    pay(trail, "1", ran)
    c.stopped = True
    with pytest.raises(AgentStoppedError) as e:
        pay(trail, "2", ran)
    assert e.value.code == "agent_stopped"
    assert str(e.value) == "agent_stopped: This agent was stopped in the VERNOT Cloud dashboard. The call did not run."
    trail.result("2", str(e.value), is_error=True)  # reported again: no second result
    c.stopped = False
    pay(trail, "3", ran)
    trail.flush()
    assert ran == ["1", "3"]
    assert [r["kind"] for r in trail.records].count("tool_result") == 3
    assert verify_trail(trail.records, peers).ok


def test_slow_cloud_holds_up_one_call_for_two_seconds_and_then_none():
    c, ran = Cloud(), []
    c.hang = threading.Event()
    trail, _ = make(c)
    t0 = time.monotonic()
    pay(trail, "1", ran)
    t1 = time.monotonic()
    pay(trail, "2", ran)
    assert 1.8 < t1 - t0 < 3 and time.monotonic() - t1 < 0.5 and ran == ["1", "2"]
    c.hang.set()


def test_works_when_cloud_is_down_but_a_stopped_agent_stays_stopped():
    c, ran = Cloud(), []
    trail, _ = make(c)
    c.down = True
    pay(trail, "1", ran)
    c.down, c.stopped = False, True
    with pytest.raises(AgentStoppedError):
        pay(trail, "2", ran)
    c.down = True
    with pytest.raises(AgentStoppedError):
        pay(trail, "3", ran)
    assert ran == ["1"]


def test_counts_nothing_towards_the_limit_and_can_be_off(tmp_path, monkeypatch):
    monkeypatch.setenv("VERNOT_HOME", str(tmp_path))
    c, ran = Cloud(), []
    limit = SpendLimit(name="bot", tools={"pay": "amount"}, per_day=10)
    c.stopped = True
    with pytest.raises(AgentStoppedError):
        pay(make(c, limit=limit)[0], "1", ran)
    with pytest.raises(AgentStoppedError):
        asyncio.run(make(c, limit=limit)[0].acall("1", "pay", {"amount": 5}))
    assert limit.status()["day"]["spent"] == 0
    pay(make(c, stop_check=False)[0], "1", ran)
    make(c)[0].call("1", "pay", {}, observed=True)
    assert ran == ["1"]


def test_async_code_waits_without_holding_up_the_event_loop():
    c, ran = Cloud(delay=0.4), []

    async def main():
        trail, _ = make(c)

        @signed_tool(trail=trail)
        async def pay_it(amount):
            ran.append(amount)

        ticks = 0

        async def tick():
            nonlocal ticks
            while True:
                await asyncio.sleep(0.01)
                ticks += 1
        t = asyncio.create_task(tick())
        await pay_it(1)
        c.stopped = True
        with pytest.raises(AgentStoppedError):
            await pay_it(2)
        t.cancel()
        assert ticks > 30
        c.stopped = False
        await pay_it(3)
    asyncio.run(main())
    assert ran == [1, 3]


def test_plain_call_inside_an_event_loop_does_not_wait_and_notices_one_call_later():
    c = Cloud()
    c.hang = threading.Event()

    async def main():
        trail, _ = make(c)
        c.stopped = True
        t0 = time.monotonic()
        trail.call("1", "pay", {})  # returns while Cloud has not answered; a call that waits takes 2 seconds
        assert time.monotonic() - t0 < 1
        c.hang.set()
        await asyncio.sleep(0.4)
        with pytest.raises(AgentStoppedError):
            trail.call("2", "pay", {})
    asyncio.run(main())


def test_claude_code_and_cursor_hooks_answer_deny(tmp_path):
    from vernot.hooks import HookRecorder
    me = create_identity()
    c = Cloud()
    c.stopped = True
    h = HookRecorder(Vernot(me, [public_record(me)]), str(tmp_path), stamper=c)
    out = h.claude_code({"hook_event_name": "PreToolUse", "session_id": "s", "tool_use_id": "t1", "tool_name": "Bash", "tool_input": {}})
    assert out["hookSpecificOutput"]["permissionDecision"] == "deny" and "stopped" in out["hookSpecificOutput"]["permissionDecisionReason"]
    assert h.cursor({"hook_event_name": "beforeShellExecution", "conversation_id": "c", "command": "ls"})["permission"] == "deny"


def test_langchain_stops_the_tool_and_our_other_errors_do_not():
    pytest.importorskip("langchain_core")
    from langchain_core.tools import tool
    from vernot.langchain import VernotCallbackHandler
    c, ran = Cloud(), []
    trail, _ = make(c)
    h = VernotCallbackHandler(trail=trail)

    @tool
    def pay_it(amount: int) -> str:
        """Pays."""
        ran.append(amount)
        return "ok"
    pay_it.invoke({"amount": 1}, config={"callbacks": [h]})
    c.stopped = True
    with pytest.raises(AgentStoppedError):
        pay_it.invoke({"amount": 2}, config={"callbacks": [h]})
    with pytest.raises(AgentStoppedError):
        asyncio.run(pay_it.ainvoke({"amount": 3}, config={"callbacks": [h]}))
    c.stopped = False
    trail.result = lambda *a, **k: (_ for _ in ()).throw(OSError("disk full"))
    assert pay_it.invoke({"amount": 4}, config={"callbacks": [h]}) == "ok"
    assert ran == [1, 4]


def test_adk_and_claude_agent_sdk_tell_the_model_why():
    pytest.importorskip("google.adk")
    from vernot.adk import VernotAdkPlugin
    c = Cloud()
    c.stopped = True
    trail, _ = make(c)
    out = asyncio.run(VernotAdkPlugin(trail=trail).before_tool_callback(
        tool=SimpleNamespace(name="pay"), tool_args={}, tool_context=SimpleNamespace(function_call_id="c1")))
    assert out["error"].startswith("agent_stopped: ")


@pytest.mark.parametrize("is_async", [False, True])
def test_stamping_only_the_ends_still_hears_start(is_async):
    c = Cloud()
    c.stopped = True
    trail, peers = make(c, stamp="ends")

    def call(key):
        return asyncio.run(trail.acall(key, "pay", {})) if is_async else trail.call(key, "pay", {})
    for key in ("1", "2"):
        with pytest.raises(AgentStoppedError):
            call(key)
    c.stopped = False
    call("3")
    trail.flush()
    n = sum("stamp" in r for r in trail.records)
    call("4")
    trail.flush()
    assert sum("stamp" in r for r in trail.records) == n, "back to stamping only the ends"
    assert verify_trail(trail.records, peers).ok


def test_cloud_that_answers_late_does_not_hold_up_every_call(monkeypatch):
    monkeypatch.setattr("vernot.tool_refused.STOP_WAIT_S", 0.1)
    trail, _ = make(Cloud(delay=0.25))
    trail.call("1", "pay", {})
    trail.flush()  # its late answer has landed
    t = time.monotonic()
    trail.call("2", "pay", {})
    assert time.monotonic() - t < 0.08


def test_langchain_async_holds_back_the_first_tool_after_stop():
    pytest.importorskip("langchain_core")
    from langchain_core.tools import tool
    from vernot.langchain import VernotCallbackHandler
    c, ran = Cloud(delay=0.05), []
    trail, peers = make(c)
    h = VernotCallbackHandler(trail=trail)

    @tool
    async def pay_it(amount: int) -> str:
        """Pays."""
        ran.append(amount)
        return "ok"

    @tool
    def plain(amount: int) -> str:
        """Pays."""
        ran.append(amount)
        return "ok"

    async def go():
        cfg = {"callbacks": [h]}
        await pay_it.ainvoke({"amount": 1}, config=cfg)
        c.stopped = True
        out = await asyncio.gather(*(pay_it.ainvoke({"amount": n}, config=cfg) for n in (2, 3)), return_exceptions=True)
        assert [type(o) for o in out] == [AgentStoppedError] * 2
        c.stopped = False
        assert await pay_it.ainvoke({"amount": 4}, config=cfg) == "ok"
        c.stopped = True
        plain.invoke({"amount": 5}, config=cfg)  # invoke() inside a loop can't wait, so it notices one call later
        await asyncio.sleep(0.2)
        with pytest.raises(AgentStoppedError):
            plain.invoke({"amount": 6}, config=cfg)
    asyncio.run(go())
    trail.flush()
    assert ran == [1, 4, 5]
    assert verify_trail(trail.records, peers).ok


@pytest.mark.parametrize("cmd,ev", [
    ("claude-code", {"hook_event_name": "PreToolUse", "session_id": "s", "tool_use_id": "t", "tool_name": "Bash", "tool_input": {}}),
    ("cursor", {"hook_event_name": "beforeShellExecution", "conversation_id": "c", "command": "ls"})])
def test_command_hooks_pass_the_refusal_on(tmp_path, monkeypatch, capsys, cmd, ev):
    import io
    import json
    from vernot.hooks import HookRecorder, main, serve
    me, c = create_identity(), Cloud()
    c.stopped = True
    srv = serve(HookRecorder(Vernot(me, [public_record(me)]), str(tmp_path), stamper=c), 0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setenv("VERNOT_HOOKS_PORT", str(srv.server_address[1]))
    monkeypatch.setattr("sys.stdin", SimpleNamespace(buffer=io.BytesIO(json.dumps(ev).encode())))
    code = main([cmd])
    srv.shutdown()
    out = json.loads(capsys.readouterr().out)
    assert code == 0 and "deny" in (out.get("permission"), out.get("hookSpecificOutput", {}).get("permissionDecision"))


@pytest.mark.parametrize("is_async", [False, True])
def test_twilio_a_held_call_does_not_run_after_stop(is_async):
    from vernot.twilio import VernotLine
    c, ran = Cloud(), []
    call = VernotLine(create_identity(), create_identity(), stamper=c).call({"callSid": "CA1", "sessionId": "VX1", "from": "+15550001111", "to": "+15550002222"})

    def pay_it(p):
        ran.append(p)
        return "ok"

    async def pay_async(p):
        return pay_it(p)
    if is_async:
        async def go():
            assert (await call.tool("pay", pay_async, approval=True)({})).status == "needs_confirmation"
            c.stopped = True
            return await call.confirm_async()
        out = asyncio.run(go())
    else:
        assert call.tool("pay", pay_it, approval=True)({}).status == "needs_confirmation"
        c.stopped = True
        out = call.confirm()
    assert out.status == "error" and out.error.startswith("agent_stopped: ") and ran == []
    call.trail.flush()
    results = [r for r in call.trail.records if r["kind"] == "tool_result"]
    assert len(results) == 1


def test_a_handler_of_your_own_that_calls_ours_still_records_and_stops():
    pytest.importorskip("langchain_core")
    from langchain_core.tools import tool
    from vernot.langchain import VernotCallbackHandler

    class Mine(VernotCallbackHandler):
        def on_tool_start(self, serialized, input_str, **kw):
            super().on_tool_start(serialized, input_str, **kw)
    c, ran = Cloud(), []
    trail, peers = make(c)
    cfg = {"callbacks": [Mine(trail=trail)]}

    @tool
    async def pay_it(amount: int) -> str:
        """Pays."""
        ran.append(amount)
        return "ok"

    async def go():
        await pay_it.ainvoke({"amount": 1}, config=cfg)
        await asyncio.to_thread(trail.flush)  # else call 1's own receipt can hear the stop before call 2
        c.stopped = True
        await pay_it.ainvoke({"amount": 2}, config=cfg)  # a plain method can't wait inside a loop: one call late
        await asyncio.sleep(0.2)
        with pytest.raises(AgentStoppedError):
            await pay_it.ainvoke({"amount": 3}, config=cfg)
    asyncio.run(go())
    trail.flush()
    assert ran == [1, 2]
    assert [r["kind"] for r in trail.records].count("tool_call") == 3
    assert verify_trail(trail.records, peers).ok


def test_block_if_unsure_holds_back_the_tools_it_names_and_lets_the_rest_work():
    c, ran = Cloud(), []
    trail, peers = make(c, block_if_unsure=["pay"])
    pay(trail, "1", ran)
    c.down = True
    with pytest.raises(StopUnknownError) as e:
        pay(trail, "2", ran)
    assert isinstance(e.value, ToolRefusedError) and (e.value.code, e.value.tool) == ("stop_unknown", "pay")
    assert str(e.value) == "stop_unknown: VERNOT Cloud did not say that this agent may work. Try again in a few minutes. The call did not run."
    trail.call("3", "look_up", {})
    trail.result("3", "ok")
    c.down, c.stopped = False, True
    with pytest.raises(AgentStoppedError):
        pay(trail, "4", ran)
    c.stopped = False
    pay(trail, "5", ran)
    trail.flush()
    assert ran == ["1", "5"] and [r["kind"] for r in trail.records].count("tool_result") == 5
    assert verify_trail(trail.records, peers).ok


def test_block_if_unsure_waits_longer_every_time(monkeypatch):
    monkeypatch.setattr("vernot.tool_refused.STOP_WAIT_S", 0.1)
    monkeypatch.setattr("vernot.tool_refused.SURE_WAIT_S", 0.8)
    ran = []
    pay(make(Cloud(delay=0.3), block_if_unsure=True)[0], "slow", ran)
    c = Cloud()
    c.hang = threading.Event()
    trail, _ = make(c, block_if_unsure=True)
    for key in ("1", "2"):  # the 30 seconds without waiting are for other tools only
        t = time.monotonic()
        with pytest.raises(StopUnknownError):
            pay(trail, key, ran)
        assert 0.7 < time.monotonic() - t < 1.5
    assert ran == ["slow"]
    c.hang.set()


def test_block_if_unsure_in_async_code_and_in_a_plain_call_inside_a_loop(monkeypatch):
    monkeypatch.setattr("vernot.tool_refused.STOP_WAIT_S", 0.1)
    c = Cloud(delay=0.3)
    trail, _ = make(c, block_if_unsure=["pay"])

    async def go():
        ticks, over = [], asyncio.Event()

        async def tick():
            while not over.is_set():
                ticks.append(1)
                await asyncio.sleep(0.02)
        t = asyncio.create_task(tick())
        await trail.acall("1", "pay", {})
        over.set()
        await t
        assert len(ticks) > 8, "the loop kept running"
        trail.call("2", "pay", {})
        c.down = True
        with pytest.raises(StopUnknownError):
            await trail.acall("3", "pay", {})
        with pytest.raises(StopUnknownError):
            trail.call("4", "pay", {})
        await trail.acall("5", "look_up", {})
    asyncio.run(go())


@pytest.mark.parametrize("is_async", [False, True])
@pytest.mark.parametrize("stamp", ["best_effort", "ends"])
def test_block_if_unsure_asks_again_after_a_person_said_yes(is_async, stamp):
    from vernot.twilio import VernotLine
    c, ran = Cloud(), []
    call = VernotLine(create_identity(), create_identity(), stamper=c).call({"callSid": "CA1", "sessionId": "VX1", "from": "+15550001111", "to": "+15550002222"})
    call.trail = Trail(call.trail.v, stamper=c, stamp=stamp, block_if_unsure=["pay"])

    async def pay_async(p):
        ran.append(p)

    def one():
        if is_async:
            async def go():
                assert (await call.tool("pay", pay_async, approval=True)({})).status == "needs_confirmation"
                return call.confirm_async
            again = asyncio.run(go())
            return lambda: asyncio.run(again())
        assert call.tool("pay", ran.append, approval=True)({}).status == "needs_confirmation"
        return call.confirm
    assert one()().status == "done" and len(ran) == 1
    confirm = one()
    c.down = True
    out = confirm()
    assert out.status == "error" and out.error.startswith("stop_unknown: ") and len(ran) == 1


def test_block_if_unsure_with_receipts_for_the_ends_or_for_everything():
    c, ran = Cloud(), []
    trail, _ = make(c, stamp="ends", block_if_unsure=["pay"])
    trail.call("0", "look_up", {})
    pay(trail, "1", ran)
    every, _ = make(c, stamp="required", block_if_unsure=True)
    pay(every, "2", ran)
    c.down = True
    with pytest.raises(StopUnknownError):
        pay(trail, "3", ran)
    with pytest.raises(VernotError) as e:
        pay(every, "4", ran)
    assert e.value.code == "stamp_failed" and ran == ["1", "2"]


def test_block_if_unsure_needs_a_stamper_and_a_list():
    v = Vernot(create_identity(), [])
    for kw in ({}, {"stamper": Cloud(), "stop_check": False}):
        with pytest.raises(ValueError, match="block_if_unsure needs a stamper"):
            Trail(v, block_if_unsure=["pay"], **kw)
    with pytest.raises(TypeError, match="True or a list of tool names"):
        Trail(v, stamper=Cloud(), block_if_unsure="pay")
    Trail(v, block_if_unsure=False, stop_check=False)


class Asked:
    """A Cloud that answers the stop question. Receipts take `slow` seconds and can go by an old copy of the account."""

    def __init__(self):
        self.stopped = self.copy = False
        self.slow, self.mute = 0.0, ""
        self.asked = self.stamps = 0
        self.late, self.unknown, self.hosts = 0.0, "", set()
        self.let_go = threading.Event()

    def post(self, url, headers, body, timeout):
        if not url.endswith("/api/vernot/agent/stopped"):
            self.stamps += 1
            self.hosts.add(url.split("/")[2])
            time.sleep(self.slow)
            return (403, b'{"error":"agent_stopped"}') if self.copy else (200, b'{"stamped":true,"receipt":{}}')
        self.asked += 1
        self.hosts.add("?" + url.split("/")[2])
        key, stopped = json.loads(body)["key"], self.stopped
        assert len(key) == 64
        if self.late:
            if timeout < self.late:
                time.sleep(timeout)
                raise TimeoutError("timed out")
            time.sleep(self.late)
        if self.mute in ("busy", "page"):
            return (503, b'{"error":"unavailable"}') if self.mute == "busy" else (502, b"<html>Bad gateway</html>")
        if self.mute == "down":
            raise ConnectionError("refused")
        if key == self.unknown:
            return 404, b'{"error":"key_unknown"}'
        if self.mute == "hang":
            self.let_go.wait(10)
            raise TimeoutError("timed out")
        if self.mute == "old":
            return 404, b'{"error":"Not found"}'
        return 200, json.dumps({"stopped": stopped}).encode()

    def trail(self, **kw):
        return make(Stamper("https://api.test", "k", post=self.post), **kw)


def took(go):
    t = time.monotonic()
    go()
    return time.monotonic() - t


def refused(trail, key, ran):
    with pytest.raises(AgentStoppedError):
        pay(trail, key, ran)


def test_a_slow_receipt_holds_up_no_call_and_a_stopped_agents_call_never_runs():
    c, ran = Asked(), []
    c.slow = 1.0
    trail, peers = c.trail()
    assert took(lambda: pay(trail, "1", ran)) < 0.5
    c.stopped = True
    assert took(lambda: refused(trail, "2", ran)) < 0.5
    c.stopped = False
    pay(trail, "3", ran)
    c.slow = 0
    trail.flush()
    assert ran == ["1", "3"] and all(r["stamp"]["status"] == "stamped" for r in trail.records)
    assert verify_trail(trail.records, peers).ok


def test_the_question_counts_for_more_than_a_receipt_from_an_old_copy():
    c, ran = Asked(), []
    trail, _ = c.trail()
    c.stopped = True  # stopped a moment ago: receipts still land
    for k in "123":
        refused(trail, k, ran)
    trail.flush()
    c.mute = "hang"  # a receipt that landed since is no sign that someone pressed Start
    refused(trail, "4", ran)
    c.let_go.set()
    c.mute, c.stopped, c.copy = "", False, True  # started a moment ago: receipts are still refused
    again, _ = c.trail()
    pay(again, "1", ran)
    again.flush()
    pay(again, "2", ran)
    assert ran == ["1", "2"]


def test_a_cloud_that_does_not_know_the_question_is_asked_once_a_minute():
    c, ran = Asked(), []
    c.mute = "old"
    trail, _ = c.trail()
    pay(trail, "1", ran)
    pay(trail, "2", ran)
    assert c.asked == 1
    c.copy = True
    refused(trail, "3", ran)
    assert ran == ["1", "2"]


def test_a_question_never_answered_holds_up_one_call_for_two_seconds_then_receipts_decide():
    c, ran = Asked(), []
    c.mute = "hang"
    trail, _ = c.trail()
    assert took(lambda: pay(trail, "1", ran)) < 2.5
    assert took(lambda: pay(trail, "2", ran)) < 0.5
    n = c.asked
    for i in range(20):
        trail.call(f"x{i}", "pay", {})
    assert c.asked - n < 3  # calls that don't wait share the open question
    c.copy = True
    refused(trail, "3", ran)
    c.let_go.set()
    assert ran == ["1", "2"]


@pytest.mark.parametrize("mute", ["busy", "page", "down"])
def test_one_bad_answer_is_forgotten_by_the_next_call(mute):
    c, ran = Asked(), []
    c.mute = mute
    trail, _ = c.trail(stamp="ends")
    pay(trail, "1", ran)
    c.mute, c.stopped = "", True
    refused(trail, "2", ran)
    assert ran == ["1"]


def test_a_receipt_is_not_enough_for_a_tool_that_must_be_sure_unless_cloud_does_not_know_the_question():
    c, ran = Asked(), []
    c.mute = "busy"  # receipts land, and can go by a copy from before someone pressed Stop
    trail, _ = c.trail(block_if_unsure=["pay"])
    with pytest.raises(StopUnknownError):
        pay(trail, "1", ran)
    c.mute = "old"
    pay(trail, "2", ran)
    c.mute, c.stopped = "", True  # asked each time, also right after that
    refused(trail, "3", ran)
    assert ran == ["2"]


def test_a_receipt_for_every_record_does_not_make_it_sure_either():
    c, ran = Asked(), []
    c.mute = "busy"
    trail, _ = c.trail(stamp="required", block_if_unsure=["pay"])
    with pytest.raises(StopUnknownError):
        pay(trail, "1", ran)
    trail.call("2", "look_up", {})
    c.mute = "old"
    pay(trail, "3", ran)

    class Own:  # a stamper of your own that does not know the question
        mode, blind = "inline", True

        def stamp(self, wire, **kw):
            return StampOutcome("stamped", receipt={})
    own, _ = make(Own(), stamp="required", block_if_unsure=True)
    pay(own, "4", ran)
    assert ran == ["3", "4"]


def test_one_bad_moment_does_not_refuse_a_tool_that_must_be_sure():
    c, ran = Asked(), []
    c.mute = "busy"
    trail, _ = c.trail(block_if_unsure=True)
    threading.Timer(0.1, lambda: setattr(c, "mute", "")).start()
    pay(trail, "1", ran)
    assert ran == ["1"]


@pytest.mark.parametrize("is_async", [False, True])
@pytest.mark.parametrize("sure", [False, True])
def test_a_receipt_that_lands_before_the_answer_does_not_decide(sure, is_async):
    c, ran = Asked(), []
    c.stopped, c.late = True, 0.3
    trail, _ = c.trail(block_if_unsure=sure)
    if is_async:
        with pytest.raises(AgentStoppedError):
            asyncio.run(trail.acall("1", "pay", {}))
    else:
        refused(trail, "1", ran)
    assert ran == []


def test_an_agent_whose_key_cloud_does_not_know_keeps_no_other_from_hearing_of_a_stop():
    c, ran = Asked(), []
    shared = Stamper("https://api.test", "k", post=c.post)
    a, _ = make(shared, stamp="ends")
    b, _ = make(shared, stamp="ends")
    c.unknown = a.v.identity.key_id
    pay(a, "1", ran)
    pay(a, "2", ran)
    assert c.asked == 1
    c.stopped = True
    refused(b, "3", ran)
    assert ran == ["1", "2"]


def test_a_call_never_goes_by_a_question_sent_before_it():
    c, ran = Asked(), []
    c.late = 1.0
    trail, _ = c.trail()
    one = threading.Thread(target=lambda: pay(trail, "1", ran))
    one.start()
    time.sleep(0.4)
    c.stopped = True
    refused(trail, "2", ran)
    one.join()
    refused(trail, "3", ran)
    assert ran == ["1"]


def test_only_the_first_address_is_asked_and_receipts_stay_where_they_were():
    c, ran = Asked(), []
    c.late = 1.3
    trail, _ = make(Stamper("https://api.test", "k", post=c.post, fallback_url="https://standby.test"))
    pay(trail, "1", ran)
    trail.flush()
    assert c.hosts == {"?api.test", "api.test"}


def test_with_receipts_for_the_ends_only_a_stop_holds_from_the_next_call():
    c, ran = Asked(), []
    trail, _ = c.trail(stamp="ends")
    pay(trail, "1", ran)
    pay(trail, "2", ran)
    trail.flush()
    assert c.stamps == 1
    c.stopped = True
    refused(trail, "3", ran)
    assert ran == ["1", "2"]


def test_the_question_is_enough_for_a_tool_that_must_be_sure_and_stamp_required_keeps_it_too():
    c, ran = Asked(), []
    c.slow = 1.0
    trail, _ = c.trail(block_if_unsure=["pay"])
    assert took(lambda: pay(trail, "1", ran)) < 0.5
    c.slow, c.stopped = 0, True
    strict, _ = c.trail(stamp="required")
    refused(strict, "1", ran)
    c.stopped, c.copy = False, True
    strict, _ = c.trail(stamp="required")
    refused(strict, "1", ran)
    off, _ = c.trail(stop_check=False)
    n = c.asked
    pay(off, "9", ran)
    assert ran == ["1", "9"] and c.asked == n


def test_the_question_in_async_code_and_for_an_approved_call():
    c = Asked()
    c.slow = 1.0

    async def go():
        trail, _ = c.trail()
        t = time.monotonic()
        await trail.acall("1", "pay", {})
        assert time.monotonic() - t < 0.5
        c.stopped = True
        with pytest.raises(AgentStoppedError):
            await trail.acall("2", "pay", {})
        assert time.monotonic() - t < 1.0
        # call() never holds up a running loop, so it hears it one call later at most.
        c.stopped = False
        await trail.acall("3", "pay", {})
        c.stopped = True
        try:
            trail.call("4", "pay", {})
        except AgentStoppedError:
            pass
        await asyncio.sleep(0.2)
        with pytest.raises(AgentStoppedError):
            trail.call("5", "pay", {})
    asyncio.run(go())


def test_the_question_survives_a_fork():
    c = Asked()
    c.mute = "hang"
    trail, _ = c.trail()
    trail.call("1", "pay", {}, observed=True)
    trail._ask_stop(False)  # still open when the process forks
    r, w = os.pipe()
    pid = os.fork()
    if pid == 0:
        try:
            c.mute = ""
            c.stopped = True
            try:
                trail.call("2", "pay", {})
                os.write(w, b"ran")
            except AgentStoppedError:
                os.write(w, b"stopped")
        finally:
            os._exit(0)
    os.waitpid(pid, 0)
    assert os.read(r, 20) == b"stopped"
    c.let_go.set()
