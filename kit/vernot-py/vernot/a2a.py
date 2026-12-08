# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT signing for A2A over JSON-RPC (spec 6.5). Same wire as the TypeScript `vernotFetch` and `withVernotA2A`.

Client (any A2A client built on httpx, such as a2a-sdk):
    http = httpx.AsyncClient(transport=VernotA2ATransport(v, to=agent_key_id))

Server (any ASGI app, such as the a2a-sdk Starlette app):
    app = VernotA2AMiddleware(app, v)

SendMessage / message/send requests are signed and verified; replies (a Message, or a Task's
status message and artifacts) are signed by the agent and checked by the client. Streaming
replies are signed event by event, each with its position in the stream, so a dropped,
repeated or reordered event is refused and the stream ends with a JSON-RPC error.
"""
from __future__ import annotations

import json
from typing import Any, AsyncIterator, Awaitable, Callable, Optional

from .bindings import (
    META_KEY, VERNOT_SIGN_EXT, a2a_artifact_to_vernot, a2a_message_to_vernot, bind_a2a_artifact, bind_a2a_message, refusal,
)
from .message import iso_ms
from .sdk import Vernot, fresh_id

SEND_METHODS = {"message/send", "SendMessage"}
STREAM_METHODS = {"message/stream", "SendStreamingMessage"}

Hook = Callable[..., Any]


class Refused(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def _is_obj(x: Any) -> bool:
    return isinstance(x, dict)


def _flag(x: Any) -> Optional[bool]:
    return x if isinstance(x, bool) else None


def _map_task(t: dict, msg: Hook, art: Hook, drop_history: bool = False) -> dict:
    out = dict(t)
    if drop_history:
        out.pop("history", None)  # history is not signed (spec 6.5)
    if isinstance(t.get("artifacts"), list):
        out["artifacts"] = [art(a, str(t.get("id")), None) for a in t["artifacts"]]
    st = t.get("status")
    if _is_obj(st) and _is_obj(st.get("message")):
        out["status"] = {**st, "message": msg(st["message"])}
    return out


def _map_status(u: dict, msg: Hook) -> dict:
    st = u.get("status")
    return {**u, "status": {**st, "message": msg(st["message"])}} if _is_obj(st) and _is_obj(st.get("message")) else u


def _map_artifact_update(u: dict, art: Hook) -> dict:
    if not _is_obj(u.get("artifact")):
        raise Refused("invalid_message")
    return {**u, "artifact": art(u["artifact"], str(u.get("taskId")), {"append": _flag(u.get("append")), "lastChunk": _flag(u.get("lastChunk"))})}


_V1_KEYS = ("message", "task", "statusUpdate", "artifactUpdate")
_V03_KINDS = ("message", "task", "status-update", "artifact-update")


def map_result(r: Any, msg: Hook, art: Hook, unknown: Optional[Hook] = None, drop_history: bool = False) -> Any:
    """Applies the hooks to every message and artifact of a JSON-RPC result (A2A 0.3 and 1.0 shapes).
    A result must be exactly one shape: a 1.0 wrapper has no other members and a 0.3 result has no
    1.0 key, so a decoy member never stands in for the payload. Anything else goes to `unknown`."""
    def other() -> Any:
        return unknown(r) if unknown else r
    if not _is_obj(r):
        return other()
    v1 = [k for k in _V1_KEYS if k in r]
    if v1:
        if len(v1) != 1 or len(r) != 1 or not _is_obj(r[v1[0]]):
            return other()
        k, inner = v1[0], r[v1[0]]
        if k == "message":
            return {"message": msg(inner)}
        if k == "task":
            return {"task": _map_task(inner, msg, art, drop_history)}
        if k == "statusUpdate":
            return {"statusUpdate": _map_status(inner, msg)}
        return {"artifactUpdate": _map_artifact_update(inner, art)}
    if "kind" in r:
        kind = r["kind"]
        if not isinstance(kind, str) or kind not in _V03_KINDS:
            return other()
        if kind == "status-update":
            return _map_status(r, msg)
        if kind == "artifact-update":
            return _map_artifact_update(r, art)
        if kind == "message":
            return msg(r) if isinstance(r.get("messageId"), str) else other()
        return _map_task(r, msg, art, drop_history) if _is_obj(r.get("status")) and isinstance(r.get("id"), str) else other()
    if isinstance(r.get("messageId"), str):
        return other() if _is_obj(r.get("status")) else msg(r)
    if _is_obj(r.get("status")) and isinstance(r.get("id"), str):
        return _map_task(r, msg, art, drop_history)
    return other()


def _with_env(obj: dict, env: dict) -> dict:
    ext = obj.get("extensions") or []
    return {**obj, "extensions": ext if VERNOT_SIGN_EXT in ext else [*ext, VERNOT_SIGN_EXT], "metadata": {**(obj.get("metadata") or {}), META_KEY: env}}


def _stream_pos(seq: list[int], streaming: bool, flags: Optional[dict] = None) -> Optional[dict]:
    if not streaming:
        return None
    pos = {"seq": seq[0], **{k: v for k, v in (flags or {}).items() if v is not None}}
    seq[0] += 1
    return pos


# ─── Server-sent events ─────────────────────────────────────────────────────


async def sse_blocks(chunks: AsyncIterator[bytes]) -> AsyncIterator[str]:
    """The blocks of an SSE body (CRLF normalised), without their blank-line separators."""
    buf = ""
    async for chunk in chunks:
        buf = (buf + chunk.decode("utf-8")).replace("\r\n", "\n")
        while "\n\n" in buf:
            block, buf = buf.split("\n\n", 1)
            yield block
    buf = buf.strip("\n")
    if buf:
        yield buf


def _block_data(block: str) -> Optional[tuple[Any, list[str]]]:
    lines = block.split("\n")
    data = [ln[5:].removeprefix(" ") for ln in lines if ln.startswith("data:")]
    if not data:
        return None
    try:
        j = json.loads("\n".join(data))
    except ValueError:
        j = None
    return j, [ln for ln in lines if not ln.startswith("data:")]


def _with_data(other: list[str], j: Any) -> str:
    return "\n".join([*other, "data: " + json.dumps(j, separators=(",", ":"))]) + "\n\n"


async def rewrite_sse(chunks: AsyncIterator[bytes], on_data: Callable[[Any], tuple[Any, bool]],
                      on_end: Optional[Callable[[], Any]] = None) -> AsyncIterator[bytes]:
    """Rewrites each `data:` event; on_data returns (new JSON or None to keep it, stop).
    on_end may add one last event when the stream closes."""
    async for block in sse_blocks(chunks):
        d = _block_data(block)
        if d is None:
            yield (block + "\n\n").encode("utf-8")
            continue
        out, stop = on_data(d[0])
        yield (block + "\n\n" if out is None else _with_data(d[1], out)).encode("utf-8")
        if stop:
            return
    extra = on_end() if on_end else None
    if extra is not None:
        yield ("data: " + json.dumps(extra, separators=(",", ":")) + "\n\n").encode("utf-8")


class _SseSigner:
    """Server: signs SSE blocks fed in order. An event with signed items is held until the next
    one arrives or the stream closes, so the last signed item can be marked as the end (spec 6.5).
    Events without signed items keep their place behind it."""

    def __init__(self, count: Callable[[dict], int], sign: Callable[[dict, Optional[int]], Any]):
        self.count, self.sign = count, sign
        self.head: Optional[tuple[list[str], dict, int]] = None
        self.held: list[str] = []

    def feed(self, block: str) -> list[str]:
        d = _block_data(block)
        n = self.count(d[0]) if d is not None and _is_obj(d[0]) else 0
        if n == 0:
            if self.head:
                self.held.append(block + "\n\n")
                return []
            return [block + "\n\n"]
        out = self._flush(None)
        self.head = (d[1], d[0], n)  # type: ignore[index]
        return out

    def finish(self) -> list[str]:
        return self._flush(self.head[2] - 1 if self.head else None)

    def _flush(self, end_at: Optional[int]) -> list[str]:
        if not self.head:
            return []
        out = [_with_data(self.head[0], self.sign(self.head[1], end_at)), *self.held]
        self.head, self.held = None, []
        return out


# ─── Client: httpx transport ────────────────────────────────────────────────


def _parse_req(body: bytes) -> Optional[dict]:
    try:
        req = json.loads(body) if body else None
    except ValueError:
        return None
    if not _is_obj(req) or (req.get("method") not in SEND_METHODS | STREAM_METHODS) or not _is_obj((req.get("params") or {}).get("message")):
        return None
    return req


class ClientSigner:
    """The client half, independent of the HTTP library: sign a request body, check reply bodies."""

    def __init__(self, v: Vernot, to: str):
        if not to:
            raise TypeError("set `to` to the agent's signing key_id")
        self.v, self.to = v, to

    def sign_request(self, req: dict) -> tuple[dict, str, bool]:
        params = req["params"]
        m = dict(params["message"])
        m["messageId"] = m.get("messageId") or fresh_id("msg")
        env = self.v.sign(a2a_message_to_vernot(m, iso_ms(self.v.now_ms())), self.to)
        signed = _with_env(m, env)
        return {**req, "params": {**params, "message": signed}}, signed["messageId"], req["method"] in STREAM_METHODS

    def checker(self, request_mid: str, streaming: bool) -> Callable[[dict], tuple[dict, bool]]:
        seq = [0]
        state = {"ended": False, "seen": False}
        require = self.v.require_signed

        def position(verified: dict, flags: Optional[dict] = None) -> Optional[dict]:
            # The end mark is read from the signed metadata; nothing signed may follow it.
            if not streaming:
                return None
            if state["ended"]:
                raise Refused("binding_mismatch")
            pos = _stream_pos(seq, True, flags)
            if verified["metadata"].get("a2a_stream_end") == "true":
                pos["end"] = True
            return pos

        def done(pos: Optional[dict]) -> None:
            state["seen"] = True
            if pos and pos.get("end"):
                state["ended"] = True

        def verify(env: Any):
            r = self.v.verify(env)
            if not r.verified:
                raise Refused(r.reject_reason or "bad_signature")
            return r

        def msg(m: dict) -> dict:
            env = (m.get("metadata") or {}).get(META_KEY)
            if env is None:
                if require:
                    raise Refused("signature_required")
                return m
            r = verify(env)
            pos = position(r.msg)
            ok, b = bind_a2a_message(m, r.msg, request_mid, pos, r.key_id, [self.to])
            if not ok:
                raise Refused(b)
            done(pos)
            return {**m, "parts": b}

        def art(a: dict, task_id: str, flags: Optional[dict]) -> dict:
            env = (a.get("metadata") or {}).get(META_KEY)
            if env is None:
                if require:
                    raise Refused("signature_required")
                return a
            r = verify(env)
            pos = position(r.msg, flags)
            ok, b = bind_a2a_artifact(a, task_id, r.msg, request_mid, pos, r.key_id, [self.to])
            if not ok:
                raise Refused(b)
            done(pos)
            return {**a, "parts": b}

        def unknown(r: Any) -> Any:
            if require:
                raise Refused("signature_required")
            return r

        def check(body: Any) -> tuple[dict, bool]:
            if not _is_obj(body):
                return refusal(None, "invalid_message"), True
            if body.get("error") is not None or "result" not in body:
                return body, False
            try:
                return {**body, "result": map_result(body["result"], msg, art, unknown, drop_history=require)}, False
            except Refused as e:
                return refusal(body.get("id"), e.reason), True
            except (ValueError, KeyError, TypeError):
                return refusal(body.get("id"), "invalid_message"), True

        def end(rpc_id: Any = None) -> Optional[dict]:
            """At the close of a stream: an error if it was cut short or nothing was signed."""
            if state["ended"]:
                return None
            if state["seen"]:
                return refusal(rpc_id, "truncated")
            return refusal(rpc_id, "signature_required") if require else None

        check.end = end  # type: ignore[attr-defined]
        return check


try:
    import httpx

    class VernotA2ATransport(httpx.AsyncBaseTransport):
        """httpx transport that signs outgoing A2A messages and verifies the agent's replies."""

        def __init__(self, v: Vernot, to: str, inner: Optional[httpx.AsyncBaseTransport] = None):
            self.signer = ClientSigner(v, to)
            self.inner = inner or httpx.AsyncHTTPTransport()

        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            body = await request.aread()
            req = _parse_req(body)
            if req is None:
                return await self.inner.handle_async_request(request)
            signed, mid, streaming = self.signer.sign_request(req)
            data = json.dumps(signed, separators=(",", ":")).encode("utf-8")
            headers = [(k, v) for k, v in request.headers.raw if k.lower() not in (b"content-length",)]
            headers.append((b"A2A-Extensions", VERNOT_SIGN_EXT.encode()))
            res = await self.inner.handle_async_request(httpx.Request(request.method, request.url, headers=headers, content=data,
                                                                      extensions=request.extensions))
            check = self.signer.checker(mid, streaming)
            ctype = res.headers.get("content-type", "")
            if "text/event-stream" in ctype:
                async def gen() -> AsyncIterator[bytes]:
                    def on(j: Any) -> tuple[Any, bool]:
                        return check(j)
                    async def raw() -> AsyncIterator[bytes]:
                        async for c in res.stream:  # type: ignore[union-attr]
                            yield c
                    try:
                        async for out in rewrite_sse(raw(), on, lambda: check.end(req.get("id"))):  # type: ignore[attr-defined]
                            yield out
                    finally:
                        await res.aclose()
                return httpx.Response(res.status_code, headers=[(k, v) for k, v in res.headers.raw if k.lower() != b"content-length"],
                                      stream=_AsyncStream(gen()), extensions=res.extensions)
            raw = await res.aread()
            await res.aclose()
            try:
                body_j = json.loads(raw)
            except ValueError:
                body_j = None
            out, _ = check(body_j) if body_j is not None else (refusal(req.get("id"), "signature_required" if self.signer.v.require_signed else "invalid_message"), True)
            return httpx.Response(res.status_code, json=out)

    class _AsyncStream(httpx.AsyncByteStream):
        def __init__(self, gen: AsyncIterator[bytes]):
            self.gen = gen

        async def __aiter__(self) -> AsyncIterator[bytes]:
            async for b in self.gen:
                yield b

