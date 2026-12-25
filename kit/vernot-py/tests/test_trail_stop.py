"""Stop in the VERNOT Cloud dashboard also halts an agent that only uses the free package: its next tool never runs."""
import asyncio
import threading
import time
from types import SimpleNamespace

import pytest

from vernot import AgentStoppedError, SpendLimit, Trail, Vernot, create_identity, public_record, signed_tool, verify_trail
from vernot.stamp import StampOutcome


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
    c = Cloud(delay=0.2)

    async def main():
        trail, _ = make(c)
        c.stopped = True
        t0 = time.monotonic()
        trail.call("1", "pay", {})
        assert time.monotonic() - t0 < 0.15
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
