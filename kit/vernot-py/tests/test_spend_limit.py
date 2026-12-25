"""The spending limit: a call over it never reaches the tool, the refusal is in the signed trail, and the total survives a restart."""
import importlib.util
import json
import subprocess
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path

import pytest

from vernot import SpendLimit, SpendLimitError, Trail, Vernot, VernotError, create_identity, public_record, sign_approval, signed_tool, verify_trail

ROOT = Path(__file__).resolve().parents[3]
TSX = ROOT / "node_modules/.bin/tsx"
NOON = datetime(2026, 12, 24, 12, tzinfo=timezone.utc).timestamp()


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("VERNOT_HOME", str(tmp_path))
    return tmp_path


def make(**kw):
    return SpendLimit(**{"name": "bot", "tools": {"buy": "price"}, "now": lambda: NOON, **kw})


def why(limit, args, tool="buy"):
    try:
        limit.check(tool, args)
    except SpendLimitError as e:
        assert e.code == "spend_limit"
        return e.reason
    return "ran"


def new_trail(**kw):
    me = create_identity()
    return Trail(Vernot(me, [public_record(me)]), **kw), [public_record(me)]


# ─── counting ─────────────────────────────────────────────────────────────

def test_allows_up_to_the_limit_and_refuses_past_it():
    limit = make(per_call=50, per_day=80, per_month=100)
    assert why(limit, {"price": 50.01}) == "over_call"
    assert why(limit, {"price": 50}) == "ran"
    assert why(limit, {"price": 30.01}) == "over_day"
    assert why(limit, {"price": "30.00"}) == "ran"
    assert limit.status() == {"day": {"spent": 80, "limit": 80, "left": 0}, "month": {"spent": 80, "limit": 100, "left": 20}}
    tomorrow = make(per_day=80, per_month=100, now=lambda: NOON + 86400)
    assert why(tomorrow, {"price": 21}) == "over_month"
    assert why(tomorrow, {"price": 20}) == "ran"
    assert why(make(per_month=100, now=lambda: NOON + 8 * 86400), {"price": 100}) == "ran"


def test_adds_decimals_exactly():
    limit = make(per_day=0.3)
    assert [why(limit, {"price": p}) for p in (0.1, "0.1", Decimal("0.1"), 1e-7)] == ["ran", "ran", "ran", "over_day"]


@pytest.mark.parametrize("price", [None, "$5", "5 ", "1e1", "-1", -1, float("nan"), float("inf"), True, [5], {"v": 5}, 2e9, "", "5\n", "٥"])
def test_refuses_an_amount_it_cannot_read(price):
    assert why(make(per_call=50), {"price": price}) == "amount_unreadable"


def test_amount_from_a_path_or_a_function():
    limit = make(per_call=50, tools={"buy": "order.total", "bulk": lambda a: a["qty"] * a["each"]})
    assert why(limit, {"order": {"total": 51}}) == "over_call"
    assert why(limit, {"qty": 3, "each": 17}, "bulk") == "over_call"
    assert why(limit, {}, "bulk") == "amount_unreadable"
    assert [why(limit, a) for a in ({}, None, "5", {"order": 5})] == ["amount_unreadable"] * 4


@pytest.mark.parametrize("kw,text", [({}, "set per_call"), ({"per_day": 5, "name": None}, "need a name"), ({"per_day": 5, "name": "../x"}, "name takes"),
                                     ({"per_call": float("nan")}, "per_call"), ({"per_call": "5"}, "per_call"), ({"per_call": 5, "tools": {}}, "name the tools"),
                                     ({"perday": 5}, "perday")])
def test_refuses_options_that_would_leave_no_limit(kw, text):
    with pytest.raises(TypeError, match=text):
        make(**kw)


def test_other_tools_pass_with_one_warning_when_they_look_like_they_spend():
    limit = make(per_call=1)
    with pytest.warns(UserWarning, match='buy_now has "amount" but no limit') as said:
        assert [why(limit, {"amount": 900}, "buy_now"), why(limit, {"amount": 900}, "buy_now"), why(limit, {"q": 1}, "look")] == ["ran"] * 3
    assert len(said) == 1


