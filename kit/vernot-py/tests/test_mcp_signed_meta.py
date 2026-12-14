# SPDX-License-Identifier: Apache-2.0
"""Spec 6.4: the vernot.* members of a tools/call _meta are signed with the call."""
import json
from datetime import datetime
from pathlib import Path

import pytest
from mcp_types.jsonrpc import JSONRPCRequest

from vernot import Vernot, bqe, create_identity, public_record
from vernot.bindings import META_KEY, bind_tool_call, signed_mcp_meta, tool_call_message
from vernot.jcs import jcs
from vernot.mcp import _State
from vernot.message import iso_ms
from vernot.verify import KeyRecord, ReplayGuard, StaticKeyResolver, VerifyOptions, verify_envelope

VECTORS = Path(__file__).resolve().parents[3] / "test-vectors" / "vernot-mcp-meta.json"


def _signed(meta):
    c, s = create_identity(), create_identity()
    peers = [public_record(c), public_record(s)]
    cv, sv = Vernot(c, peers), Vernot(s, peers)
    import time
    env = cv.sign(tool_call_message("pay", {"amount": 100}, "call_0123456789ab", iso_ms(int(time.time() * 1000)), meta), s.key_id)
    r = sv.verify(env, any_sender=True)
    assert r.verified
    return r.msg


def test_changed_or_swapped_cap_is_refused():
    msg = _signed({"vernot.cap": {"wire": "cap-s1"}, "vernot.session": "s1"})
    ok, b = bind_tool_call({"name": "pay", "arguments": {"amount": 100}, "_meta": {"vernot.cap": {"wire": "cap-s1"}, "vernot.session": "s1"}}, msg)
    assert ok and b == ("pay", {"amount": 100}, {"vernot.cap": {"wire": "cap-s1"}, "vernot.session": "s1"})
    for meta in ({"vernot.cap": {"wire": "cap-s2"}, "vernot.session": "s1"}, {"vernot.session": "s1"}, {}):
        assert bind_tool_call({"name": "pay", "arguments": {"amount": 100}, "_meta": meta}, msg) == (False, "binding_mismatch")


def test_no_vernot_meta_signs_name_and_arguments_only():
    msg = _signed({"progressToken": 1})
    assert msg["content"] == jcs({"name": "pay", "arguments": {"amount": 100}})
    assert bind_tool_call({"name": "pay", "arguments": {"amount": 100}}, msg)[0]
    assert bind_tool_call({"name": "pay", "arguments": {"amount": 100}, "_meta": {"vernot.cap": 1}}, msg) == (False, "binding_mismatch")
    assert signed_mcp_meta({"vernot/envelope": {}, "x": 1}) is None


def test_bindings_match_the_published_vectors():
    v = json.loads(VECTORS.read_text())
    for case in v["bindings"]:
        msg = {"id": "call_0123456789ab", "type": "tool_call", "content": case["signed_content"], "confidence": None,
               "metadata": {}, "timestamp": v["verifier"]["now"], "signature": ""}
        ok, b = bind_tool_call(case["params"], msg)
        assert (("ok" if ok else b) == case["expect"]), case["name"]


def _vector_opts(v, xwing=False):
    now_ms = int(datetime.fromisoformat(v["verifier"]["now"].replace("Z", "+00:00")).timestamp() * 1000)
    now = lambda: now_ms  # noqa: E731
    keys = [KeyRecord(k["key_id"], bytes.fromhex(k["public_key"]), k["algorithm"], "", "", "2026-12-01T00:00:00Z", None, None)
            for k in v["keys"]]
    return VerifyOptions(StaticKeyResolver(keys), ReplayGuard(window_ms=v["verifier"]["window_ms"], max_skew_ms=v["verifier"]["skew_ms"], now=now),
                         recipient_key_ids=v["verifier"]["recipient_key_ids"], accept_broadcast=v["verifier"]["accept_broadcast"], now=now,
                         xwing_keys=[bqe.XWingKey(bytes.fromhex(v["recipient_xwing"]["seed"]))] if xwing else [])


V = json.loads(VECTORS.read_text())


@pytest.mark.parametrize("case", V["calls"], ids=[c["name"] for c in V["calls"]])
def test_calls_match_the_published_vectors(case):
    r = verify_envelope(case["params"]["_meta"][META_KEY], _vector_opts(V))
    assert r.verified, r.reject_reason
    if "signed_content" in case:
        assert r.msg["content"] == case["signed_content"]
    ok, b = bind_tool_call(case["params"], r.msg, r.format)
    assert ("ok" if ok else b) == case["expect"]


