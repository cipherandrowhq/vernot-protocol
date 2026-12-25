# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for LangChain and LangGraph: every tool call, tool result and final answer
is signed by the agent's key, chained, and optionally stamped.

    from vernot.langchain import VernotCallbackHandler
    h = VernotCallbackHandler(v, path="trail.jsonl")
    agent.invoke({"messages": [...]}, config={"callbacks": [h]})
    h.flush()

Signed into each tool record's metadata: vernot.tool_call_id (the model's tool call id, the same id as
the ToolMessage's tool_call_id), vernot.langchain.run_id, vernot.langchain.parent_run_id and
vernot.langchain.trace_id (the root run id, which LangSmith uses as the trace id), the LangGraph
thread_id, node and step when present, and vernot.trace_id / vernot.span_id when an OTel span is current
(else TRACEPARENT). With a stamper and a current span, each receipt goes on a finished child span
vernot.receipt. LangChain has no supported way for a handler to add metadata to a run after it started,
so receipt ids are not written back to LangSmith runs.

stamp="required": the handler sets raise_error and run_inline, so LangChain calls it on the thread that
runs the tool and re-raises its error; a tool whose call was not stamped does not run. In an async graph
the stamp is a blocking HTTP call on the event loop. A trail whose Stamper sends full messages is refused
unless allow_trace_ids_to_cloud=True. Check a trail later with vernot.trail.verify_trail.
"""
from __future__ import annotations

import functools
import inspect
import logging
import sys
import threading
from typing import Any, Optional
from uuid import UUID

from langchain_core.callbacks import BaseCallbackHandler

from .otel import _UNSET, _active_span, _otel_trace, read_trace_context, receipt_facts, trace_metadata
from .sdk import Vernot
from .stamp import Stamper
from .tool_refused import ToolRefusedError
from .trail import StampMode, Trail, _on_loop

__all__ = ["VernotCallbackHandler", "TOOL_CALL_ID_META_KEY", "LC_RUN_ID_META_KEY", "LC_PARENT_RUN_ID_META_KEY",
           "LC_TRACE_ID_META_KEY"]

TOOL_CALL_ID_META_KEY = "vernot.tool_call_id"
LC_RUN_ID_META_KEY = "vernot.langchain.run_id"
LC_PARENT_RUN_ID_META_KEY = "vernot.langchain.parent_run_id"
LC_TRACE_ID_META_KEY = "vernot.langchain.trace_id"
_LG_KEYS = (("thread_id", "vernot.langgraph.thread_id"), ("langgraph_node", "vernot.langgraph.node"),
            ("langgraph_step", "vernot.langgraph.step"))


def _final_output(outputs: Any) -> Any:
    """The last message of a LangGraph state, or the chain's outputs as they are."""
    if isinstance(outputs, dict) and isinstance(outputs.get("messages"), list) and outputs["messages"]:
        last = outputs["messages"][-1]
        return getattr(last, "content", last)
    return outputs


def _quiet(fn: Any) -> Any:
    """Logs an error of ours, as LangChain does without raise_error, unless it has to stop the tool."""
    def failed(self: Any, e: Exception) -> None:
        if self._strict or isinstance(e, ToolRefusedError):
            raise e
        logging.getLogger("vernot").warning("%s: %s", fn.__name__.lstrip("_"), e)

    if inspect.iscoroutinefunction(fn):
        @functools.wraps(fn)
        async def arun(self: Any, *args: Any, **kwargs: Any) -> None:
            try:
                await fn(self, *args, **kwargs)
            except Exception as e:
                failed(self, e)
        return arun

    @functools.wraps(fn)
    def run(self: Any, *args: Any, **kwargs: Any) -> None:
        try:
            fn(self, *args, **kwargs)
        except Exception as e:
            failed(self, e)
    return run


