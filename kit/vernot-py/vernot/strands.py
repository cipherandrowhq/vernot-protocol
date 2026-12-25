# SPDX-License-Identifier: Apache-2.0
"""VERNOT for Strands Agents (`strands-agents`): every tool call and tool result an Agent runs is signed by the
agent's key into a hash-chained Trail, optionally stamped, and linked both ways with the Strands tool span.

    from strands import Agent
    from vernot.strands import VernotStrandsHooks

    hooks = VernotStrandsHooks(v, path="trail.jsonl", stamper=stamper, stamp="required")
    agent = Agent(model=model, tools=[quote], hooks=[hooks])

On BeforeToolCallEvent the hook swaps event.selected_tool for a signing wrapper around it. Strands opens its
`execute_tool <name>` span only around the tool itself (after BeforeToolCallEvent, closed before
AfterToolCallEvent), so the wrapper signs the call and the result inside that span:

- signed metadata: vernot.trace_id and vernot.span_id (the execute_tool span), vernot.tool_use_id (Strands'
  toolUseId), plus any `meta` you pass (vernot.agentcore uses it for the AgentCore session id);
- on the span: vernot.trail_id, vernot.call_sha256, vernot.result_sha256, and vernot.receipt_id /
  vernot.result_receipt_id once stamped (stamp="required"), else a child span `vernot.receipt` per record.

With stamp="required" a call that cannot be stamped never reaches the tool: the model gets an error tool result
and the reason is in `blocked`. AfterInvocationEvent records the agent's final answer (record_output=False skips).
Register this hook after any hook that replaces selected_tool, so it signs the tool that really runs.
No tool arguments or results go on spans. Check a trail later with vernot.trail.verify_trail.
"""
from __future__ import annotations

import asyncio
from functools import partial
import inspect
from typing import Any, Optional

from strands.hooks import AfterInvocationEvent, BeforeToolCallEvent, HookProvider, HookRegistry
from strands.interrupt import InterruptException
from strands.types._events import ToolInterruptEvent, ToolResultEvent
from strands.types.tools import AgentTool

from .anthropic import TOOL_USE_ID_META_KEY, _check, _link, _set
from .message import VernotError
from .otel import _UNSET, _active_span, _otel_trace, read_trace_context, trace_metadata
from .sdk import Vernot
from .tool_refused import refusal_text
from .stamp import Stamper
from .trail import StampMode, Trail

__all__ = ["VernotStrandsHooks", "TOOL_USE_ID_META_KEY"]

BLOCKED_TEXT = "Vernot: the call could not be stamped, so the tool did not run"


def _var_kw(fn: Any) -> bool:
    try:
        return any(p.kind is inspect.Parameter.VAR_KEYWORD for p in inspect.signature(fn).parameters.values())
    except (TypeError, ValueError):
        return False


def _output(result: Any) -> tuple[Any, bool]:
    if isinstance(result, dict) and "content" in result:
        return result.get("content"), result.get("status") == "error"
    return result, False


