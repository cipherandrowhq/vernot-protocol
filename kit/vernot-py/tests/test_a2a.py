# SPDX-License-Identifier: Apache-2.0
"""VernotA2ATransport (client) and VernotA2AMiddleware (server) over a real HTTP stack (httpx + ASGI)."""
import json

import httpx
import pytest

from vernot import Vernot, create_identity, public_record
from vernot.a2a import VernotA2AMiddleware, VernotA2ATransport
from vernot.bindings import META_KEY

URL = "http://agent.test/"


def agent_app(seen, events=None, edit=None):
    """A minimal A2A JSON-RPC agent (0.3 result kinds, 1.0 messages and parts): message/send answers with a Task, message/stream with SSE."""

    async def app(scope, receive, send):
        body = b""
        while True:
            ev = await receive()
            body += ev.get("body", b"")
            if not ev.get("more_body"):
                break
        req = json.loads(body)
        m = req["params"]["message"]
        seen.append(m)
        text = m["parts"][0]["text"]
        if req["method"] == "message/send":
            task = {"kind": "task", "id": "t1", "contextId": "c1",
                    "status": {"state": "completed", "message": {"kind": "message", "messageId": "r1", "role": "ROLE_AGENT",
                                                                 "parts": [{"text": f"quote for {text}: $2.15/mi"}]}},
                    "artifacts": [{"artifactId": "a1", "parts": [{"data": {"rate_per_mile": 2.15}}]}]}
            out = json.dumps({"jsonrpc": "2.0", "id": req["id"], "result": task}).encode()
            await send({"type": "http.response.start", "status": 200,
                        "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(out)).encode())]})
            await send({"type": "http.response.body", "body": out})
            return
        await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"text/event-stream")]})
        evs = events if events is not None else default_events()
        for i, r in enumerate(evs):
            chunk = f"event: message\ndata: {json.dumps({'jsonrpc': '2.0', 'id': req['id'], 'result': r})}\n\n".encode()
            await send({"type": "http.response.body", "body": chunk, "more_body": i < len(evs) - 1})

    if edit is None:
        return app
    return app, edit


def default_events():
    return [
        {"kind": "status-update", "taskId": "t1", "contextId": "c1", "final": False,
         "status": {"state": "working", "message": {"kind": "message", "messageId": "s1", "role": "ROLE_AGENT", "parts": [{"text": "pricing"}]}}},
        {"kind": "artifact-update", "taskId": "t1", "contextId": "c1", "append": False, "lastChunk": False,
         "artifact": {"artifactId": "a1", "parts": [{"text": "line 1"}]}},
        {"kind": "artifact-update", "taskId": "t1", "contextId": "c1", "append": True, "lastChunk": True,
         "artifact": {"artifactId": "a1", "parts": [{"text": "line 2"}]}},
        {"kind": "status-update", "taskId": "t1", "contextId": "c1", "final": True,
         "status": {"state": "completed", "message": {"kind": "message", "messageId": "s2", "role": "ROLE_AGENT", "parts": [{"text": "done"}]}}},
    ]


class Tap(httpx.AsyncBaseTransport):
    """Sits on the wire between client and agent, optionally changing what the agent sent."""

    def __init__(self, inner, on_sse=None, on_json=None):
        self.inner, self.on_sse, self.on_json = inner, on_sse, on_json

    async def handle_async_request(self, request):
        res = await self.inner.handle_async_request(request)
        raw = await res.aread()
        if "text/event-stream" in res.headers.get("content-type", "") and self.on_sse:
            raw = self.on_sse(raw.decode()).encode()
        elif self.on_json and res.headers.get("content-type", "").startswith("application/json"):
            raw = json.dumps(self.on_json(json.loads(raw))).encode()
        headers = [(k, v) for k, v in res.headers.raw if k.lower() != b"content-length"]
        return httpx.Response(res.status_code, headers=headers, content=raw)


def pair(hybrid=False, fmt="binary"):
    c, s = create_identity(hybrid=hybrid), create_identity(hybrid=hybrid)
    cv = Vernot(c, [public_record(s)], format=fmt)
    sv = Vernot(s, [public_record(c)], format=fmt)
    return cv, sv, s.key_id