# ─── the saved total ──────────────────────────────────────────────────────

def test_total_survives_a_restart_and_is_private(home):
    make(per_day=100).check("buy", {"price": 60, "card": "4242"})
    assert why(make(per_day=100), {"price": 60}) == "over_day"
    f = home / "spend" / "bot-2026-12.jsonl"
    lines = [json.loads(x) for x in f.read_text().splitlines()]
    assert [(x["at"], x["tool"], x["amount"], len(x)) for x in lines] == [("2026-12-24T12:00:00.000Z", "buy", 60, 4)]
    if sys.platform != "win32":
        assert f.stat().st_mode & 0o777 == 0o600


def test_refuses_when_the_file_is_damaged_or_cannot_be_used(home):
    limit, f = make(per_day=100), home / "spend" / "bot-2026-12.jsonl"
    f.parent.mkdir()
    for text in ('{"id":"x","at":"2026-12-24T12:00:00.000Z","amount":-50}\n', "nonsense\n", "5\n", "\xff\n"):
        f.write_bytes(text.encode("latin-1"))
        assert why(limit, {"price": 1}) == "state_unreadable"
    f.unlink()
    f.mkdir()
    assert why(limit, {"price": 1}) == "state_unreadable"


def test_memory_writes_nothing(home):
    limit = make(per_day=10, memory=True)
    assert [why(limit, {"price": 10}), why(limit, {"price": 1})] == ["ran", "over_day"]
    assert list(home.iterdir()) == []


def test_holds_across_processes_that_spend_at_the_same_moment():
    code = ("from vernot import SpendLimit, SpendLimitError\nl=SpendLimit(name='race',tools={'buy':'price'},per_month=50)\nok=0\n"
            "for _ in range(40):\n try:\n  l.check('buy',{'price':1}); ok+=1\n except SpendLimitError as e:\n  assert e.reason=='over_month', e\nprint(ok)")
    runs = [subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE) for _ in range(4)]
    total = sum(int(r.communicate()[0]) for r in runs)
    assert 30 < total <= 50


@pytest.mark.skipif(not TSX.exists(), reason="needs the TypeScript checkout (npm ci)")
def test_typescript_and_python_share_one_total(home):
    def ts(price):
        code = ("import {spendLimit} from './src/vernot/spendLimit'; const l=spendLimit({name:'bot',tools:{buy:'price'},perDay:50});"
                f"let r='ran'; try {{ l.check('buy',{{price:{price}}}) }} catch (e:any) {{ r=e.reason+': '+e.message }} console.log(r)")
        return subprocess.run([str(TSX), "-e", code], cwd=ROOT, capture_output=True, text=True, timeout=60).stdout.strip()
    py = make(per_day=50, now=time.time)
    assert ts(20) == "ran" and why(py, {"price": 20}) == "ran"
    with pytest.raises(SpendLimitError) as e:
        py.check("buy", {"price": 10.01})
    assert ts(10.01) == f"over_day: {e.value}"
    assert ts(10) == "ran" and py.status()["day"] == {"spent": 50, "limit": 50, "left": 0}


# ─── your own functions ───────────────────────────────────────────────────

async def test_tool_decorator_needs_no_trail_and_counts_defaults():
    limit, ran = make(per_call=50), []

    @limit.tool
    def buy(item, price=60):
        ran.append(item)
        return price

    with pytest.raises(SpendLimitError, match="buy for 60 is over the limit of 50 for one call. The call did not run."):
        buy("beans")
    assert buy("beans", 18) == 18 and buy.__name__ == "buy"

    @limit.tool(name="buy")
    async def abuy(price):
        return price
    with pytest.raises(SpendLimitError):
        await abuy(51)
    assert await abuy(50) == 50 and ran == ["beans"]
    with pytest.raises(TypeError, match="byu is not in tools"):
        limit.tool(lambda: 1, name="byu")


# ─── in a trail ───────────────────────────────────────────────────────────

