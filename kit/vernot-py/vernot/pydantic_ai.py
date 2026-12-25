# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for PydanticAI: every tool call and tool result is signed by the agent's key,
chained, and optionally stamped, as a PydanticAI capability.

    from vernot.pydantic_ai import VernotCapability
    cap = VernotCapability(v, path="trail.jsonl")
    agent = Agent("...", capabilities=[cap])
    result = await agent.run("..."); cap.output(result.output)

This signs and stamps; it holds or approves nothing. `before_call(name, args)` is the one hook point: it runs
after the call is signed and before the tool, and anything it raises (ModelRetry, ApprovalRequired, ...) is
PydanticAI's own control flow; the paid gateway plugs in there. With stamp="required" a tool does not run
unless its call was stamped (the model is told to retry). Check a trail with vernot.trail.verify_trail.

Tracing: when PydanticAI is instrumented (the Instrumentation capability or agent.instrument), each tool runs
inside its tool span (`execute_tool <name>`), which is current in wrap_tool_execute. Each signed record
then carries vernot.trace_id and vernot.span_id (that span) and vernot.tool_call_id (the span's
gen_ai.tool.call.id), and the span gets vernot.trail_id, vernot.call_sha256, vernot.result_sha256 and, once
stamped, vernot.receipt_id / vernot.result_receipt_id (a stamp that lands after the span ended arrives as a
`vernot.receipt` child span). With no span, TRACEPARENT is used if set. Stamps stay blind by default; with a
Stamper that sends full messages the trace ids are left out unless allow_trace_ids_to_cloud=True.
api=None turns the span link off.
"""
from __future__ import annotations

from typing import Any, Callable, Optional

from pydantic_ai.capabilities import AbstractCapability
from pydantic_ai.exceptions import ApprovalRequired, CallDeferred, ModelRetry, SkipToolExecution

from .anthropic import _link, _set
from .message import VernotError
from .otel import _UNSET, _active_span, _otel_trace, read_trace_context, trace_metadata
from .sdk import Vernot
from .tool_refused import refusal_text
from .stamp import Stamper
from .trail import StampMode, Trail

__all__ = ["VernotCapability", "TOOL_CALL_ID_META_KEY"]

TOOL_CALL_ID_META_KEY = "vernot.tool_call_id"


class VernotCapability(AbstractCapability[Any]):
    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 redactable: bool = False, before_call: Optional[Callable[[str, Any], None]] = None,
                 allow_trace_ids_to_cloud: bool = False, api: Any = _UNSET):
        if trail is None:
            if v is None:
                raise TypeError("VernotCapability: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        self.trail = trail
        self._before = before_call
        self._api = api
        st = trail.stamper
        # Trace ids go into the signed message; keep them off a full (non blind) stamp unless allowed.
        self._trace_ids = st is None or getattr(st, "blind", True) or allow_trace_ids_to_cloud

    def _span_link(self, tool_call_id: Optional[str]) -> tuple[dict[str, str], Any, Any]:
        api = _otel_trace() if self._api is _UNSET else self._api
        span = _active_span(api)
        meta = trace_metadata(read_trace_context(api=api)) if self._trace_ids else {}
        if tool_call_id:
            meta[TOOL_CALL_ID_META_KEY] = tool_call_id
        return meta, span, api

    async def wrap_tool_execute(self, ctx, *, call, tool_def, args, handler):
        key = call.tool_call_id
        meta, span, api = self._span_link(key)
        try:
            rec = await self.trail.acall(key, call.tool_name, args, meta, _spend=(call.tool_name, args))
        except VernotError as e:
            raise ModelRetry(refusal_text(e, f"Vernot could not stamp this call, so it did not run: {e}")) from e
        _set(span, {"vernot.trail_id": self.trail.trail_id, "vernot.call_sha256": rec["wire_sha256"]})
        _link(self.trail, rec, "call", span, api)
        try:
            if self._before:
                self._before(call.tool_name, args)
            out = await handler(args)
        except ApprovalRequired:
            self.trail._give_back(key)  # it runs, and counts, when a person approves
            raise
        except (CallDeferred, SkipToolExecution):
            raise
        except BaseException as e:
            self._result(key, f"{type(e).__name__}: {e}", True, meta, span, api)
            raise
        self._result(key, out, False, meta, span, api)
        return out

    def _result(self, key: Any, out: Any, is_error: bool, meta: dict[str, str], span: Any, api: Any) -> None:
        rec = self.trail.result(key, out, is_error, meta)
        _set(span, {"vernot.result_sha256": rec["wire_sha256"]})
        _link(self.trail, rec, "result", span, api)

    def output(self, output: Any, agent: str = "") -> dict[str, Any]:
        return self.trail.output(output, agent=agent)