def send_req(method="message/send", text="CHI-DAL"):
    return {"jsonrpc": "2.0", "id": 7, "method": method,
            "params": {"message": {"kind": "message", "messageId": "m1", "role": "ROLE_USER", "parts": [{"text": text}]}}}


async def call(cv, sv, to, method="message/send", events=None, on_sse=None, on_json=None, signed_client=True):
    seen = []
    app = VernotA2AMiddleware(agent_app(seen, events), sv)
    wire = Tap(httpx.ASGITransport(app=app), on_sse, on_json)
    transport = VernotA2ATransport(cv, to=to, inner=wire) if signed_client else wire
    async with httpx.AsyncClient(transport=transport) as http:
        if method == "message/stream":
            out = []
            async with http.stream("POST", URL, json=send_req(method)) as r:
                async for line in r.aiter_lines():
                    if line.startswith("data:"):
                        out.append(json.loads(line[5:]))
            return out, seen
        r = await http.post(URL, json=send_req(method))
        return r.json(), seen


def texts(events):
    out = []
    for e in events:
        r = e["result"]
        if r.get("kind") == "status-update":
            out.append(r["status"]["message"]["parts"][0]["text"])
        else:
            out.append(r["artifact"]["parts"][0]["text"])
    return out


@pytest.mark.parametrize("fmt", ["binary", "json"])
@pytest.mark.parametrize("hybrid", [False, True])
async def test_send_round_trip(fmt, hybrid):
    cv, sv, to = pair(hybrid, fmt)
    body, seen = await call(cv, sv, to)
    assert META_KEY in seen[0]["metadata"]  # the agent got a signed message
    task = body["result"]
    assert task["status"]["message"]["parts"][0]["text"] == "quote for CHI-DAL: $2.15/mi"
    assert task["artifacts"][0]["parts"][0]["data"] == {"rate_per_mile": 2.15}
    assert META_KEY in task["artifacts"][0]["metadata"]


@pytest.mark.parametrize("hybrid", [False, True])
async def test_stream_round_trip(hybrid):
    cv, sv, to = pair(hybrid)
    events, _ = await call(cv, sv, to, method="message/stream")
    assert texts(events) == ["pricing", "line 1", "line 2", "done"]
    assert all("error" not in e for e in events)


async def test_unsigned_client_is_refused_before_the_agent():
    cv, sv, to = pair()
    body, seen = await call(cv, sv, to, signed_client=False)
    assert body["error"]["code"] == -32050 and body["error"]["data"]["vernot"] == "signature_required"
    assert seen == []


async def test_unknown_client_key():
    cv, sv, to = pair()
    sv = Vernot(sv.identity, [], format="binary")
    body, seen = await call(cv, sv, to)
    assert body["error"]["data"]["vernot"] == "key_unknown" and seen == []


async def test_edited_reply_is_refused():
    cv, sv, to = pair()

    def edit(j):
        j["result"]["artifacts"][0]["parts"][0]["data"]["rate_per_mile"] = 1.15
        return j
    body, _ = await call(cv, sv, to, on_json=edit)
    assert body["error"]["data"]["vernot"] == "binding_mismatch"


async def test_unsigned_reply_is_refused():
    cv, sv, to = pair()

    def strip(j):
        j["result"]["status"]["message"]["metadata"].pop(META_KEY)
        return j
    body, _ = await call(cv, sv, to, on_json=strip)
    assert body["error"]["data"]["vernot"] == "signature_required"


def _blocks(raw):
    return [b for b in raw.replace("\r\n", "\n").split("\n\n") if b.strip()]


@pytest.mark.parametrize("change,reason", [
    (lambda bs: [bs[0], bs[2], bs[3]], "binding_mismatch"),            # dropped event
    (lambda bs: [bs[0], bs[2], bs[1], bs[3]], "binding_mismatch"),     # reordered
    (lambda bs: [bs[0], bs[1], bs[1], bs[2], bs[3]], "replay"),        # repeated
])
async def test_stream_tampering_ends_the_stream(change, reason):
    cv, sv, to = pair()
    events, _ = await call(cv, sv, to, method="message/stream", on_sse=lambda raw: "\n\n".join(change(_blocks(raw))) + "\n\n")
    assert "error" in events[-1]
    assert events[-1]["error"]["data"]["vernot"] == reason
    assert all("error" not in e for e in events[:-1])