except ImportError:  # pragma: no cover
    pass


# ─── Server: ASGI middleware ────────────────────────────────────────────────

ASGIApp = Callable[[dict, Callable[[], Awaitable[dict]], Callable[[dict], Awaitable[None]]], Awaitable[None]]


class VernotA2AMiddleware:
    """ASGI middleware: verifies incoming A2A messages and signs the agent's replies, streamed or not."""

    def __init__(self, app: ASGIApp, v: Vernot):
        self.app, self.v = app, v

    async def __call__(self, scope: dict, receive: Callable, send: Callable) -> None:
        if scope.get("type") != "http" or scope.get("method") != "POST":
            return await self.app(scope, receive, send)
        chunks = []
        while True:
            ev = await receive()
            chunks.append(ev.get("body", b""))
            if not ev.get("more_body"):
                break
        body = b"".join(chunks)
        req = _parse_req(body)

        async def replay_body(data: bytes) -> Callable[[], Awaitable[dict]]:
            sent = [False]

            async def rcv() -> dict:
                if sent[0]:
                    return await receive()
                sent[0] = True
                return {"type": "http.request", "body": data, "more_body": False}
            return rcv

        if req is None:
            return await self.app(scope, await replay_body(body), send)

        async def reply_json(obj: dict) -> None:
            data = json.dumps(obj).encode("utf-8")
            await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/json"),
                                                                                   (b"content-length", str(len(data)).encode())]})
            await send({"type": "http.response.body", "body": data})

        m = req["params"]["message"]
        env = (m.get("metadata") or {}).get(META_KEY)
        if env is None:
            if self.v.require_signed:
                return await reply_json(refusal(req.get("id"), "signature_required"))
            return await self.app(scope, await replay_body(body), send)
        r = self.v.verify(env)
        if not r.verified:
            return await reply_json(refusal(req.get("id"), r.reject_reason or "bad_signature"))
        ok, parts = bind_a2a_message(m, r.msg)
        if not ok:
            return await reply_json(refusal(req.get("id"), parts))
        # The agent acts on the signed parts.
        new_body = json.dumps({**req, "params": {**req["params"], "message": {**m, "parts": parts}}}).encode("utf-8")
        caller, mid = r.key_id, m["messageId"]
        streaming = req["method"] in STREAM_METHODS
        seq = [0]
        ts = lambda: iso_ms(self.v.now_ms())  # noqa: E731

        def sign_body(j: Any, end_at: Optional[int] = None) -> Any:
            if not _is_obj(j) or j.get("error") is not None or "result" not in j:
                return j
            i = [0]

            def pos(flags: Optional[dict] = None) -> Optional[dict]:
                p = _stream_pos(seq, streaming, flags)
                if p is not None and i[0] == end_at:
                    p["end"] = True
                i[0] += 1
                return p

            def sign_msg(x: dict) -> dict:
                return _with_env(x, self.v.sign(a2a_message_to_vernot(x, ts(), mid, pos()), caller))

            def sign_art(a: dict, task_id: str, flags: Optional[dict]) -> dict:
                return _with_env(a, self.v.sign(a2a_artifact_to_vernot(a, task_id, fresh_id("art"), ts(), mid, pos(flags)), caller))

            return {**j, "result": map_result(j["result"], sign_msg, sign_art)}

        state: dict[str, Any] = {"start": None, "sse": False, "buf": [], "pending": ""}
        signer = _SseSigner(count_items, sign_body)

        async def send_wrapper(ev: dict) -> None:
            if ev["type"] == "http.response.start":
                headers = dict((k.lower(), v) for k, v in ev.get("headers", []))
                state["sse"] = b"text/event-stream" in headers.get(b"content-type", b"")
                state["start"] = ev
                if state["sse"]:
                    await send({**ev, "headers": [(k, v) for k, v in ev.get("headers", []) if k.lower() != b"content-length"]})
                return
            if ev["type"] != "http.response.body":
                return await send(ev)
            if state["sse"]:
                state["pending"] = (state["pending"] + ev.get("body", b"").decode("utf-8")).replace("\r\n", "\n")
                out = []
                while "\n\n" in state["pending"]:
                    block, state["pending"] = state["pending"].split("\n\n", 1)
                    out += signer.feed(block)
                more = ev.get("more_body", False)
                if not more:
                    if state["pending"].strip("\n"):
                        out += signer.feed(state["pending"].strip("\n"))
                        state["pending"] = ""
                    out += signer.finish()
                await send({"type": "http.response.body", "body": "".join(out).encode("utf-8"), "more_body": more})
                return
            state["buf"].append(ev.get("body", b""))
            if ev.get("more_body"):
                return
            raw = b"".join(state["buf"])
            start = state["start"]
            try:
                data = json.dumps(sign_body(json.loads(raw))).encode("utf-8")
            except ValueError:
                data = raw
            headers = [(k, v) for k, v in start.get("headers", []) if k.lower() != b"content-length"]
            headers.append((b"content-length", str(len(data)).encode()))
            await send({**start, "headers": headers})
            await send({"type": "http.response.body", "body": data})

        await self.app(scope, await replay_body(new_body), send_wrapper)


def count_items(body: dict) -> int:
    """How many messages and artifacts an event carries: the items the server will sign."""
    if body.get("error") is not None or "result" not in body:
        return 0
    n = [0]

    def one(x: Any, *_: Any) -> Any:
        n[0] += 1
        return x
    try:
        map_result(body["result"], one, one)
    except (Refused, ValueError, KeyError, TypeError):
        return 0
    return n[0]
