# SPDX-License-Identifier: Apache-2.0
"""with_vernot state under faults: a reply nobody is waiting for never reaches the caller unverified."""
from mcp_types.jsonrpc import JSONRPCNotification, JSONRPCRequest, JSONRPCResponse

from vernot import Vernot, create_identity, public_record
from vernot.mcp import _State


def pair():
    c, s = create_identity(), create_identity()
    peers = [public_record(c), public_record(s)]
    client = _State(Vernot(identity=c, peers=peers), to=s.key_id)
    server = _State(Vernot(identity=s, peers=peers), to=None)
    return client, server


def signed_reply(client, server, rpc_id):
    call = client.sign_out(JSONRPCRequest(jsonrpc="2.0", id=rpc_id, method="tools/call", params={"name": "quote", "arguments": {"lane": "CHI-DAL"}}))
    local, refusal = server.receive(call)
    assert refusal is None
    return server.sign_out(JSONRPCResponse(jsonrpc="2.0", id=rpc_id, result={"content": [{"type": "text", "text": "rate 2.15"}]}))


def is_result(m):
    return isinstance(m, JSONRPCResponse)


def test_same_signed_reply_twice_reaches_caller_once():
    client, server = pair()
    r = signed_reply(client, server, 1)
    first, _ = client.receive(r)
    second, _ = client.receive(r)
    assert is_result(first)
    assert second is None


def test_forged_second_reply_is_dropped():
    client, server = pair()
    client.receive(signed_reply(client, server, 1))
    forged, _ = client.receive(JSONRPCResponse(jsonrpc="2.0", id=1, result={"content": [{"type": "text", "text": "rate 0.01"}]}))
    assert forged is None


def test_reply_to_unknown_id_is_dropped():
    client, _ = pair()
    out, _ = client.receive(JSONRPCResponse(jsonrpc="2.0", id=99, result={"content": [{"type": "text", "text": "rate 0.01"}]}))
    assert out is None


def test_late_reply_after_cancel_is_dropped():
    client, server = pair()
    r = signed_reply(client, server, 1)
    client.sign_out(JSONRPCNotification(jsonrpc="2.0", method="notifications/cancelled", params={"requestId": 1, "reason": "timeout"}))
    out, _ = client.receive(r)
    assert out is None


# Parity with the TypeScript fault suite (src/vernot/__tests__/mcpFaults.spec.ts).
import base64
import copy
import os

import pytest
from mcp_types.jsonrpc import JSONRPCError

from vernot.bindings import ERROR_CODE, META_KEY


def call_req(client, rpc_id, args=None):
    return client.sign_out(JSONRPCRequest(jsonrpc="2.0", id=rpc_id, method="tools/call", params={"name": "quote", "arguments": args or {"lane": "CHI-DAL"}}))


def refused(m, reason=None):
    return isinstance(m, JSONRPCError) and m.error.code == ERROR_CODE and (reason is None or m.error.message == f"vernot: {reason}")


def _flip(w):
    b = bytearray(base64.urlsafe_b64decode(w + "=" * (-len(w) % 4)))
    b[-5] ^= 1
    return base64.urlsafe_b64encode(bytes(b)).rstrip(b"=").decode()