class VernotCallbackHandler(BaseCallbackHandler):
    """A LangChain callback handler that writes a signed VERNOT trail. Pass it in `callbacks`."""

    run_inline = True  # keep call order: sign on the thread that runs the tool

    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 record_output: bool = True, redactable: bool = False, allow_trace_ids_to_cloud: bool = False,
                 api: Any = _UNSET):
        if trail is None:
            if v is None:
                raise TypeError("VernotCallbackHandler: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        st = trail.stamper
        if st is not None and not getattr(st, "blind", True) and not allow_trace_ids_to_cloud:
            raise ValueError("trace_ids_need_blind: this trail's Stamper sends full messages, so the run and trace ids "
                             "would reach VERNOT Cloud; stamp blind or pass allow_trace_ids_to_cloud=True")
        self.trail = trail
        self.record_output = record_output
        self._api = api
        self._lock = threading.Lock()
        self._parents: dict[UUID, Optional[UUID]] = {}
        self._tool_meta: dict[UUID, dict[str, str]] = {}
        # LangChain must see the errors that stop a tool. With stop_check alone that is only a refusal: _quiet logs the rest.
        self._strict = (trail.stamp_mode == "required" and trail.stamper is not None) or trail.limit is not None
        self.raise_error = self._strict or trail._stop is not None

    def flush(self, timeout: Optional[float] = None) -> None:
        """Waits for background stamps (and so their vernot.receipt spans) and file writes."""
        self.trail.flush(timeout)

    # ─── helpers ──────────────────────────────────────────────────────────

    def _root(self, run_id: UUID, parent_run_id: Optional[UUID]) -> UUID:
        rid, p, n = run_id, parent_run_id, 0
        with self._lock:
            while p is not None and n < 1000:
                rid, p, n = p, self._parents.get(p), n + 1
        return rid

    def _otel(self) -> tuple[dict[str, str], Any, Any]:
        api = _otel_trace() if self._api is _UNSET else self._api
        t = read_trace_context(api=api)
        return trace_metadata(t), (_active_span(api) if t is not None and t.source == "otel" else None), api

    def _link(self, rec: dict[str, Any], which: str, meta: dict[str, str], span: Any, api: Any) -> None:
        """Emits a finished vernot.receipt span under `span` once the record's stamp lands."""
        if self.trail.stamper is None or span is None or api is None:
            return
        try:
            sc = span.get_span_context()
        except Exception:
            return
        trail_id = self.trail.trail_id

        def emit(r: dict[str, Any]) -> None:
            st = r.get("stamp")
            if not st:
                return
            try:
                f = receipt_facts(st.get("receipt")) if st.get("status") == "stamped" else {}
                attrs = {"vernot.record": which, "vernot.trail_id": trail_id, "vernot.wire_sha256": r["wire_sha256"],
                         "vernot.stamp_status": str(st.get("status"))}
                attrs.update({f"vernot.{k}": val for k, val in f.items()})
                attrs.update({k: meta[k] for k in (TOOL_CALL_ID_META_KEY, LC_RUN_ID_META_KEY) if k in meta})
                ctx = api.set_span_in_context(api.NonRecordingSpan(sc))
                api.get_tracer("vernot").start_span("vernot.receipt", context=ctx, attributes=attrs).end()
            except Exception:
                pass  # tracing never breaks the trail

        self.trail.on_settled(rec, emit)

    # ─── callbacks ────────────────────────────────────────────────────────

    def on_chain_start(self, serialized: Any, inputs: Any, *, run_id: UUID, parent_run_id: Optional[UUID] = None,
                       **kwargs: Any) -> None:
        with self._lock:
            self._parents[run_id] = parent_run_id

    def on_chain_error(self, error: BaseException, *, run_id: UUID, **kwargs: Any) -> None:
        with self._lock:
            self._parents.pop(run_id, None)

    @_quiet
    def _tool_start(self, serialized: dict[str, Any], input_str: str, **kw: Any) -> None:
        name, args, meta, span, api = self._tool_call(serialized, input_str, **kw)
        self._link(self.trail.call(kw["run_id"], name, args, meta), "call", meta, span, api)

    @_quiet
    async def _atool_start(self, serialized: dict[str, Any], input_str: str, **kw: Any) -> None:
        name, args, meta, span, api = self._tool_call(serialized, input_str, **kw)
        self._link(await self.trail.acall(kw["run_id"], name, args, meta), "call", meta, span, api)

    @property
    def on_tool_start(self) -> Any:  # type: ignore[override]
        """LangChain's async code awaits this one, so the event loop runs on while the call hears whether the agent was
        stopped. Everyone else (invoke() inside a loop, a handler of your own that calls this one) gets the plain one."""
        awaited = _on_loop() and sys._getframe(1).f_code.co_name == "_ahandle_event_for_handler"
        return self._atool_start if awaited else self._tool_start

    def _tool_call(self, serialized: dict[str, Any], input_str: str, *, run_id: UUID,
                   parent_run_id: Optional[UUID] = None, inputs: Optional[dict[str, Any]] = None,
                   metadata: Optional[dict[str, Any]] = None, tool_call_id: Optional[str] = None,
                   **kwargs: Any) -> tuple[str, Any, dict[str, str], Any, Any]:
        name = (serialized or {}).get("name") or kwargs.get("name") or "tool"
        meta: dict[str, str] = {}
        if tool_call_id:
            meta[TOOL_CALL_ID_META_KEY] = str(tool_call_id)
        meta[LC_RUN_ID_META_KEY] = str(run_id)
        if parent_run_id is not None:
            meta[LC_PARENT_RUN_ID_META_KEY] = str(parent_run_id)
        meta[LC_TRACE_ID_META_KEY] = str(self._root(run_id, parent_run_id))
        for k, mk in _LG_KEYS:
            if (metadata or {}).get(k) is not None:
                meta[mk] = str(metadata[k])  # type: ignore[index]
        tmeta, span, api = self._otel()
        meta.update(tmeta)
        with self._lock:
            self._tool_meta[run_id] = meta
        return name, inputs if isinstance(inputs, dict) else {"input": input_str}, meta, span, api

    def _result(self, run_id: UUID, output: Any, is_error: bool) -> None:
        with self._lock:
            meta = self._tool_meta.pop(run_id, {})
        tmeta, span, api = self._otel()
        meta = {**meta, **tmeta}
        rec = self.trail.result(run_id, output, is_error=is_error, meta=meta)
        self._link(rec, "result", meta, span, api)

    @_quiet
    def on_tool_end(self, output: Any, *, run_id: UUID, parent_run_id: Optional[UUID] = None, **kwargs: Any) -> None:
        self._result(run_id, getattr(output, "content", output), getattr(output, "status", "") == "error")

    @_quiet
    def on_tool_error(self, error: BaseException, *, run_id: UUID, parent_run_id: Optional[UUID] = None, **kwargs: Any) -> None:
        self._result(run_id, f"{type(error).__name__}: {error}", True)

    @_quiet
    def on_chain_end(self, outputs: Any, *, run_id: UUID, parent_run_id: Optional[UUID] = None, **kwargs: Any) -> None:
        with self._lock:
            self._parents.pop(run_id, None)
        if self.record_output and parent_run_id is None:
            _, span, api = self._otel()
            rec = self.trail.output(_final_output(outputs))
            self._link(rec, "output", {LC_RUN_ID_META_KEY: str(run_id)}, span, api)
