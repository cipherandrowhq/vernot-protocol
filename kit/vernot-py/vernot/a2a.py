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
    META_KEY, SIGN_EXT_HEADER, VERNOT_SIGN_EXT, a2a_artifact_to_vernot, a2a_message_to_vernot, bind_a2a_artifact, bind_a2a_message, refusal,
)
from .delegation import DelegationPolicy, check_policy_async
from .message import iso_ms
from .sdk import Vernot, fresh_id

SEND_METHODS = {"message/send", "SendMessage"}
STREAM_METHODS = {"message/stream", "SendStreamingMessage"}
TASK_READ_METHODS = {"tasks/get", "GetTask", "tasks/resubscribe", "SubscribeToTask"}
_RESUBSCRIBE = {"tasks/resubscribe", "SubscribeToTask"}
# Set by the middleware, only after a signature verifies; a caller's own copies are removed. Same as TypeScript.
SIGNER_HEADERS = {"keyId": "vernot-signer-key-id", "agentId": "vernot-signer-agent-id", "owner": "vernot-signer-owner"}
_SIGNER_HEADER_BYTES = {h.encode() for h in SIGNER_HEADERS.values()}
_TASKS_MAX = 10_000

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
        out["status"] = {**st, "message": msg(st["message"], t.get("id") if isinstance(t.get("id"), str) else None)}
    return out


def _map_status(u: dict, msg: Hook) -> dict:
    st = u.get("status")
    tid = u.get("taskId") if isinstance(u.get("taskId"), str) else None
    return {**u, "status": {**st, "message": msg(st["message"], tid)}} if _is_obj(st) and _is_obj(st.get("message")) else u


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


class _TaskMap:
    """Remembers the last `cap` tasks. Oldest entries go first."""

    def __init__(self, cap: int = _TASKS_MAX):
        self.cap, self.m = cap, {}

    def get(self, k: str) -> Any:
        return self.m.get(k)

    def set(self, k: str, v: Any) -> None:
        self.m.pop(k, None)
        self.m[k] = v
        if len(self.m) > self.cap:
            self.m.pop(next(iter(self.m)))


def task_ids_of(result: Any) -> list[str]:
    """The task ids a result names (a task, a task update, or a message inside a task), any A2A version."""
    if not _is_obj(result):
        return []
    ids: list[str] = []
    for r in (result, result.get("task"), result.get("statusUpdate"), result.get("artifactUpdate"), result.get("message")):
        if not _is_obj(r):
            continue
        for x in (r.get("taskId"), r.get("id") if _is_obj(r.get("status")) else None):
            if isinstance(x, str) and x and x not in ids:
                ids.append(x)
    return ids


def _starts_like_json(s: str) -> bool:
    """An object or array comes first, after any spaces and comments (a JSON5 or YAML reader skips those)."""
    i = 0
    while i < len(s):
        end = "\n" if s[i] == "#" or s.startswith("//", i) else "*/" if s.startswith("/*", i) else ""
        if end:
            at = s.find(end, i + 2 if end == "*/" else i)
            if at < 0:
                return False
            i = at + len(end)
        elif s[i].isspace() or s[i] in "\0\ufeff\ufffd":
            i += 1
        else:
            return s[i] in "{["
    return False


def _envelope(x: dict) -> Any:
    """The signed envelope of a message or artifact; None when its metadata is missing or not an object."""
    meta = x.get("metadata")
    return meta.get(META_KEY) if _is_obj(meta) else None


def _is_send(x: Any) -> bool:
    return _is_obj(x) and isinstance(x.get("method"), str) and x["method"] in SEND_METHODS | STREAM_METHODS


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
    except (ValueError, RecursionError):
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


def _parse_read(body: bytes) -> Optional[dict]:
    try:
        req = json.loads(body) if body else None
    except (ValueError, RecursionError):
        return None
    return req if _is_obj(req) and req.get("method") in TASK_READ_METHODS else None


