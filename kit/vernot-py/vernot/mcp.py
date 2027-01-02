# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT signing for the MCP Python SDK (spec 6.4). Same wire as the TypeScript `withVernot`.

Client:
    async with stdio_client(params) as (read, write):
        async with with_vernot(read, write, v, to=server_key_id) as (read, write):
            async with ClientSession(read, write) as session: ...

Server:
    async with stdio_server() as (read, write):
        async with with_vernot(read, write, v) as (read, write):
            await server.run(read, write, server.create_initialization_options())

Outgoing tools/call requests and their results are signed; incoming ones are verified and
bound, and the tool runs with the signed arguments. Anything that fails is answered with a
JSON-RPC error (code -32050) and never reaches the tool or the caller.
"""
from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Generator, Optional

try:
    import anyio
    from mcp.shared.message import SessionMessage
    from mcp_types.jsonrpc import ErrorData, JSONRPCError, JSONRPCNotification, JSONRPCRequest, JSONRPCResponse
except ImportError as e:  # the wrapper needs the optional MCP SDK
    raise ImportError('vernot.mcp needs the MCP SDK: pip install "vernot[mcp]"') from e

try:  # the MCP SDK's own streams carry contextvars across tasks
    from mcp.shared._context_streams import create_context_streams as _streams
except ImportError:  # pragma: no cover
    _streams = anyio.create_memory_object_stream

from .bindings import (
    ERROR_CODE, KEYS_RESOURCE_URI, META_KEY, RESOURCE_READ, bind_resource_read, bind_resource_result, bind_tool_call, bind_tool_result,
    resource_read_message, resource_result_message, tool_call_message, tool_result_message,
    TOOLS_LIST, bind_tools_list, bind_tools_list_result, tools_list_message, tools_list_result_message, unsigned_mcp_meta as _unsigned_meta,
)
from .delegation import DelegationPolicy, check_policy, check_policy_async
from .message import iso_ms
from .sdk import Vernot, fresh_id


# Marks a tools/list in the outgoing and incoming maps, where a read keeps its URI.
_LIST: Any = object()


def _bad_meta(p: dict[str, Any]) -> bool:
    """A _meta that is not an object (a string, a list) is refused, never coerced."""
    return p.get("_meta") is not None and not isinstance(p["_meta"], dict)


def _refusal(rpc_id: Any, reason: str) -> JSONRPCError:
    return JSONRPCError(jsonrpc="2.0", id=rpc_id, error=ErrorData(code=ERROR_CODE, message=f"vernot: {reason}", data={"vernot": reason}))


class _State:
    def __init__(self, v: Vernot, to: Optional[str], check_delegation: Optional[DelegationPolicy] = None):
        self.v, self.to, self.check_delegation = v, to, check_delegation
        # JSON-RPC id -> (signed VERNOT id, URI for a read, or LIST for a tools/list)
        self.outgoing: dict[Any, tuple[str, Optional[str]]] = {}
        self.pending: set[Any] = set()  # every request we sent and have no reply to yet
        self.incoming: dict[Any, tuple[str, str, Optional[str]]] = {}  # JSON-RPC id -> (VERNOT id, caller key_id, URI for a read)

    def ts(self) -> str:
        return iso_ms(self.v.now_ms())

    def sign_out(self, m: Any) -> Any:
        """A message the local session sends to the wire."""
        if isinstance(m, JSONRPCRequest):
            self.pending.add(m.id)
        if isinstance(m, JSONRPCNotification) and m.method == "notifications/cancelled":
            # The caller gave up (timeout): a late reply must not reach it.
            rid = (m.params or {}).get("requestId")
            self.pending.discard(rid)
            self.outgoing.pop(rid, None)
        if isinstance(m, JSONRPCRequest) and m.method == "tools/call" and m.params is not None:
            if not self.to:
                raise TypeError("with_vernot: set `to` to the server's signing key_id to sign tool calls")
            p = dict(m.params)
            args = p.get("arguments") or {}
            vid = fresh_id("call")
            env = self.v.sign(tool_call_message(p["name"], args, vid, self.ts(), p.get("_meta")), self.to)
            self.outgoing[m.id] = (vid, None)
            p.update(arguments=args, _meta={**(p.get("_meta") or {}), META_KEY: env})
            return JSONRPCRequest(jsonrpc="2.0", id=m.id, method=m.method, params=p)
        if isinstance(m, JSONRPCRequest) and m.method == RESOURCE_READ and m.params is not None:
            if not self.to:
                raise TypeError("with_vernot: set `to` to the server's signing key_id to sign resource reads")
            p = dict(m.params)
            vid = fresh_id("read")
            env = self.v.sign(resource_read_message(p["uri"], vid, self.ts()), self.to)
            self.outgoing[m.id] = (vid, p["uri"])
            p["_meta"] = {**(p.get("_meta") or {}), META_KEY: env}
            return JSONRPCRequest(jsonrpc="2.0", id=m.id, method=m.method, params=p)
        if isinstance(m, JSONRPCRequest) and m.method == TOOLS_LIST:
            # Tool descriptions steer the model, so the list is signed too (spec 6.4, "Tool lists").
            if not self.to:
                raise TypeError("with_vernot: set `to` to the server's signing key_id to sign tool lists")
            p = dict(m.params or {})
            vid = fresh_id("list")
            env = self.v.sign(tools_list_message(p.get("cursor"), vid, self.ts()), self.to)
            self.outgoing[m.id] = (vid, _LIST)
            p["_meta"] = {**(p.get("_meta") or {}), META_KEY: env}
            return JSONRPCRequest(jsonrpc="2.0", id=m.id, method=m.method, params=p)
        if isinstance(m, JSONRPCResponse) and m.id in self.incoming:
            vid, caller, uri = self.incoming.pop(m.id)
            r = dict(m.result)
            if uri is _LIST:
                msg = tools_list_result_message(r, vid, fresh_id("res"), self.ts())
            elif uri is not None:
                msg = resource_result_message(r, uri, vid, fresh_id("res"), self.ts())
            else:
                msg = tool_result_message(r, vid, fresh_id("res"), self.ts())
            env = self.v.sign(msg, caller)
            r["_meta"] = {**(r.get("_meta") or {}), META_KEY: env}
            return JSONRPCResponse(jsonrpc="2.0", id=m.id, result=r)
        if isinstance(m, JSONRPCError) and m.id in self.incoming:
            self.incoming.pop(m.id, None)
        return m

    def receive(self, m: Any) -> tuple[Optional[Any], Optional[Any]]:
        """A message from the wire: (to the local session, reply straight back to the wire)."""
        steps = self._receive(m)
        try:
            steps.send(check_policy(*next(steps)))
        except StopIteration as done:
            return done.value
        raise RuntimeError("unreachable")

    async def receive_async(self, m: Any) -> tuple[Optional[Any], Optional[Any]]:
        """receive, without holding the event loop while VERNOT Cloud is asked about a grant."""
        steps = self._receive(m)
        try:
            steps.send(await check_policy_async(*next(steps)))
        except StopIteration as done:
            return done.value
        raise RuntimeError("unreachable")

    def _receive(self, m: Any) -> Generator[tuple, Optional[str], tuple[Optional[Any], Optional[Any]]]:
        """The steps of receive. Yields the arguments of a delegation check, if there is one, and is sent its answer."""
        require = self.v.require_signed
        if isinstance(m, JSONRPCRequest) and m.method in ("tools/call", RESOURCE_READ, TOOLS_LIST) and _bad_meta(dict(m.params or {})):
            return None, _refusal(m.id, "invalid_message")
        if isinstance(m, JSONRPCRequest) and m.method == "tools/call":
            p = dict(m.params or {})
            env = (p.get("_meta") or {}).get(META_KEY)
            if env is None:
                if require:
                    return None, _refusal(m.id, "signature_required")
                # Unsigned: drop vernot.* members, so any that reach the tool were signed.
                if p.get("_meta"):
                    p["_meta"] = _unsigned_meta(p["_meta"])
                    return JSONRPCRequest(jsonrpc="2.0", id=m.id, method=m.method, params=p), None
                return m, None
            r = self.v.verify(env, any_sender=True)
            if not r.verified:
                return None, _refusal(m.id, r.reject_reason or "bad_signature")
            ok, b = bind_tool_call(p, r.msg, r.format or "NQ2")
            if not ok:
                return None, _refusal(m.id, b)
            name, args, meta = b
            if self.check_delegation is not None:
                why = yield (self.check_delegation, r.msg, r.key_id, f"mcp:tool:{name}", args, self.v.identity.key_id,
                             self.v.resolver, self.v.now_ms())
                if why:
                    return None, _refusal(m.id, why)
            self.incoming[m.id] = (r.msg["id"], r.key_id, None)
            p.update(name=name, arguments=args)
            if p.get("_meta"):
                p["_meta"] = {**_unsigned_meta(p["_meta"]), **(meta or {})}
            return JSONRPCRequest(jsonrpc="2.0", id=m.id, method=m.method, params=p), None
        if isinstance(m, JSONRPCRequest) and m.method == RESOURCE_READ:
            p = dict(m.params or {})
            env = (p.get("_meta") or {}).get(META_KEY)
            if env is None:
                # The public key document (spec 12.5) stays readable unsigned.
                return (None, _refusal(m.id, "signature_required")) if require and p.get("uri") != KEYS_RESOURCE_URI else (m, None)
            r = self.v.verify(env, any_sender=True)
            if not r.verified:
                return None, _refusal(m.id, r.reject_reason or "bad_signature")
            ok, b = bind_resource_read(p, r.msg, r.format or "NQ2")
            if not ok:
                return None, _refusal(m.id, b)
            self.incoming[m.id] = (r.msg["id"], r.key_id, b)
            return m, None
        if isinstance(m, JSONRPCRequest) and m.method == TOOLS_LIST:
            p = dict(m.params or {})
            env = (p.get("_meta") or {}).get(META_KEY)
            if env is None:
                return m, None  # an unsigned request gets the plain list; a client requiring signatures refuses it
            r = self.v.verify(env, any_sender=True)
            if not r.verified:
                return None, _refusal(m.id, r.reject_reason or "bad_signature")
            ok, b = bind_tools_list(p, r.msg, r.format or "NQ2")
            if not ok:
                return None, _refusal(m.id, b)
            self.incoming[m.id] = (r.msg["id"], r.key_id, _LIST)
            return m, None
        if isinstance(m, (JSONRPCResponse, JSONRPCError)):
            # A second reply, or one to an id we never sent or already gave up on.
            if m.id not in self.pending:
                return None, None
            self.pending.discard(m.id)
        if isinstance(m, (JSONRPCResponse, JSONRPCError)) and m.id in self.outgoing:
            vid, uri = self.outgoing.pop(m.id)
            if isinstance(m, JSONRPCError):
                return m, None  # protocol errors are not signed
            res = dict(m.result)
            if _bad_meta(res):
                return _refusal(m.id, "invalid_message"), None
            env = (res.get("_meta") or {}).get(META_KEY)
            if env is None:
                return (_refusal(m.id, "signature_required") if require else m), None
            r = self.v.verify(env, any_sender=True)
            if not r.verified:
                return _refusal(m.id, r.reject_reason or "bad_signature"), None
            if uri is _LIST:
                ok, b = bind_tools_list_result(res, r.msg, vid, r.key_id, [self.to or ""], r.format or "NQ2")
            elif uri is not None:
                ok, b = bind_resource_result(res, uri, r.msg, vid, r.key_id, [self.to or ""], r.format or "NQ2")
            else:
                ok, b = bind_tool_result(res, r.msg, vid, r.key_id, [self.to or ""])
            if not ok:
                return _refusal(m.id, b), None
            return JSONRPCResponse(jsonrpc="2.0", id=m.id, result={**b, "_meta": res.get("_meta")}), None
        return m, None


@asynccontextmanager
async def with_vernot(read_stream: Any, write_stream: Any, v: Vernot, to: Optional[str] = None,
                      check_delegation: Optional[DelegationPolicy] = None) -> AsyncIterator[tuple[Any, Any]]:
    """Wraps an MCP (read, write) stream pair so every tool call, resource read and their results are signed and verified.

    Server side, `check_delegation` makes every tool call carry a person's grant (spec 12.8) that allows
    `mcp:tool:<name>` with the signed arguments, as the TypeScript `checkDelegation` option does."""
    st = _State(v, to, check_delegation)
    in_send, in_recv = _streams[Any](0)
    out_send, out_recv = _streams[Any](0)

    async def pump_in() -> None:
        async with in_send:
            async for item in read_stream:
                if isinstance(item, Exception):
                    await in_send.send(item)
                    continue
                local, reply = await st.receive_async(item.message)
                if reply is not None:
                    await write_stream.send(SessionMessage(message=reply))
                if local is not None:
                    await in_send.send(SessionMessage(message=local, metadata=item.metadata))

    async def pump_out() -> None:
        async with out_recv:
            async for item in out_recv:
                await write_stream.send(SessionMessage(message=st.sign_out(item.message), metadata=item.metadata))
        await write_stream.aclose()

    async with anyio.create_task_group() as tg:
        tg.start_soon(pump_in)
        tg.start_soon(pump_out)
        try:
            yield in_recv, out_send
        finally:
            await out_send.aclose()
            tg.cancel_scope.cancel()
