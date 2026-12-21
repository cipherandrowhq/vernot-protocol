# SPDX-License-Identifier: Apache-2.0
"""VernotLiveKit on real LiveKit tools: signed through LiveKit's own argument preparation and tool context."""
import re
from unittest.mock import MagicMock

import pytest

pytest.importorskip("livekit.agents")
from livekit.agents import Agent, RunContext, ToolError, function_tool
from livekit.agents.llm import ToolContext
from livekit.agents.llm.utils import prepare_function_arguments

from vernot import Trail, Vernot
from vernot.livekit import VernotLiveKit

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v


async def call(tool, args, ctx=None):
    a, kw = prepare_function_arguments(fnc=tool, json_arguments=args, call_ctx=ctx)
    return await tool(*a, **kw)


def run_ctx(call_id="call_1"):
    c = MagicMock(spec=RunContext)
    c.function_call = MagicMock(call_id=call_id)
    return c


async def test_calls_and_results_are_signed_and_schema_is_unchanged():
    vk = VernotLiveKit(json_v(), redactable=False)

    @vk.tool
    async def lookup_balance(ctx: RunContext, acct: str) -> dict:
        """Look up an account balance."""
        return {"balance": 120}

    @function_tool
    async def plain(acct: str) -> dict:
        """Look up an account balance."""
        return {"balance": 120}

    assert lookup_balance.info.name == "lookup_balance" and lookup_balance.info.description == "Look up an account balance."
    assert set(ToolContext([lookup_balance]).parse_function_tools("openai")[0]["function"]["parameters"]["properties"]) == {"acct"}
    assert await call(lookup_balance, '{"acct": "A1"}', run_ctx("c9")) == {"balance": 120}
    vk.close()
    assert_ok(vk.trail.records)
    k = by_kind(vk.trail.records)
    assert k["tool_call"][0]["arguments"] == {"acct": "A1"} and k["tool_result"][0]["output"] == {"balance": 120}
    assert vk.trail.records[-1]["kind"] != "tool_call"


async def test_wrap_existing_tools_including_agent_methods_and_errors():
    vk = VernotLiveKit(json_v())

    class A(Agent):
        def __init__(self):
            super().__init__(instructions="x")
            self.seen = []

        @function_tool
        async def book(self, ctx: RunContext, slot: str) -> str:
            """Book a slot."""
            self.seen.append(slot)
            if slot == "bad":
                raise ToolError("slot taken")
            return "ok"

    a = A()
    (book,) = vk.wrap_all([a.book])
    assert book.info.name == "book"
    assert await call(book, '{"slot": "9am"}', run_ctx()) == "ok"
    with pytest.raises(ToolError):
        await call(book, '{"slot": "bad"}', run_ctx("c2"))
    assert a.seen == ["9am", "bad"]
    vk.close()
    rep = assert_ok(vk.trail.records)
    assert len(by_kind(vk.trail.records)["tool_call"]) == 2 and rep.ok


async def test_default_hides_values_and_redacted_copy_still_verifies():
    from vernot import redact_trail, verify_trail
    vk = VernotLiveKit(json_v())

    @vk.tool
    async def pay(card: str) -> str:
        """Pay."""
        return "paid"

    await call(pay, '{"card": "4242424242424242"}')
    vk.close()
    assert "4242424242424242" not in str([r["envelope"] for r in vk.trail.records])
    assert verify_trail(redact_trail(vk.trail.records), PEERS, require_sealed=True).ok


async def test_before_call_stops_the_tool_and_the_error_is_signed():
    ran = []

    def deny(name, args):
        raise PermissionError("blocked by gateway")

    vk = VernotLiveKit(json_v(), before_call=deny, redactable=False)

    @vk.tool
    async def wire(amount: int) -> str:
        """Wire money."""
        ran.append(amount)
        return "sent"

    with pytest.raises(PermissionError):
        await call(wire, '{"amount": 5}')
    assert ran == []
    vk.close()
    assert_ok(vk.trail.records)
    assert by_kind(vk.trail.records)["tool_result"][0]["isError"] is True


async def test_required_stamping_stops_the_tool():
    ran = []
    vk = VernotLiveKit(trail=Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))

    @vk.tool
    async def lookup(x: int) -> int:
        """Look up."""
        ran.append(x)
        return x

    with pytest.raises(ToolError):
        await call(lookup, '{"x": 1}')
    assert ran == []


async def test_raw_and_sync_tools_and_provider_tools_pass_through():
    vk = VernotLiveKit(json_v(), redactable=False)

    @function_tool(raw_schema={"name": "ping", "description": "Ping", "parameters": {"type": "object", "properties": {"n": {"type": "integer"}}}})
    async def ping(raw_arguments: dict) -> int:
        return raw_arguments["n"] + 1

    @vk.tool
    def double(n: int) -> int:
        """Double."""
        return n * 2

    p = vk.wrap(ping)
    assert await call(p, '{"n": 1}') == 2 and await call(double, '{"n": 4}') == 8
    marker = object()
    assert vk.wrap(marker) is marker
    vk.close()
    assert_ok(vk.trail.records)
    assert by_kind(vk.trail.records)["tool_call"][0]["arguments"] == {"n": 1}