class VernotStrandsHooks(HookProvider):
    """A Strands HookProvider that writes a signed VERNOT trail. Pass it in Agent(..., hooks=[...])."""

    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 redactable: bool = False, record_output: bool = True, meta: Optional[dict[str, str]] = None,
                 allow_trace_ids_to_cloud: bool = False, api: Any = _UNSET):
        if trail is None:
            if v is None:
                raise TypeError("VernotStrandsHooks: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        _check(trail, allow_trace_ids_to_cloud)
        self.trail = trail
        self.record_output = record_output
        self.meta = dict(meta or {})
        self.blocked: list[str] = []
        self._api = api

    def register_hooks(self, registry: HookRegistry, **kwargs: Any) -> None:
        registry.add_callback(BeforeToolCallEvent, self._before_tool)
        registry.add_callback(AfterInvocationEvent, self._after_invocation)

    def _before_tool(self, event: BeforeToolCallEvent) -> None:
        tool = event.selected_tool
        if tool is not None and not isinstance(tool, _SignedTool):
            event.selected_tool = _SignedTool(tool, self)

    def _after_invocation(self, event: AfterInvocationEvent) -> None:
        if self.record_output and event.result is not None:
            name = getattr(event.agent, "name", "") or ""
            self.trail.output(str(event.result).strip(), agent=str(name))

    def output(self, output: Any, agent: str = "") -> dict[str, Any]:
        """Records a final answer yourself (with record_output=False)."""
        return self.trail.output(output, agent=agent)

    async def _record(self, fn: Any, *args: Any) -> dict[str, Any]:
        if self.trail.stamper is not None and self.trail.stamp_mode == "required":
            return await asyncio.to_thread(fn, *args)  # a blocking stamp must not stall other tools
        return fn(*args)

    async def _call(self, *args: Any, **kw: Any) -> dict[str, Any]:
        if self.trail.stamp_mode == "required":
            return await self._record(partial(self.trail.call, **kw), *args)
        return await self.trail.acall(*args, **kw)


class _SignedTool(AgentTool):
    """The selected tool, signing its call and result inside the execute_tool span."""

    def __init__(self, inner: AgentTool, hooks: VernotStrandsHooks):
        super().__init__()
        self._inner, self._h = inner, hooks

    @property
    def tool_name(self) -> str:
        return self._inner.tool_name

    @property
    def tool_spec(self) -> Any:
        return self._inner.tool_spec

    @property
    def tool_type(self) -> str:
        return self._inner.tool_type

    @property
    def is_dynamic(self) -> bool:
        return self._inner.is_dynamic

    def get_display_properties(self) -> dict[str, str]:
        return self._inner.get_display_properties()

    async def stream(self, tool_use: Any, invocation_state: dict[str, Any], **kwargs: Any) -> Any:
        h, trail = self._h, self._h.trail
        api = _otel_trace() if h._api is _UNSET else h._api
        span = _active_span(api)
        use_id = str(tool_use.get("toolUseId") or "")
        key: Any = use_id or object()
        meta = {**h.meta, **trace_metadata(read_trace_context(api=api)),
                **({TOOL_USE_ID_META_KEY: use_id} if use_id else {})}
        try:
            rec = await h._call(key, tool_use.get("name", self.tool_name), tool_use.get("input") or {}, meta)
        except VernotError as e:
            h.blocked.append(f"{tool_use.get('name')}: {e}")
            _set(span, {"vernot.trail_id": trail.trail_id, "vernot.stamp_status": "failed"})
            yield ToolResultEvent({"toolUseId": use_id, "status": "error", "content": [{"text": refusal_text(e, BLOCKED_TEXT)}]},
                                  exception=e)
            return
        _set(span, {"vernot.trail_id": trail.trail_id, "vernot.call_sha256": rec["wire_sha256"]})
        _link(trail, rec, "call", span, api)

        async def done(result: Any) -> None:
            out, is_error = _output(result)
            r = await h._record(trail.result, key, out, is_error, meta)
            _set(span, {"vernot.result_sha256": r["wire_sha256"]})
            _link(trail, r, "result", span, api)

        kw = kwargs if _var_kw(self._inner.stream) else {k: v for k, v in kwargs.items() if k != "_tool_context"}
        last, any_event = None, False
        try:
            async for ev in self._inner.stream(tool_use, invocation_state, **kw):
                if isinstance(ev, ToolInterruptEvent):
                    trail._give_back(key)  # the tool starts again, and counts, once it is answered
                    yield ev  # no result yet: the call stays open
                    return
                if isinstance(ev, ToolResultEvent):
                    await done(ev.tool_result)  # before yielding: the executor stops reading after a result
                    yield ev
                    return
                yield ev
                last, any_event = ev, True
        except InterruptException:
            trail._give_back(key)
            raise
        except Exception as e:
            await done({"status": "error", "content": [{"text": f"Error: {e}"}]})
            raise
        if any_event:
            await done(last)  # a plain tool's last value is its result
        else:
            await done({"status": "error", "content": [{"text": f"Tool '{tool_use.get('name')}' did not return a result"}]})