@pytest.mark.parametrize("case", V["bqe_calls"], ids=[c["name"] for c in V["bqe_calls"]])
def test_bqe_calls_match_the_published_vectors(case):
    r = verify_envelope(case["params"]["_meta"][META_KEY], _vector_opts(V, xwing=True))
    assert r.verified, r.reject_reason
    assert r.format.startswith("BQE")
    ok, b = bind_tool_call(case["params"], r.msg, r.format)
    assert ("ok" if ok else b) == case["expect"]
    if ok:
        assert b == ("pay", case["expect_arguments"], case["expect_meta"])


def test_bqe_plain_vernot_meta_is_refused_and_the_decrypted_one_returned():
    c, s = create_identity(), create_identity()
    seed = bytes(range(32))
    meta = {"vernot.cap": {"wire": "cap-s1"}, "vernot.session": "s1"}
    ts = iso_ms(int(__import__("time").time() * 1000))
    env = Vernot(c, []).encrypt(tool_call_message("pay", {"amount": 100}, "call_0123456789ab", ts, meta), bqe.XWingKey(seed).public_key)
    sv = Vernot(s, [public_record(c)], xwing_seeds=[seed])
    r = sv.verify(env, any_sender=True)
    assert r.verified and r.format.startswith("BQE")
    plain = {"name": "pay", "arguments": {}, "_meta": {"progressToken": 1, META_KEY: env}}
    assert bind_tool_call(plain, r.msg, "BQE") == (True, ("pay", {"amount": 100}, meta))
    for extra in ({"vernot.session": "s1"}, {"vernot.session": "s2"}, meta):
        assert bind_tool_call({**plain, "_meta": {**plain["_meta"], **extra}}, r.msg, "BQE") == (False, "binding_mismatch")
    assert bind_tool_call({**plain, "arguments": {"amount": 100}}, r.msg, "BQE") == (False, "binding_mismatch")


@pytest.mark.parametrize("bad", [2 ** 53, -(2 ** 53), float("nan"), float("inf"), lambda: 1, object(), {"n": 2 ** 60}, "\ud800"])
def test_tool_call_message_refuses_a_signed_member_that_is_not_ijson(bad):
    with pytest.raises(TypeError, match="I-JSON"):
        tool_call_message("t", {}, "call_0123456789b0", "2026-12-10T06:00:00.000Z", {"vernot.cap": bad})
    # Members outside vernot.* are not signed, so not checked here.
    tool_call_message("t", {}, "call_0123456789b0", "2026-12-10T06:00:00.000Z", {"x": bad})


@pytest.mark.parametrize("meta", ["vernot.cap", ["vernot.cap"], 7])
def test_a_meta_that_is_not_an_object_is_refused(meta):
    with pytest.raises(TypeError, match="JSON object"):
        tool_call_message("t", {}, "call_0123456789b1", "2026-12-10T06:00:00.000Z", meta)
    msg = tool_call_message("t", {}, "call_0123456789b2", "2026-12-10T06:00:00.000Z")
    assert bind_tool_call({"name": "t", "arguments": {}, "_meta": meta}, msg) == (False, "invalid_message")
    for require in (True, False):
        s = create_identity()
        state = _State(Vernot(s, [public_record(s)], require_signed=require), to=None)
        for method in ("tools/call", "resources/read", "tools/list"):
            local, refusal = state.receive(JSONRPCRequest(jsonrpc="2.0", id=1, method=method, params={"name": "t", "uri": "x", "_meta": meta}))
            assert local is None and refusal.error.data == {"vernot": "invalid_message"}



@pytest.mark.parametrize("meta", ["x", ["x"]])
def test_a_result_meta_that_is_not_an_object_is_refused(meta):
    from mcp_types.jsonrpc import JSONRPCResponse
    c, s = create_identity(), create_identity()
    client = _State(Vernot(c, [public_record(c), public_record(s)]), to=s.key_id)
    client.sign_out(JSONRPCRequest(jsonrpc="2.0", id=1, method="tools/call", params={"name": "t", "arguments": {}}))
    out, _ = client.receive(JSONRPCResponse(jsonrpc="2.0", id=1, result={"content": [], "_meta": meta}))
    assert out.error.data == {"vernot": "invalid_message"}