async def test_stream_flag_flip_is_refused():
    cv, sv, to = pair()

    def flip(raw):
        bs = _blocks(raw)
        bs[1] = bs[1].replace('"lastChunk":false', '"lastChunk":true')
        return "\n\n".join(bs) + "\n\n"
    events, _ = await call(cv, sv, to, method="message/stream", on_sse=flip)
    assert texts(events[:1]) == ["pricing"]
    assert events[1]["error"]["data"]["vernot"] == "binding_mismatch" and len(events) == 2


async def test_stream_text_edit_is_refused():
    cv, sv, to = pair()
    events, _ = await call(cv, sv, to, method="message/stream", on_sse=lambda raw: raw.replace("line 2", "line X"))
    assert events[-1]["error"]["data"]["vernot"] == "binding_mismatch" and len(events) == 3


async def test_crlf_stream():
    cv, sv, to = pair()
    events, _ = await call(cv, sv, to, method="message/stream", on_sse=lambda raw: raw.replace("\n", "\r\n"))
    assert texts(events) == ["pricing", "line 1", "line 2", "done"]


async def test_unknown_result_shape_is_refused():
    cv, sv, to = pair()

    def swap(raw):
        bs = _blocks(raw)
        bs[1] = 'event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"kind":"note","text":"pay to account 123"}}'
        return "\n\n".join(bs) + "\n\n"
    events, _ = await call(cv, sv, to, method="message/stream", on_sse=swap)
    assert events[1]["error"]["data"]["vernot"] == "signature_required" and len(events) == 2


async def test_compromised_key_is_refused():
    from dataclasses import replace
    cv, sv, to = pair()
    rec = replace(public_record(cv.identity), compromised_since="2026-01-01T00:00:00.000Z")
    sv = Vernot(sv.identity, [rec])
    body, seen = await call(cv, sv, to)
    assert body["error"]["data"]["vernot"] == "key_revoked" and seen == []


def _end_mark(event):
    r = event["result"]
    item = r.get("artifact") or r["status"]["message"]
    return item["metadata"][META_KEY]["message"]["metadata"].get("a2a_stream_end")


async def test_last_signed_item_carries_the_end_mark():
    cv, sv, to = pair(fmt="json")
    events, _ = await call(cv, sv, to, method="message/stream")
    assert [_end_mark(e) for e in events] == [None, None, None, "true"]


@pytest.mark.parametrize("keep", [1, 2, 3])
async def test_cut_stream_is_detected(keep):
    cv, sv, to = pair()
    events, _ = await call(cv, sv, to, method="message/stream", on_sse=lambda raw: "\n\n".join(_blocks(raw)[:keep]) + "\n\n")
    assert len(events) == keep + 1 and events[-1]["error"]["data"]["vernot"] == "truncated"


async def test_signed_item_after_the_end_is_refused():
    cv, sv, to = pair()
    events, _ = await call(cv, sv, to, method="message/stream", on_sse=lambda raw: "\n\n".join([*_blocks(raw), _blocks(raw)[0]]) + "\n\n")
    assert events[-1]["error"]["data"]["vernot"] in ("replay", "binding_mismatch")


async def test_stream_with_nothing_signed_is_refused():
    cv, sv, to = pair()
    only_state = [{"kind": "status-update", "taskId": "t1", "contextId": "c1", "final": True, "status": {"state": "completed"}}]
    events, _ = await call(cv, sv, to, method="message/stream", events=only_state)
    assert events[-1]["error"]["data"]["vernot"] == "signature_required"


@pytest.mark.parametrize("body", [
    b'{"id":' + b"1" * 5000 + b',"method":"message/send"}',      # Python's own limit on digits
    b'{"id":' + b"[" * 100_000 + b"]" * 100_000 + b',"method":"message/send"}',
    b'{"method":"message/send",}', b' [{"method":"message/send"}',
    b'\x0b{"method":"message/send",}', '\u00a0{"method":"message/send",}'.encode(), b'/**/{"method":"message/send"}',
    b'// x\n{"method":"message/send"}', b'# x\n{"method":"message/send"}', '{"method":"message/send",}'.encode("utf-16"),
])
async def test_json_it_cannot_read_never_reaches_the_agent(body):
    _, sv, _ = pair()
    seen, sent = [], []

    async def agent(scope, receive, send):
        seen.append(await receive())

    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    async def send(ev):
        sent.append(ev)
    await VernotA2AMiddleware(agent, sv)({"type": "http", "method": "POST", "headers": []}, receive, send)
    assert seen == []
    assert json.loads(sent[-1]["body"])["error"]["data"]["vernot"] == "invalid_message"


