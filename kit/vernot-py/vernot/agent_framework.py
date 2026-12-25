# SPDX-License-Identifier: Apache-2.0
"""VERNOT for Microsoft Agent Framework (`agent-framework-core`): every function call and function result an
agent runs is signed by the agent's key into a hash-chained Trail, optionally stamped, and linked with the
framework's OpenTelemetry spans.

    from agent_framework import Agent
    from vernot.agent_framework import VernotFunctionMiddleware

    mw = VernotFunctionMiddleware(v, path="trail.jsonl", stamper=stamper, stamp="required")
    agent = Agent(client=client, tools=[quote], middleware=[mw])
    result = await agent.run("..."); mw.output(result.text)

It is function middleware: it signs the call before call_next() and the result after. Put it last in the
middleware list, after any middleware that repairs arguments, so it signs what the function really gets.

Agent Framework opens its `execute_tool <name>` span inside call_next(), around the function body only, so the
middleware runs in the span around it (invoke_agent when the Agent is traced). Linking:

- signed metadata: vernot.trace_id and vernot.span_id (the span active when the call was signed),
  vernot.tool_use_id (the call id, the same value as gen_ai.tool.call.id on the execute_tool span);
- on that span: a finished child span `vernot.receipt` per record, with gen_ai.tool.call.id, vernot.record
  (call or result), vernot.trail_id, vernot.wire_sha256 and, once stamped, vernot.receipt_id and vernot.stamp_hash.

With stamp="required" a call that cannot be stamped never reaches the function: the middleware raises
MiddlewareTermination, so the run stops with BLOCKED_TEXT as that call's result, and the reason is in `blocked`.
No arguments or results go on spans. Check a trail later with vernot.trail.verify_trail.
"""
from __future__ import annotations

import asyncio
from functools import partial
from typing import Any, Awaitable, Callable, Optional

from agent_framework import FunctionInvocationContext, FunctionMiddleware, MiddlewareTermination

from .anthropic import TOOL_USE_ID_META_KEY, _check, _err, _stamp_attrs
from .message import VernotError
from .otel import _UNSET, _active_span, _otel_trace, read_trace_context, trace_metadata
from .sdk import Vernot
from .tool_refused import ToolRefusedError
from .stamp import Stamper
from .trail import StampMode, Trail

__all__ = ["VernotFunctionMiddleware", "TOOL_USE_ID_META_KEY", "BLOCKED_TEXT"]

BLOCKED_TEXT = "Vernot: the call could not be stamped, so the function did not run"


def _plain(x: Any) -> Any:
    """Agent Framework Content (and lists of it) as dicts; anything else unchanged."""
    if isinstance(x, (list, tuple)):
        return [_plain(i) for i in x]
    to_dict = getattr(x, "to_dict", None)
    if callable(to_dict) and not isinstance(x, (dict, str)):
        try:
            return to_dict()
        except Exception:
            return x
    return x


class VernotFunctionMiddleware(FunctionMiddleware):
    """Agent Framework function middleware that writes a signed VERNOT trail.
    Pass it in Agent(..., middleware=[...]) or a chat client's middleware."""

    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 redactable: bool = False, meta: Optional[dict[str, str]] = None,
                 allow_trace_ids_to_cloud: bool = False, api: Any = _UNSET):
        if trail is None:
            if v is None:
                raise TypeError("VernotFunctionMiddleware: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        _check(trail, allow_trace_ids_to_cloud)
        self.trail = trail
        self.meta = dict(meta or {})
        self.blocked: list[str] = []
        self._api = api

    def output(self, output: Any, agent: str = "") -> dict[str, Any]:
        """Records the agent's final answer."""
        return self.trail.output(output, agent=agent)

    async def _record(self, fn: Callable[..., dict[str, Any]], *args: Any) -> dict[str, Any]:
        if self.trail.stamper is not None and self.trail.stamp_mode == "required":
            return await asyncio.to_thread(fn, *args)  # a blocking stamp must not stall the event loop
        return fn(*args)

    async def _call(self, *args: Any, **kw: Any) -> dict[str, Any]:
        if self.trail.stamp_mode == "required":
            return await self._record(partial(self.trail.call, **kw), *args)
        return await self.trail.acall(*args, **kw)

    async def process(self, context: FunctionInvocationContext, call_next: Callable[[], Awaitable[None]]) -> None:
        api = _otel_trace() if self._api is _UNSET else self._api
        span = _active_span(api)
        name = str(getattr(context.function, "name", "function"))
        call_id = context.metadata.get("call_id")
        call_id = str(call_id) if call_id else ""
        key: Any = call_id or object()
        meta = {**self.meta, **trace_metadata(read_trace_context(api=api)),
                **({TOOL_USE_ID_META_KEY: call_id} if call_id else {})}
        try:
            rec = await self._call(key, name, context.arguments, meta)
        except VernotError as e:
            self.blocked.append(f"{name}: {e}")
            if isinstance(e, ToolRefusedError):  # the model reads why, and the run goes on
                context.result = str(e)
                return
            context.result = BLOCKED_TEXT
            raise MiddlewareTermination(BLOCKED_TEXT, result=BLOCKED_TEXT) from e
        self._link(rec, "call", call_id, span, api)
        try:
            await call_next()
        except MiddlewareTermination as e:
            out = context.result if context.result is not None else e.result
            r = await self._record(self.trail.result, key, _plain(out), False, meta)
            self._link(r, "result", call_id, span, api)
            raise
        except BaseException as e:
            r = await self._record(self.trail.result, key, _err(e), True, meta)
            self._link(r, "result", call_id, span, api)
            raise
        r = await self._record(self.trail.result, key, _plain(context.result), False, meta)
        self._link(r, "result", call_id, span, api)

    def _link(self, rec: dict[str, Any], which: str, call_id: str, span: Any, api: Any) -> None:
        """A finished vernot.receipt child span of `span` once the record is final (stamped or not)."""
        if self.trail.stamper is None or span is None or api is None:
            return
        try:
            sc = span.get_span_context()
        except Exception:
            return

        def emit(r: dict[str, Any]) -> None:
            if "stamp" not in r:
                return
            try:
                ctx = api.set_span_in_context(api.NonRecordingSpan(sc))
                attrs = {"vernot.record": which, "vernot.trail_id": self.trail.trail_id,
                         "vernot.wire_sha256": r["wire_sha256"], **_stamp_attrs(r, "")}
                if call_id:
                    attrs["gen_ai.tool.call.id"] = call_id
                api.get_tracer("vernot").start_span("vernot.receipt", context=ctx, attributes=attrs).end()
            except Exception:
                pass  # never break the run

        self.trail.on_settled(rec, emit)