def test_trail_signs_the_refusal_and_still_verifies():
    trail, peers = new_trail(limit=make(per_call=50))
    ran = []

    @signed_tool(trail=trail)
    def buy(price=60):
        ran.append(price)

    buy(18)
    with pytest.raises(SpendLimitError):
        buy()
    with pytest.raises(SpendLimitError):
        trail.call("c3", "buy", {"price": 70})
    trail.result("c3", "a framework reporting the refusal again")
    trail.seal()
    assert ran == [18]
    assert [r["kind"] for r in trail.records] == ["tool_call", "tool_result"] * 3 + ["task_result"]
    rep = verify_trail(trail.records, peers, require_sealed=True)
    assert rep.ok and not rep.unanswered_calls


def test_a_denied_call_gives_its_amount_back():
    limit, boss = make(per_day=100), create_identity()
    trail, _ = new_trail(limit=limit)
    call = trail.call("c1", "buy", {"price": 90})
    assert limit.status()["day"]["spent"] == 90
    trail.approval("c1", sign_approval(boss, decision="denied", target=call["wire_sha256"], agent=trail.v.identity.key_id, action="mcp:tool:buy", trail=trail.trail_id))
    assert limit.status()["day"]["spent"] == 0


def test_a_denied_call_cannot_be_approved_later():
    boss = create_identity()
    trail, _ = new_trail(limit=make(per_day=100))
    call = trail.call("c1", "buy", {"price": 90})

    def say(decision):
        return sign_approval(boss, decision=decision, target=call["wire_sha256"], agent=trail.v.identity.key_id, action="mcp:tool:buy", trail=trail.trail_id)
    trail.approval("c1", say("denied"))
    with pytest.raises(VernotError, match="already denied"):
        trail.approval("c1", say("approved"))


def test_a_denied_call_stays_denied_after_a_resume():
    boss, limit = create_identity(), make(per_day=100)
    trail, _ = new_trail(limit=limit)
    call = trail.call("c1", "buy", {"price": 90})

    def say(decision):
        return sign_approval(boss, decision=decision, target=call["wire_sha256"], agent=trail.v.identity.key_id, action="mcp:tool:buy", trail=trail.trail_id)
    trail.approval("c1", say("denied"))
    again = Trail.resume(trail.v, trail.records, limit=limit)
    with pytest.raises(VernotError, match="already denied"):
        again.approval(again.open_calls[0], say("approved"))


def test_a_denial_after_an_approval_keeps_the_amount():
    boss, limit = create_identity(), make(per_day=100)
    trail, _ = new_trail(limit=limit)
    call = trail.call("c1", "buy", {"price": 90})
    for decision in ("approved", "denied"):
        trail.approval("c1", sign_approval(boss, decision=decision, target=call["wire_sha256"], agent=trail.v.identity.key_id, action="mcp:tool:buy", trail=trail.trail_id))
    assert limit.status()["day"]["spent"] == 90


def test_a_call_that_cannot_be_signed_does_not_run():
    trail, _ = new_trail(limit=make(per_call=50))
    with pytest.raises(VernotError, match="call_not_signed"):  # frameworks stop on a VernotError only
        trail.call("c1", "buy", {"price": 60, "order": 2**60})
    with pytest.raises(VernotError, match="call_not_signed"):
        trail.call("c2", "buy", {"price": 60, "z": float("inf")})


def test_a_refusal_that_cannot_be_recorded_is_still_a_refusal(monkeypatch):
    trail, _ = new_trail(limit=make(per_call=50))
    monkeypatch.setattr(trail, "result", lambda *a, **kw: 1 / 0)
    with pytest.raises(SpendLimitError):
        trail.call("c1", "buy", {"price": 60})
    monkeypatch.undo()
    trail.result("c1", "a framework reporting the refusal again")
    assert [r["kind"] for r in trail.records] == ["tool_call"]


def test_defaults_count_but_are_not_signed():
    trail, _ = new_trail(limit=make(per_call=50))

    @signed_tool(trail=trail)
    def buy(item, price=60, key="secret"):
        never()

    @signed_tool(trail=trail)
    def search(q, most=float("inf")):
        return q
    with pytest.raises(SpendLimitError, match=OVER):
        buy("beans")
    assert "secret" not in json.dumps(trail.records)
    assert search("beans") == "beans"