# -- stamp scope: what was said ---------------------------------------------------------------------------

from types import SimpleNamespace

from vernot import Stamper, create_identity, public_record
from vernot.record import verify_record
from _trail_helpers import FakeStampService


def stamped_vk(**kw):
    agent, svc = create_identity(), FakeStampService()
    stamper = Stamper("https://api.test", "test-key", signer_public_key=agent.public_key, mode="inline", post=svc)
    v = Vernot(agent, [public_record(agent)], format="binary")
    return VernotLiveKit(v, stamper=stamper, call_id="room1", **kw), agent, svc


def fake_session():
    class S:
        def __init__(self): self.h = {}
        def on(self, ev, fn): self.h[ev] = fn
    return S()


def item(role, text):
    return SimpleNamespace(item=SimpleNamespace(role=role, text_content=text))


def test_default_scope_keeps_no_words_and_makes_no_bundle():
    vk, _, _ = stamped_vk()
    vk.say("caller", "my card is 4242")
    vk.close()
    assert vk.record is None


def test_conversation_scope_stamps_turns_and_transcript_from_a_session_and_an_edit_fails():
    vk, agent, svc = stamped_vk(stamp_scope="conversation")
    s = fake_session()
    vk.attach(s)
    s.h["conversation_item_added"](item("user", "Is there a setup fee?"))
    s.h["conversation_item_added"](item("assistant", "No, there is no setup fee."))
    s.h["conversation_item_added"](item("system", "ignored"))
    s.h["conversation_item_added"](item("user", ""))
    vk.close()
    rec = vk.record
    assert rec["error"] is None
    assert [i["kind"] for i in rec["bundle"]["manifest"]["items"]] == ["message", "message", "transcript"]
    assert rec["bundle"]["manifest"]["subject"] == "room1"
    assert re.fullmatch(r"Caller: Is there a setup fee\?\nAgent: No, there is no setup fee\.\nsalt:[0-9a-f]{32}", rec["files"]["room1-transcript.txt"])  # salted like the Twilio kit
    assert rec["bundle"]["stamp"]["status"] == "stamped"
    assert verify_record(rec["bundle"], rec["files"], [public_record(agent)]).ok
    edited = {**rec["files"], "room1-turn-002-agent.json": rec["files"]["room1-turn-002-agent.json"].replace("no setup fee", "a $50 fee")}
    assert not verify_record(rec["bundle"], edited, [public_record(agent)]).ok
    assert "setup fee" not in str(rec["bundle"])  # hashes and names only


def test_everything_adds_a_saved_recording_hashed_from_the_file_and_conversation_ignores_it(tmp_path):
    f = tmp_path / "room1.ogg"
    f.write_bytes(bytes(range(200)))
    vk, agent, _ = stamped_vk(stamp_scope="everything")
    vk.say("caller", "hello")
    vk.add_recording(str(f))
    vk.close()
    rec = vk.record
    kinds = [i["kind"] for i in rec["bundle"]["manifest"]["items"]]
    assert kinds == ["message", "transcript", "recording"]
    item_rec = rec["bundle"]["manifest"]["items"][2]
    assert item_rec["name"] == "room1.ogg" and item_rec["size"] == 200
    assert verify_record(rec["bundle"], {**rec["files"], "room1.ogg": {"sha256": item_rec["sha256"], "size": 200}}, [public_record(agent)]).ok
    vk2, _, _ = stamped_vk(stamp_scope="conversation")
    vk2.add_recording(str(f))
    vk2.say("agent", "x")
    vk2.close()
    assert [i["kind"] for i in vk2.record["bundle"]["manifest"]["items"]] == ["message", "transcript"]


def test_a_bad_speaker_or_scope_is_refused_and_a_failed_stamp_is_reported_not_raised():
    vk, _, _ = stamped_vk(stamp_scope="conversation")
    with pytest.raises(TypeError):
        vk.say("robot", "hi")
    with pytest.raises(ValueError):
        VernotLiveKit(json_v(), stamp_scope="nope")
    agent = create_identity()
    bad = Stamper("https://api.test", "test-key", signer_public_key=agent.public_key, mode="inline", post=FakeStampService(status=403))
    vk3 = VernotLiveKit(Vernot(agent, [public_record(agent)], format="binary"), stamper=bad, stamp="best_effort", stamp_scope="conversation")
    vk3.say("caller", "hi")
    vk3.close()
    assert vk3.record["error"] and vk3.record["bundle"] is not None