def bad_envelopes(real):
    w = str(real.get("wire", ""))
    rnd = base64.urlsafe_b64encode(os.urandom(400)).rstrip(b"=").decode()
    return [
        ("null", None), ("a number", 42), ("a string", "not an envelope"), ("an array", [1, 2, 3]), ("an empty object", {}),
        ("random bytes", {**real, "wire": rnd}), ("truncated wire", {**real, "wire": w[: len(w) // 2]}),
        ("one flipped byte", {**real, "wire": _flip(w)}), ("non-base64 wire", {**real, "wire": "%%%%not*base64%%%%"}),
        ("empty wire", {**real, "wire": ""}), ("wrong key_id hint", {**real, "key_id": "k_" + "0" * 32}), ("unknown version", {**real, "vernot": 2}),
    ]


def with_result_env(m, env):
    return JSONRPCResponse(jsonrpc="2.0", id=m.id, result={**m.result, "_meta": {META_KEY: env}})


def with_call_env(m, env):
    return JSONRPCRequest(jsonrpc="2.0", id=m.id, method=m.method, params={**m.params, "_meta": {META_KEY: env}})


def test_every_malformed_result_envelope_is_refused():
    client, server = pair()
    real = signed_reply(client, server, 1).result["_meta"][META_KEY]
    client.receive(signed_reply(client, server, 2))  # settle a normal call first
    for i, (label, env) in enumerate(bad_envelopes(real)):
        rid = 100 + i
        out, back = client.receive(with_result_env(signed_reply(client, server, rid), env))
        assert back is None, label
        assert refused(out), f"{label}: {out}"


def test_every_malformed_call_envelope_is_refused_and_the_tool_never_runs():
    client, server = pair()
    real = call_req(client, 1).params["_meta"][META_KEY]
    for i, (label, env) in enumerate(bad_envelopes(real)):
        rid = 200 + i
        local, back = server.receive(with_call_env(call_req(client, rid), env))
        assert local is None, label
        assert refused(back), f"{label}: {back}"
        assert rid not in server.incoming


def test_protocol_error_passes_through_as_an_error():
    client, _ = pair()
    call_req(client, 1)
    out, _ = client.receive(JSONRPCError(jsonrpc="2.0", id=1, error={"code": -32603, "message": "boom"}))
    assert isinstance(out, JSONRPCError) and out.error.code == -32603


def test_tampered_first_answer_is_refused_and_a_later_good_one_is_dropped():
    client, server = pair()
    good = signed_reply(client, server, 1)
    forged = copy.deepcopy(good.result)
    forged["content"][0]["text"] = "rate changed to $9.99"
    first, _ = client.receive(JSONRPCResponse(jsonrpc="2.0", id=1, result=forged))
    assert refused(first, "binding_mismatch")
    later, _ = client.receive(good)
    assert later is None


def test_valid_signed_answer_replayed_onto_another_call_is_refused():
    client, server = pair()
    first = signed_reply(client, server, 1)
    assert isinstance(client.receive(first)[0], JSONRPCResponse)
    signed_reply(client, server, 2)  # call 2 goes out; the peer answers it with call 1's result
    out, _ = client.receive(JSONRPCResponse(jsonrpc="2.0", id=2, result=first.result))
    assert refused(out)


def test_replayed_tool_call_is_refused_so_the_tool_runs_once():
    client, server = pair()
    req = call_req(client, 1)
    local, back = server.receive(req)
    assert local is not None and back is None
    again, back2 = server.receive(JSONRPCRequest(jsonrpc="2.0", id=99, method=req.method, params=req.params))
    assert again is None and refused(back2)


def test_later_calls_work_after_faults():
    client, server = pair()
    client.receive(JSONRPCResponse(jsonrpc="2.0", id=7, result={"content": []}))  # stray reply
    call_req(client, 8)  # a call that is never answered (lost reply)
    out, _ = client.receive(signed_reply(client, server, 9))
    assert isinstance(out, JSONRPCResponse) and out.result["content"][0]["text"] == "rate 2.15"


@pytest.mark.parametrize("fmt", ["json"])
def test_duplicate_dropped_in_readable_json_format(fmt):
    c, s = create_identity(), create_identity()
    peers = [public_record(c), public_record(s)]
    client = _State(Vernot(identity=c, peers=peers, format=fmt), to=s.key_id)
    server = _State(Vernot(identity=s, peers=peers, format=fmt), to=None)
    r = signed_reply(client, server, 1)
    first, _ = client.receive(r)
    assert isinstance(first, JSONRPCResponse)
    forged, _ = client.receive(JSONRPCResponse(jsonrpc="2.0", id=1, result={"content": [{"type": "text", "text": "x"}]}))
    assert forged is None