def test_finds_the_amount_in_lists_and_objects_and_the_tool_behind_its_mcp_server():
    @dataclass
    class Order:
        total: float
    assert why(make(per_call=50, tools={"buy": "items.0.price"}), {"items": [{"price": 60}]}) == "over_call"
    assert why(make(per_call=50, tools={"buy": "order.total"}), {"order": Order(60)}) == "over_call"
    assert why(make(per_call=50, tools={"buy": "items.x"}), {"items": [1]}) == "amount_unreadable"
    assert why(make(per_call=50), {"price": Decimal("NaN")}) == "amount_unreadable"
    assert why(make(per_call=50), {"price": 60}, "mcp__shop__buy") == "over_call"
    assert why(make(per_call=50), {"price": 60}, "rebuy") == "ran"


# ─── wrappers: the tool does not run and the model reads why ──────────────

OVER = "over the limit of 50"


def never(*a, **kw):
    raise AssertionError("the tool ran")


def test_claude_loop():
    m = pytest.importorskip("vernot.anthropic")
    trail, _ = new_trail(limit=make(per_call=50))
    out = m.run_claude_tool_use(trail, {"type": "tool_use", "id": "t1", "name": "buy", "input": {"price": 60}}, never)
    assert out["is_error"] and OVER in out["content"]


def test_grok_loop():
    from vernot.xai import VernotGrokVoice, run_grok_tool_calls
    trail, _ = new_trail(limit=make(per_call=50))
    calls = [{"id": i, "type": "function", "function": {"name": n, "arguments": a}} for i, n, a in (("g1", "buy", '{"price":60}'), ("g2", "look", "{}"))]
    out = run_grok_tool_calls(trail, {"tool_calls": calls}, {"buy": never, "look": lambda a: "seen"})
    assert OVER in out[0]["content"] and out[1]["content"] == "seen"
    said = VernotGrokVoice(trail, {"buy": never}).handle({"type": "response.function_call_arguments.done", "call_id": "v1", "name": "buy", "arguments": '{"price":60}'})
    assert OVER in said[0]["item"]["output"]


def test_gemini_loop():
    pytest.importorskip("google.genai")
    from vernot.gemini import run_gemini_function_calls
    trail, _ = new_trail(limit=make(per_call=50))
    parts = run_gemini_function_calls([{"id": "m1", "name": "buy", "args": {"price": 60}}], {"buy": never}, trail)
    assert OVER in parts[0].function_response.response["error"]


async def test_claude_agent_sdk_and_adk():
    from vernot.claude_agent_sdk import VernotClaudeHooks
    trail, _ = new_trail(limit=make(per_call=50))
    out = await VernotClaudeHooks(trail=trail).pre_tool_use({"hook_event_name": "PreToolUse", "tool_name": "buy", "tool_input": {"price": 60}}, "u1", None)
    assert out["hookSpecificOutput"]["permissionDecision"] == "deny" and OVER in out["hookSpecificOutput"]["permissionDecisionReason"]
    out = await VernotClaudeHooks(trail=trail).pre_tool_use({"hook_event_name": "PreToolUse", "tool_name": "mcp__shop__buy", "tool_input": {"price": 5, "n": 2**60}}, "u2", None)
    assert out["hookSpecificOutput"]["permissionDecision"] == "deny"
    pytest.importorskip("google.adk")
    from types import SimpleNamespace as NS
    from vernot.adk import VernotAdkPlugin
    ans = await VernotAdkPlugin(trail=trail).before_tool_callback(tool=NS(name="buy"), tool_args={"price": 60}, tool_context=NS(function_call_id="a1"))
    assert OVER in ans["error"]


def test_twilio_line():
    from vernot.twilio import VernotLine
    call = VernotLine(create_identity(), create_identity()).call({"type": "setup", "callSid": "CA1", "from": "+15550100"})
    limit = make(per_call=50)
    out = call.tool("buy", limit.tool(never, name="buy"))({"price": 60})
    assert out.status == "error" and OVER in out.error
    assert call.tool("buy", limit.tool(lambda p: p["price"], name="buy"))({"price": 50}).result == 50