def _parse_req(body: bytes) -> Optional[dict]:
    try:
        req = json.loads(body) if body else None
    except (ValueError, RecursionError):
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
        self.tasks = _TaskMap()  # taskId -> messageId of the signed send that made it, to check later task reads

    def sign_request(self, req: dict) -> tuple[dict, str, bool]:
        params = req["params"]
        m = dict(params["message"])
        m["messageId"] = m.get("messageId") or fresh_id("msg")
        env = self.v.sign(a2a_message_to_vernot(m, iso_ms(self.v.now_ms())), self.to)
        signed = _with_env(m, env)
        return {**req, "params": {**params, "message": signed}}, signed["messageId"], req["method"] in STREAM_METHODS

    def checker(self, request_mid: Optional[str], streaming: bool) -> Callable[[dict], tuple[dict, bool]]:
        """Checks reply bodies. `request_mid`: the messageId of the send this answers, or None for a task read,
        which answers the send that made the task (remembered here, or else the one the agent signed)."""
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
            r = self.v.verify(env, any_sender=True)
            if not r.verified:
                raise Refused(r.reject_reason or "bad_signature")
            return r

        def reply_to(task_id: Optional[str], verified: dict) -> str:
            if request_mid is not None:
                if task_id:
                    self.tasks.set(task_id, request_mid)
                return request_mid
            signed = verified["metadata"].get("in_reply_to")
            known = self.tasks.get(task_id) if task_id else None
            if not isinstance(signed, str) or (known is not None and known != signed):
                raise Refused("binding_mismatch")
            return signed

        def msg(m: dict, task_id: Optional[str] = None) -> dict:
            env = _envelope(m)
            if env is None:
                if require:
                    raise Refused("signature_required")
                return m
            r = verify(env)
            pos = position(r.msg)
            irt = reply_to(m.get("taskId") or task_id, r.msg)
            ok, b = bind_a2a_message(m, r.msg, irt, pos, r.key_id, [self.to])
            if not ok:
                raise Refused(b)
            done(pos)
            return {**m, "parts": b}

        def art(a: dict, task_id: str, flags: Optional[dict]) -> dict:
            env = _envelope(a)
            if env is None:
                if require:
                    raise Refused("signature_required")
                return a
            r = verify(env)
            pos = position(r.msg, flags)
            irt = reply_to(task_id, r.msg)
            ok, b = bind_a2a_artifact(a, task_id, r.msg, irt, pos, r.key_id, [self.to])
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
            read = _parse_read(body) if req is None else None
            if req is None and read is None:
                return await self.inner.handle_async_request(request)
            if req is not None:
                signed, mid, streaming = self.signer.sign_request(req)
                data = json.dumps(signed, separators=(",", ":")).encode("utf-8")
                headers = [(k, v) for k, v in request.headers.raw if k.lower() not in (b"content-length",)]
                headers.append((b"A2A-Extensions", SIGN_EXT_HEADER.encode()))
                res = await self.inner.handle_async_request(httpx.Request(request.method, request.url, headers=headers, content=data,
                                                                          extensions=request.extensions))
            else:
                # A task read is sent as is; the task it returns must be signed by the agent, to us.
                req, mid, streaming = read, None, read["method"] in _RESUBSCRIBE
                res = await self.inner.handle_async_request(request)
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
            except (ValueError, RecursionError):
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
    """ASGI middleware: verifies incoming A2A messages and signs the agent's replies, streamed or not.

    The agent receives the verified sender in the vernot-signer-key-id, -agent-id and -owner headers
    (SIGNER_HEADERS). Task reads (GetTask, SubscribeToTask) are passed on, and the task they return is
    signed to the caller of the send that made it. With `check_delegation` every message must carry a
    person's grant (spec 12.8) that allows `a2a:<type>`; caveats see `{"parts": ...}`."""

    def __init__(self, app: ASGIApp, v: Vernot, check_delegation: Optional[DelegationPolicy] = None):
        self.app, self.v, self.check_delegation = app, v, check_delegation
        self.tasks = _TaskMap()  # taskId -> (caller key_id, messageId of the send that made it)

    @staticmethod
    def _scope(scope: dict, r: Any = None) -> dict:
        headers = [(k, v) for k, v in scope.get("headers", []) if k.lower() not in _SIGNER_HEADER_BYTES]
        if r is not None:
            headers.append((SIGNER_HEADERS["keyId"].encode(), r.key_id.encode()))
            if r.agent_id:
                headers.append((SIGNER_HEADERS["agentId"].encode(), r.agent_id.encode()))
            if r.owner:
                headers.append((SIGNER_HEADERS["owner"].encode(), r.owner.encode()))
        return {**scope, "headers": headers}

    async def __call__(self, scope: dict, receive: Callable, send: Callable) -> None:
        if scope.get("type") != "http":
            return await self.app(scope, receive, send)
        if scope.get("method") != "POST":
            return await self.app(self._scope(scope), receive, send)
        chunks = []
        while True:
            ev = await receive()
            chunks.append(ev.get("body", b""))
            if not ev.get("more_body"):
                break
        body = b"".join(chunks)

        def replay_body(data: bytes) -> Callable[[], Awaitable[dict]]:
            sent = [False]

            async def rcv() -> dict:
                if sent[0]:
                    return await receive()
                sent[0] = True
                return {"type": "http.request", "body": data, "more_body": False}
            return rcv

        async def reply_json(obj: dict) -> None:
            data = json.dumps(obj).encode("utf-8")
            await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/json"),
                                                                                   (b"content-length", str(len(data)).encode())]})
            await send({"type": "http.response.body", "body": data})

        # Every POST body is read, whatever its Content-Type says: an agent may parse JSON without checking it.
        try:
            parsed = json.loads(body)
            judged = json.dumps(parsed).encode("utf-8")
        except (ValueError, RecursionError):  # includes an empty body
            # Starts like JSON but can't be read here: a more lenient reader in the agent could find a send in it.
            if self.v.require_signed and _starts_like_json(body.decode("utf-8", "replace")):
                return await reply_json(refusal(None, "invalid_message"))
            return await self.app(self._scope(scope), replay_body(body), send)  # not JSON: cannot be a send
        require = self.v.require_signed
        # A batch is never signed as a whole, so a send inside one is refused.
        if isinstance(parsed, list) and require and any(_is_send(x) for x in parsed):
            return await reply_json(refusal(None, "signature_required"))
        req = parsed if _is_obj(parsed) else None
        method = req.get("method") if req else None
        method = method if isinstance(method, str) else None
        if req is not None and method in TASK_READ_METHODS:
            def owner_of(tid: Optional[str]) -> Any:
                return self.tasks.get(tid) if tid else None
            return await self._signed(self._scope(scope), replay_body(judged), send, owner_of, method in _RESUBSCRIBE, fresh=True, rpc_id=req.get("id"))
        # Other methods pass, as the JSON that was judged here.
        if req is None or not _is_send(req):
            return await self.app(self._scope(scope), replay_body(judged), send)
        params = req.get("params")
        if not _is_obj(params) or not _is_obj(params.get("message")):
            if require:
                return await reply_json(refusal(req.get("id"), "signature_required"))
            return await self.app(self._scope(scope), replay_body(judged), send)
        m = params["message"]
        env = _envelope(m)
        if env is None:
            if require:
                return await reply_json(refusal(req.get("id"), "signature_required"))
            return await self.app(self._scope(scope), replay_body(judged), send)
        r = self.v.verify(env, any_sender=True)
        if not r.verified:
            return await reply_json(refusal(req.get("id"), r.reject_reason or "bad_signature"))
        ok, parts = bind_a2a_message(m, r.msg)
        if not ok:
            return await reply_json(refusal(req.get("id"), parts))
        if self.check_delegation is not None:
            why = await check_policy_async(self.check_delegation, r.msg, r.key_id, f"a2a:{r.msg['type']}", {"parts": parts},
                                           self.v.identity.key_id, self.v.resolver, self.v.now_ms())
            if why:
                return await reply_json(refusal(req.get("id"), why))
        # The agent acts on the signed parts.
        new_body = json.dumps({**req, "params": {**params, "message": {**m, "parts": parts}}}).encode("utf-8")
        owner = (r.key_id, m["messageId"])

        def seen(tid: str) -> None:
            self.tasks.set(tid, owner)
        await self._signed(self._scope(scope, r), replay_body(new_body), send, lambda _tid: owner, req["method"] in STREAM_METHODS, seen,
                           rpc_id=req.get("id"))

    async def _signed(self, scope: dict, receive: Callable, send: Callable, owner_of: Callable[[Optional[str]], Any], streaming: bool,
                      seen: Optional[Callable[[str], None]] = None, fresh: bool = False, rpc_id: Any = None) -> None:
        """Runs the app and signs each message and artifact of its reply to the item's owner (caller, in_reply_to).
        An item with no owner is left unsigned. `fresh`: sign messages under a new VERNOT id (task reads)."""
        seq = [0]
        ts = lambda: iso_ms(self.v.now_ms())  # noqa: E731

        def sign_body(j: Any, end_at: Optional[int] = None) -> Any:
            if not _is_obj(j) or j.get("error") is not None or "result" not in j:
                return j
            if seen:
                for tid in task_ids_of(j["result"]):
                    seen(tid)
            i = [0]

            def pos(flags: Optional[dict] = None) -> Optional[dict]:
                p = _stream_pos(seq, streaming, flags)
                if p is not None and i[0] == end_at:
                    p["end"] = True
                i[0] += 1
                return p

            def sign_msg(x: dict, task_id: Optional[str] = None) -> dict:
                o = owner_of(x.get("taskId") or task_id)
                if o is None:
                    return x
                vm = a2a_message_to_vernot(x, ts(), o[1], pos(), vernot_id=fresh_id("msg") if fresh else None)
                return _with_env(x, self.v.sign(vm, o[0]))

            def sign_art(a: dict, task_id: str, flags: Optional[dict]) -> dict:
                o = owner_of(task_id)
                if o is None:
                    return a
                return _with_env(a, self.v.sign(a2a_artifact_to_vernot(a, task_id, fresh_id("art"), ts(), o[1], pos(flags)), o[0]))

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
            except RecursionError:  # nested too deep to read or sign: say so, never send it unsigned
                data = json.dumps(refusal(rpc_id, "invalid_message")).encode("utf-8")
            except ValueError:
                data = raw
            headers = [(k, v) for k, v in start.get("headers", []) if k.lower() != b"content-length"]
            headers.append((b"content-length", str(len(data)).encode()))
            await send({**start, "headers": headers})
            await send({"type": "http.response.body", "body": data})

        await self.app(scope, receive, send_wrapper)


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
