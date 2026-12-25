# SPDX-License-Identifier: Apache-2.0
"""VERNOT for Semantic Kernel (`semantic-kernel`, Python): every kernel function the model calls is signed by the
agent's key into a hash-chained Trail, optionally stamped, and linked both ways with Semantic Kernel's
`execute_tool <plugin-function>` span.

    from semantic_kernel import Kernel
    from vernot.semantic_kernel import VernotKernelFilter

    vf = VernotKernelFilter(v, path="trail.jsonl", stamper=stamper, stamp="required")
    vf.register(kernel)          # after your own filters
    ...  # chat completion with FunctionChoiceBehavior.Auto(), or kernel.invoke(...)
    vf.output(answer)

register() adds two filters. The AUTO_FUNCTION_INVOCATION filter passes the model's call id inward and stops the
loop when a call is blocked. The FUNCTION_INVOCATION filter runs inside Semantic Kernel's execute_tool span,
around the function itself, and signs the call before it and the result after it:

- signed metadata: vernot.trace_id and vernot.span_id (the execute_tool span), vernot.tool_use_id (the call id,
  the same value as gen_ai.tool.call.id on that span), plus any `meta` you pass;
- on the span: vernot.trail_id, vernot.call_sha256, vernot.result_sha256, and vernot.receipt_id /
  vernot.result_receipt_id once stamped (stamp="required"), else a child span `vernot.receipt` per record.

With stamp="required" a call that cannot be stamped never reaches the function. Called by the model: its result
is BLOCKED_TEXT, the auto invocation loop terminates, and the reason is in `blocked`. Called with kernel.invoke:
it raises KernelInvokeException caused by VernotError("stamp_failed"). No arguments or results go on spans. Check a trail with verify_trail.
"""
from __future__ import annotations

import asyncio
import contextvars
from functools import partial
from typing import Any, Awaitable, Callable, Optional

from semantic_kernel import Kernel
from semantic_kernel.filters import AutoFunctionInvocationContext, FilterTypes, FunctionInvocationContext

from .anthropic import TOOL_USE_ID_META_KEY, _check, _err, _link, _set
from .message import VernotError
from .otel import _UNSET, _active_span, _otel_trace, read_trace_context, trace_metadata
from .sdk import Vernot
from .tool_refused import ToolRefusedError
from .stamp import Stamper
from .trail import StampMode, Trail

__all__ = ["VernotKernelFilter", "TOOL_USE_ID_META_KEY", "BLOCKED_TEXT"]

BLOCKED_TEXT = "Vernot: the call could not be stamped, so the function did not run"


class _Pending:
    """The model's call, handed from the auto filter to the function filter."""

    def __init__(self, call_id: str):
        self.call_id, self.taken, self.blocked = call_id, False, False
        self.refusal: Optional[str] = None


_PENDING: contextvars.ContextVar[Optional[_Pending]] = contextvars.ContextVar("vernot_sk_pending", default=None)


def _args(arguments: Any) -> dict[str, Any]:
    """KernelArguments without its execution settings."""
    try:
        return {str(k): v for k, v in dict(arguments or {}).items()}
    except Exception:
        return {}


class VernotKernelFilter:
    """Semantic Kernel filters that write a signed VERNOT trail. Call register(kernel)."""

    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 redactable: bool = False, meta: Optional[dict[str, str]] = None,
                 allow_trace_ids_to_cloud: bool = False, api: Any = _UNSET):
        if trail is None:
            if v is None:
                raise TypeError("VernotKernelFilter: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        _check(trail, allow_trace_ids_to_cloud)
        self.trail = trail
        self.meta = dict(meta or {})
        self.blocked: list[str] = []
        self._api = api

    def register(self, kernel: Kernel) -> Kernel:
        """Adds both filters to the kernel. Register after your own filters, so this one runs closest to the
        function and signs the arguments it really gets."""
        kernel.add_filter(FilterTypes.AUTO_FUNCTION_INVOCATION, self.auto_function_invocation)
        kernel.add_filter(FilterTypes.FUNCTION_INVOCATION, self.function_invocation)
        return kernel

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

    async def auto_function_invocation(self, context: AutoFunctionInvocationContext,
                                       next: Callable[[Any], Awaitable[None]]) -> None:
        fcc = context.function_call_content
        p = _Pending(str(getattr(fcc, "id", "") or ""))
        token = _PENDING.set(p)
        try:
            await next(context)
        finally:
            _PENDING.reset(token)
        if p.blocked:
            if context.function_result is not None:
                context.function_result.value = p.refusal or BLOCKED_TEXT
            context.terminate = p.refusal is None  # after a spending limit refusal the model reads why and goes on

    async def function_invocation(self, context: FunctionInvocationContext,
                                  next: Callable[[Any], Awaitable[None]]) -> None:
        api = _otel_trace() if self._api is _UNSET else self._api
        span = _active_span(api)
        p = _PENDING.get()
        if p is not None and p.taken:
            p = None  # a function called from inside the tool is not the model's call
        if p is not None:
            p.taken = True
        call_id = p.call_id if p is not None else ""
        name = str(context.function.fully_qualified_name)
        key: Any = call_id or object()
        meta = {**self.meta, **trace_metadata(read_trace_context(api=api)),
                **({TOOL_USE_ID_META_KEY: call_id} if call_id else {})}
        trail = self.trail
        try:
            args = _args(context.arguments)
            # A limit may name the function with its plugin (shop-buy) or without (buy).
            listed = name if trail.limit is None or trail.limit.covers(name) else str(context.function.name)
            rec = await self._call(key, name, args, meta, _spend=(listed, args))
        except VernotError as e:
            self.blocked.append(f"{name}: {e}")
            if p is not None:
                p.blocked = True
                p.refusal = str(e) if isinstance(e, ToolRefusedError) else None
            _set(span, {"vernot.trail_id": trail.trail_id, "vernot.stamp_status": "failed"})
            raise
        _set(span, {"vernot.trail_id": trail.trail_id, "vernot.call_sha256": rec["wire_sha256"]})
        _link(trail, rec, "call", span, api)
        try:
            await next(context)
        except BaseException as e:
            self._done(await self._record(trail.result, key, _err(e), True, meta), span, api)
            raise
        res = context.result
        self._done(await self._record(trail.result, key, getattr(res, "value", res), False, meta), span, api)

    def _done(self, r: dict[str, Any], span: Any, api: Any) -> None:
        _set(span, {"vernot.result_sha256": r["wire_sha256"]})
        _link(self.trail, r, "result", span, api)