def test_crewai():
    pytest.importorskip("crewai")
    from types import SimpleNamespace as NS
    from vernot.crewai import VernotCrewHooks
    trail, _ = new_trail(limit=make(per_call=50))
    h, args = VernotCrewHooks(trail=trail), {"price": 60}
    assert h.before_tool_call(NS(tool_name="buy", tool_input=args)) is False
    assert OVER in h.after_tool_call(NS(tool_name="buy", tool_input=args, tool_result="Tool execution blocked by hook. Tool: buy"))
    assert [r["kind"] for r in trail.records] == ["tool_call", "tool_result"]


async def test_pydantic_ai_counts_an_approved_call_once():
    pytest.importorskip("pydantic_ai")
    from pydantic_ai import Agent, ApprovalRequired, DeferredToolRequests, DeferredToolResults, RunContext
    from pydantic_ai.models.test import TestModel
    from vernot.pydantic_ai import VernotCapability
    limit, ran = make(per_day=100), []
    trail, _ = new_trail(limit=limit)
    a = Agent(TestModel(custom_output_text="ok"), capabilities=[VernotCapability(trail=trail)], output_type=[str, DeferredToolRequests])

    @a.tool
    def buy(ctx: RunContext, price: int = 60) -> str:
        if not ctx.tool_call_approved:
            raise ApprovalRequired
        ran.append(price)
        return "bought"
    limit._tools["buy"] = lambda args: 60
    first = await a.run("go")
    assert limit.status()["day"]["spent"] == 0
    await a.run(message_history=first.all_messages(), deferred_tool_results=DeferredToolResults(approvals={c.tool_call_id: True for c in first.output.approvals}))
    assert len(ran) == 1 and limit.status()["day"]["spent"] == 60


@pytest.mark.parametrize("confirmed,spent", [(True, 60), (False, 0)])
async def test_adk_counts_a_confirmed_call_once(confirmed, spent):
    pytest.importorskip("google.adk")
    from google.adk.agents import LlmAgent
    from google.adk.models import BaseLlm, LlmResponse
    from google.adk.runners import InMemoryRunner
    from google.adk.tools import FunctionTool
    from google.genai import types
    from vernot.adk import VernotAdkPlugin
    limit, ran = make(per_day=100), []
    trail, _ = new_trail(limit=limit)

    class Llm(BaseLlm):
        async def generate_content_async(self, req, stream=False):
            last = req.contents[-1].parts[-1]
            part = types.Part(text="done") if last.function_response else types.Part(function_call=types.FunctionCall(name="buy", args={"price": 60}))
            yield LlmResponse(content=types.Content(role="model", parts=[part]))

    def buy(price: int) -> str:
        """Buys."""
        ran.append(price)
        return "bought"
    r = InMemoryRunner(agent=LlmAgent(name="a", model=Llm(model="fake"), tools=[FunctionTool(buy, require_confirmation=True)]),
                       app_name="t", plugins=[VernotAdkPlugin(trail=trail)])
    s = await r.session_service.create_session(app_name="t", user_id="u")

    async def say(part):
        return [e async for e in r.run_async(user_id="u", session_id=s.id, new_message=types.Content(role="user", parts=[part]))]
    ask = [c for e in await say(types.Part(text="go")) for c in e.get_function_calls() if c.name == "adk_request_confirmation"]
    assert limit.status()["day"]["spent"] == 0
    await say(types.Part(function_response=types.FunctionResponse(id=ask[0].id, name=ask[0].name, response={"confirmed": confirmed})))
    assert ran == [60] * confirmed and limit.status()["day"]["spent"] == spent


async def test_adk_gives_the_amount_back_while_someone_signs_in():
    pytest.importorskip("google.adk")
    from types import SimpleNamespace as NS
    from vernot.adk import VernotAdkPlugin
    limit = make(per_day=100)
    trail, _ = new_trail(limit=limit)
    p, ctx = VernotAdkPlugin(trail=trail), NS(function_call_id="a1", actions=NS(requested_auth_configs={"a1": {}}))
    await p.before_tool_callback(tool=NS(name="buy"), tool_args={"price": 60}, tool_context=ctx)
    await p.after_tool_callback(tool=NS(name="buy"), tool_args={"price": 60}, tool_context=ctx, result="Pending User Authorization.")
    assert limit.status()["day"]["spent"] == 0


