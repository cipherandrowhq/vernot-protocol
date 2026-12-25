# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for the OpenAI Agents SDK: every tool call, tool result, handoff and final
answer is signed by the agent's key, chained, and optionally stamped.

    from vernot.openai_agents import VernotRunHooks
    result = await Runner.run(agent, "Quote Chicago to Dallas", hooks=VernotRunHooks(v, path="trail.jsonl"))

With stamp="required" a tool does not run unless its call was stamped: the hook raises and the
run stops. Check a trail later with vernot.trail.verify_trail.

Tracing (on unless link_trace=False): the SDK runs these hooks inside the tool's function span.
Each signed tool call and result carries vernot.openai_trace_id and vernot.openai_span_id (the
SDK's own ids, trace_... and span_..., kept apart from vernot.trace_id / vernot.span_id, which
hold W3C ids) and vernot.tool_call_id. Back on the trace, each of those records adds a finished
custom span `vernot.receipt` under the function span: data record, trail_id, wire_sha256,
tool_call_id and, when a Stamper is set, stamp_status, receipt_id and stamp_hash. With
stamp="required" the call's span is there before the tool runs; otherwise each one is emitted
when its stamp lands (call trail.flush() before the run's traces are shut down). No arguments or
results go on spans. A Stamper that sends full messages is refused unless
allow_trace_ids_to_cloud=True, because the ids would reach VERNOT Cloud.

The hooks do not depend on the model: Grok through xAI's OpenAI compatible API
(OpenAIChatCompletionsModel with AsyncOpenAI(base_url="https://api.x.ai/v1")) works the same.
"""
from __future__ import annotations

import json
from typing import Any, Optional

from agents import RunHooks
from agents.tracing import custom_span, get_current_span

from .otel import receipt_facts
from .sdk import Vernot
from .stamp import Stamper
from .trail import StampMode, Trail

__all__ = ["VernotRunHooks", "OPENAI_TRACE_ID_META_KEY", "OPENAI_SPAN_ID_META_KEY", "TOOL_CALL_ID_META_KEY"]

OPENAI_TRACE_ID_META_KEY = "vernot.openai_trace_id"
OPENAI_SPAN_ID_META_KEY = "vernot.openai_span_id"
TOOL_CALL_ID_META_KEY = "vernot.tool_call_id"


def _call_key(context: Any, tool: Any) -> Any:
    return getattr(context, "tool_call_id", None) or (id(context), getattr(tool, "name", ""))


def _arguments(context: Any) -> Any:
    raw = getattr(context, "tool_arguments", None)
    if not isinstance(raw, str):
        return {}
    try:
        return json.loads(raw)
    except ValueError:
        return {"input": raw}


def _name(x: Any) -> str:
    return str(getattr(x, "name", "") or "")


def _function_span() -> Any:
    """The SDK's current span when it is a real function span, else None."""
    try:
        span = get_current_span()
        if span is None or span.export() is None:
            return None  # no trace, or tracing disabled (a NoOpSpan exports None)
        return span if getattr(span.span_data, "type", None) == "function" else None
    except Exception:
        return None


def _receipt_data(trail: Trail, rec: dict[str, Any], which: str, call_id: Optional[str]) -> dict[str, Any]:
    data: dict[str, Any] = {"record": which, "trail_id": trail.trail_id, "wire_sha256": rec["wire_sha256"]}
    if call_id:
        data["tool_call_id"] = call_id
    st = rec.get("stamp")
    if st:
        data["stamp_status"] = str(st.get("status"))
        if st.get("status") == "stamped":
            data.update(receipt_facts(st.get("receipt")))
    return data


class VernotRunHooks(RunHooks):
    """RunHooks that write a signed VERNOT trail. Pass as Runner.run(..., hooks=VernotRunHooks(v))."""

    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 record_output: bool = True, redactable: bool = False, link_trace: bool = True,
                 allow_trace_ids_to_cloud: bool = False):
        if trail is None:
            if v is None:
                raise TypeError("VernotRunHooks: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        st = trail.stamper
        if link_trace and st is not None and not getattr(st, "blind", True) and not allow_trace_ids_to_cloud:
            raise ValueError("trace_ids_need_blind: this trail's Stamper sends full messages, so the trace ids would "
                             "reach VERNOT Cloud; stamp blind, pass allow_trace_ids_to_cloud=True or link_trace=False")
        self.trail = trail
        self.record_output = record_output
        self.link_trace = link_trace
        self._spans: dict[Any, Any] = {}  # call key -> the function span it ran in

    def _meta(self, span: Any, call_id: Optional[str]) -> dict[str, str]:
        meta: dict[str, str] = {}
        if span is not None:
            meta[OPENAI_TRACE_ID_META_KEY] = str(span.trace_id)
            meta[OPENAI_SPAN_ID_META_KEY] = str(span.span_id)
        if call_id:
            meta[TOOL_CALL_ID_META_KEY] = call_id
        return meta

    def _link(self, rec: dict[str, Any], which: str, span: Any, call_id: Optional[str]) -> None:
        """Emits a finished vernot.receipt custom span under `span` once `rec` is final."""
        if span is None:
            return
        trail = self.trail

        def emit(r: dict[str, Any]) -> None:
            try:
                child = custom_span("vernot.receipt", data=_receipt_data(trail, r, which, call_id), parent=span)
                child.start()
                child.finish()
            except Exception:
                pass  # tracing never breaks the trail

        trail.on_settled(rec, emit)

    async def on_tool_start(self, context: Any, agent: Any, tool: Any) -> None:
        key = _call_key(context, tool)
        call_id = getattr(context, "tool_call_id", None) or None
        span = _function_span() if self.link_trace else None
        rec = await self.trail.acall(key, _name(tool) or getattr(context, "tool_name", "tool"), _arguments(context),
                              self._meta(span, call_id))
        if span is not None:
            self._spans[key] = span
        self._link(rec, "call", span, call_id)

    async def on_tool_end(self, context: Any, agent: Any, tool: Any, result: Any) -> None:
        key = _call_key(context, tool)
        call_id = getattr(context, "tool_call_id", None) or None
        span = self._spans.pop(key, None) if self.link_trace else None
        if span is None and self.link_trace:
            span = _function_span()
        rec = self.trail.result(key, result, meta=self._meta(span, call_id))
        self._link(rec, "result", span, call_id)

    async def on_handoff(self, context: Any, from_agent: Any, to_agent: Any) -> None:
        self.trail.handoff(_name(from_agent), _name(to_agent))

    async def on_agent_end(self, context: Any, agent: Any, output: Any) -> None:
        if self.record_output:
            self.trail.output(output, agent=_name(agent))
