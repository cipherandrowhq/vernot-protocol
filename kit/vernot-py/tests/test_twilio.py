# SPDX-License-Identifier: Apache-2.0
"""vernot.twilio: signed call records for Twilio voice agents. Mirrors kit/vernot-twilio/test/line.spec.ts."""
import asyncio
import json

import pytest

from vernot import Vernot, create_identity, public_record, verify_trail
from vernot.stamp import Stamper
from vernot.twilio import (VernotLine, MemoryRecordStore, active_call, caller_number, cloud_stamper, is_relay_setup,
                           record_route, with_call)
from _trail_helpers import FakeStampService

SETUP = {"type": "setup", "callSid": "CA123", "direction": "inbound", "from": "+14155550123", "to": "+14155550000"}


def line(**kw):
    return VernotLine(create_identity(), create_identity(), **kw)


def test_relay_setup_helpers():
    assert is_relay_setup(SETUP) and not is_relay_setup({"type": "prompt"}) and not is_relay_setup(None)
    assert caller_number(SETUP) == "+14155550123"
    assert caller_number({**SETUP, "direction": "outbound"}) == "+14155550000"


def test_signs_an_ungated_tool_and_the_sealed_trail_verifies():
    call = line().call(SETUP)
    hours = call.tool("lookup_hours", lambda p: {"open": p["day"] != "sun"})
    out = hours({"day": "mon"})
    assert (out.status, out.result) == ("done", {"open": True})
    closed = call.close()
    assert closed.report.ok, closed.report.problems
    assert [r["kind"] for r in closed.shareable][:2] == ["tool_call", "tool_result"]


def test_holds_a_gated_tool_until_confirm_then_records_approval_before_result():
    call, ran = line().call(SETUP), []
    pay = call.tool("transfer_funds", lambda p: ran.append(1) or {"ref": "TX-1", "amount": p["amount"]}, approval=True)
    assert pay({"amount": 40}).status == "needs_confirmation" and ran == []
    assert call.confirm().status == "done" and ran == [1]
    assert call.close().report.ok
    assert [r["kind"] for r in call.trail.records][:3] == ["tool_call", "approval_granted", "tool_result"]


def test_never_runs_a_gated_tool_without_confirmation_and_the_check_fails_if_it_did():
    l = line()
    call = l.call(SETUP)
    call.tool("transfer_funds", lambda p: "x", approval=True)({})
    call.deny()
    assert call.confirm().error == "nothing_pending"
    rogue = l.call(SETUP)  # a forged trail where the gated tool ran with no approval
    rogue.trail.call("k", "transfer_funds", {})
    rogue.trail.result("k", "ok")
    rogue.trail.seal()
    bad = verify_trail(rogue.trail.records, l.peers, require_sealed=True,
                       approvals={"approvers": [l.approver.key_id], "require": ["transfer_funds"]})
    assert not bad.ok


def test_tool_errors_are_recorded_as_error_results():
    call = line().call(SETUP)

    def boom(p):
        raise RuntimeError("nope")
    out = call.tool("boom", boom)({})
    assert (out.status, out.error) == ("error", "nope")
    assert call.close().report.ok


def test_no_phone_number_or_tool_values_in_the_shareable_copy():
    call = line().call(SETUP)
    call.tool("pay", lambda p: {"paid": p["payee"]})({"payee": "98765"})
    text = json.dumps(call.close().shareable)
    assert "98765" not in text and "4155550123" not in text
    assert call.principal.startswith("caller:") and len(call.principal) == 7 + 12


def test_caller_label_is_keyed():
    a, b = line(principal_secret="one"), line(principal_secret="two")
    assert a.label("+1415") == a.label("+1415") != b.label("+1415")


def test_async_tools_and_async_confirm():
    call = line().call(SETUP)

    async def go():
        async def lookup(p):
            return {"n": p["n"] + 1}
        out = await call.tool("lookup", lookup)({"n": 1})
        assert out.result == {"n": 2}
        pay = call.tool("pay", lookup, approval=True)
        assert (await pay({"n": 5})).status == "needs_confirmation"
        with pytest.raises(TypeError):
            call.confirm()
        assert (await call.confirm_async()).result == {"n": 6}
    asyncio.run(go())
    assert call.close().report.ok


def test_with_call_finds_the_active_call():
    call = line().call(SETUP)
    with pytest.raises(RuntimeError):
        active_call()
    with with_call(call):
        assert active_call() is call
    with pytest.raises(RuntimeError):
        active_call()


def test_stamping_is_blind_and_records_are_stamped():
    svc = FakeStampService()
    agent = create_identity()
    l = VernotLine(agent, create_identity(),
                   stamper=Stamper("https://x.test", "test-key", post=svc, signer_public_key=agent.public_key, mode="inline"))
    call = l.call(SETUP)
    call.tool("lookup", lambda p: 1)({"a": 1})
    closed = call.close()
    assert closed.report.ok and svc.wires
    assert {r["stamp"]["status"] for r in closed.shareable} == {"stamped"}


def test_cloud_stamper_without_key_says_so():
    s, note = cloud_stamper(create_identity(), "bot", env={})
    assert s is None and "not stamped" in note


def test_record_page_and_json_route():
    l = line(public_url="https://voice.example.com/")
    call = l.call(SETUP)
    call.tool("lookup", lambda p: 1)({"a": "<script>"})
    closed = call.close()
    assert closed.url == f"https://voice.example.com/r/{closed.id}"
    st, typ, body, _ = record_route(l.store, f"/r/{closed.id}")
    assert st == 200 and typ == "text/html" and "Verified" in body and "<script>" not in body
    st, typ, body, hdr = record_route(l.store, f"/r/{closed.id}.json")
    d = json.loads(body)
    assert st == 200 and d["head"] == closed.report.head and d["keys"]
    assert verify_trail(d["records"], [public_record(l.agent), public_record(l.approver)]).ok
    assert record_route(l.store, "/r/" + "0" * 24)[0] == 404 and record_route(l.store, "/other") is None
    # an edited copy fails
    edited = json.loads(body)["records"]
    edited[0]["wire_sha256"] = "0" * 64
    assert not verify_trail(edited, l.peers).ok