async def test_pydantic_ai_and_livekit_read_an_amount_inside_a_model():
    pydantic = pytest.importorskip("pydantic")
    Order = pydantic.create_model("Order", price=(float, 60))
    limit = make(per_call=50, tools={"buy": "order.price"})
    if importlib.util.find_spec("pydantic_ai"):
        from types import SimpleNamespace as NS
        from pydantic_ai import ModelRetry
        from vernot.pydantic_ai import VernotCapability
        with pytest.raises(ModelRetry, match=OVER):
            await VernotCapability(trail=new_trail(limit=limit)[0]).wrap_tool_execute(
                None, call=NS(tool_call_id="t", tool_name="buy"), tool_def=None, args={"order": Order()}, handler=never)
    if importlib.util.find_spec("livekit"):
        from livekit.agents import ToolError
        from vernot.livekit import VernotLiveKit

        async def buy(order: Order) -> str:
            never()
        with pytest.raises(ToolError, match=OVER):
            await VernotLiveKit(trail=new_trail(limit=limit)[0])._signed("buy", buy, False)(order=Order())


async def test_semantic_kernel_finds_the_plain_function_name():
    pytest.importorskip("semantic_kernel")
    from semantic_kernel import Kernel
    from semantic_kernel.functions import kernel_function
    from vernot.semantic_kernel import VernotKernelFilter

    class Shop:
        @kernel_function
        def buy(self, price: float) -> str:
            never()
    for listed in ("buy", "shop-buy"):
        trail, _ = new_trail(limit=make(per_call=50, tools={listed: "price"}))
        k = Kernel()
        k.add_plugin(Shop(), "shop")
        VernotKernelFilter(trail=trail).register(k)
        with pytest.raises(Exception) as e:
            await k.invoke(plugin_name="shop", function_name="buy", price=60)
        assert OVER in repr(e.value) + repr(e.value.__cause__) + repr(e.value.__context__)


async def test_strands_counts_an_interrupted_call_once():
    pytest.importorskip("strands")
    from types import SimpleNamespace as NS
    from strands.types._events import ToolInterruptEvent
    from vernot import strands as vs
    limit = make(per_day=100)
    trail, _ = new_trail(limit=limit)

    class Inner:
        async def stream(self, tool_use, state, **kw):
            yield ToolInterruptEvent(tool_use, [])
    t = [c for c in vars(vs).values() if isinstance(c, type) and c.__module__ == vs.__name__ and hasattr(c, "stream")][0]
    s = t(NS(tool_name="buy", tool_spec={}, tool_type="function", stream=Inner().stream), vs.VernotStrandsHooks(trail=trail))
    async for _x in s.stream({"toolUseId": "u1", "name": "buy", "input": {"price": 60}}, {}):
        pass
    assert limit.status()["day"]["spent"] == 0


def test_langchain_tool_does_not_run():
    pytest.importorskip("langchain_core")
    from langchain_core.tools import tool
    from vernot.langchain import VernotCallbackHandler
    trail, _ = new_trail(limit=make(per_call=50))
    buy = tool(_named_buy)
    with pytest.raises(SpendLimitError, match=OVER):
        buy.invoke({"price": 60}, config={"callbacks": [VernotCallbackHandler(trail=trail)]})


def _named_buy(price: float) -> str:
    """Buys."""
    return never()


_named_buy.__name__ = "buy"


async def test_wrappers_that_cannot_stop_a_tool_say_so():
    from vernot.autogen import vernot_stream
    from vernot.letta import VernotLetta
    trail, _ = new_trail(limit=make(per_call=50))

    async def nothing():
        yield 1
    with pytest.raises(TypeError, match="limit.tool"):
        async for _x in vernot_stream(nothing(), trail):
            pass
    with pytest.raises(TypeError, match="limit.tool"):
        VernotLetta(trail)
    pytest.importorskip("litellm")
    from vernot.litellm import VernotLogger
    with pytest.raises(TypeError, match="limit.tool"):
        VernotLogger(trail=trail)