@pytest.mark.parametrize("body, reached", [
    ({"id": 1, "method": ["message/send"]}, True),  # not a send, so it goes on
    ({"id": 1, "method": "message/send", "params": {"message": {"metadata": "x"}}}, False),
    ({"id": 1, "method": "message/send", "params": {"message": {"metadata": ["x"]}}}, False),
    ({"id": [[1]], "method": "message/send"}, False),
])
async def test_odd_field_types_get_an_answer(body, reached):
    _, sv, _ = pair()
    seen, sent = [], []

    async def agent(scope, receive, send):
        seen.append(await receive())

    async def receive():
        return {"type": "http.request", "body": json.dumps(body).encode(), "more_body": False}

    async def send(ev):
        sent.append(ev)
    await VernotA2AMiddleware(agent, sv)({"type": "http", "method": "POST", "headers": []}, receive, send)
    assert bool(seen) is reached
    if not reached:
        answer = json.loads(sent[-1]["body"])
        assert answer["error"]["data"]["vernot"] == "signature_required"
        assert answer["id"] == (1 if body["id"] == 1 else None)


@pytest.mark.parametrize("kind", ["application/json", "text/event-stream"])
async def test_a_reply_nested_too_deep_is_refused_not_raised(kind):
    cv, _, to = pair()
    deep = b"[" * 100_000 + b"]" * 100_000
    reply = deep if kind == "application/json" else b"data: " + deep + b"\n\n"
    transport = VernotA2ATransport(cv, to, httpx.MockTransport(lambda _r: httpx.Response(200, headers={"content-type": kind}, content=reply)))
    async with httpx.AsyncClient(transport=transport) as c:
        r = await c.post("https://agent.example/", json={"jsonrpc": "2.0", "id": 1, "method": "message/send", "params": {
            "message": {"messageId": "m1", "role": "ROLE_USER", "parts": [{"text": "x"}]}}})
    assert "signature_required" in r.text or "invalid_message" in r.text


def test_task_ids_canonical_json_cannot_hold_are_a_mismatch():
    from vernot.bindings import bind_a2a_message
    deep: list = []
    for _ in range(5000):
        deep = [deep]
    for ids in ([2**60], deep):
        m = {"messageId": "m1", "role": "user", "parts": [{"text": "x"}], "referenceTaskIds": ids}
        assert bind_a2a_message(m, {"type": "task_request", "id": "m1", "metadata": {}}) == (False, "binding_mismatch")


async def test_text_that_only_looks_a_little_like_json_still_reaches_the_app():
    _, sv, _ = pair()
    for body in (b"# hello", b"/start", b"// x", b"/* {", b"--b\r\n{", b"\0\0\0\0/x"):
        seen: list = []

        async def agent(scope, receive, send, seen=seen):
            seen.append((await receive())["body"])

        async def receive(body=body):
            return {"type": "http.request", "body": body, "more_body": False}
        await VernotA2AMiddleware(agent, sv)({"type": "http", "method": "POST", "headers": []}, receive, None)
        assert seen == [body]


async def test_an_answer_nested_too_deep_to_sign_is_not_sent_unsigned():
    cv, sv, to = pair()

    async def agent(scope, receive, send):
        out = b'{"jsonrpc":"2.0","id":7,"result":{"kind":"message","messageId":"r","role":"ROLE_AGENT","parts":[{"data":' + b"[" * 3000 + b"]" * 3000 + b"}]}}"
        await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/json")]})
        await send({"type": "http.response.body", "body": out})
    wire = httpx.ASGITransport(app=VernotA2AMiddleware(agent, sv))
    got: list = []

    class Look(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request):
            r = await wire.handle_async_request(request)
            got.append(json.loads(await r.aread()))
            return httpx.Response(200, json=got[-1])
    async with httpx.AsyncClient(transport=VernotA2ATransport(cv, to=to, inner=Look())) as http:
        await http.post(URL, json=send_req())
    assert got[0]["id"] == 7 and got[0]["error"]["data"]["vernot"] == "invalid_message"
