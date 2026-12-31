# SPDX-License-Identifier: Apache-2.0
"""VERNOT for the Anthropic Python SDK (`anthropic`) and its OpenTelemetry spans: each tool call and tool result
Claude asks for is signed into a Trail, and the trail records and the Claude spans point at each other.

    trail = Trail(v, stamper=stamper, stamp="required")
    # Messages API tool runner
    client.beta.messages.tool_runner(model=..., messages=..., tools=vernot_claude_tools([get_weather], trail)).until_done()
    # Managed Agents: tools your code runs for a session
    client.beta.sessions.events.tool_runner(session.id, tools=vernot_claude_tools(tools, trail, session_id=session.id))
    # Your own loop over tool_use blocks or agent.custom_tool_use events. It raises, and runs nothing, for an event
    # the permission policy denied or holds for a person (pass confirmed=True once you allowed it).
    result = run_claude_tool_use(trail, event, lambda args: lookup(**args), session_id=session.id)

The SDK tool runners call each tool with their tool span (`anthropic.custom_tool_use <name>`) current; the
wrapper reads the tool_use id from that span's gen_ai.tool.call.id. run_claude_tool_use starts its own
`execute_tool <name>` span when opentelemetry is installed.

Inside each signed record: vernot.trace_id and vernot.span_id (the tool span), vernot.tool_use_id and, when
given, vernot.claude_session_id. On the tool span: vernot.trail_id, vernot.call_sha256 and vernot.result_sha256,
and vernot.receipt_id / vernot.result_receipt_id once stamped. With stamp="required" the receipts land on the
tool span before the tool runs; otherwise a finished child span `vernot.receipt` carries each one when it lands.

No tool arguments or results go on spans. A trail whose Stamper sends full messages is refused unless
allow_trace_ids_to_cloud=True, because the ids would reach VERNOT Cloud. Nothing here imports anthropic.
"""
from __future__ import annotations

import asyncio
import copy
import functools
import inspect
import logging
import threading
from typing import Any, Callable, Iterable, Optional

from .otel import _UNSET, _active_span, _otel_trace, read_trace_context, receipt_facts, trace_metadata
from .tool_refused import ToolRefusedError
from .trail import Trail

__all__ = ["TOOL_USE_ID_META_KEY", "CLAUDE_SESSION_META_KEY", "vernot_claude_tools", "run_claude_tool_use",
           "arun_claude_tool_use", "claude_session_recorder", "REPORTED_BY_META_KEY", "REPORTED_BY_CLAUDE"]

TOOL_USE_ID_META_KEY = "vernot.tool_use_id"
CLAUDE_SESSION_META_KEY = "vernot.claude_session_id"
# On records of calls that Anthropic ran: this agent signed what the session's events said, it did not run the call.
REPORTED_BY_META_KEY = "vernot.reported_by"
REPORTED_BY_CLAUDE = "claude.session_events"


def _check(trail: Trail, allow_trace_ids_to_cloud: bool) -> None:
    st = trail.stamper
    if st is not None and not getattr(st, "blind", True) and not allow_trace_ids_to_cloud:
        raise ValueError("trace_ids_need_blind: this trail's Stamper sends full messages, so the trace ids would "
                         "reach VERNOT Cloud; stamp blind or pass allow_trace_ids_to_cloud=True")


def _set(span: Any, attrs: dict[str, str]) -> None:
    if span is None:
        return
    try:
        for k, val in attrs.items():
            span.set_attribute(k, val)
    except Exception:
        pass  # never break the tool


def _stamp_attrs(rec: dict[str, Any], prefix: str) -> dict[str, str]:
    st = rec.get("stamp")
    if not st:
        return {}
    out = {f"vernot.{prefix}stamp_status": str(st.get("status"))}
    if st.get("status") == "stamped":
        f = receipt_facts(st.get("receipt"))
        if "receipt_id" in f:
            out[f"vernot.{prefix}receipt_id"] = f["receipt_id"]
        if "stamp_hash" in f:
            out[f"vernot.{prefix}stamp_hash"] = f["stamp_hash"]
    return out


def _link(trail: Trail, rec: dict[str, Any], which: str, span: Any, api: Any) -> None:
    """Puts the record's stamp on the tool span if it is there now, else emits a vernot.receipt child span later."""
    if trail.stamper is None or span is None:
        return
    if "stamp" in rec:
        _set(span, _stamp_attrs(rec, "" if which == "call" else "result_"))
        return
    try:
        sc = span.get_span_context()
    except Exception:
        return

    def emit(r: dict[str, Any]) -> None:
        if api is None or "stamp" not in r:
            return
        try:
            ctx = api.set_span_in_context(api.NonRecordingSpan(sc))
            child = api.get_tracer("vernot").start_span("vernot.receipt", context=ctx, attributes={
                "vernot.record": which, "vernot.trail_id": trail.trail_id, "vernot.wire_sha256": r["wire_sha256"],
                **_stamp_attrs(r, "")})
            child.end()
        except Exception:
            pass

    trail.on_settled(rec, emit)


def _span_attr(span: Any, key: str) -> Optional[str]:
    """An attribute of a recording SDK span (opentelemetry-sdk spans expose `.attributes`), else None."""
    try:
        val = (getattr(span, "attributes", None) or {}).get(key)
        return val if isinstance(val, str) else None
    except Exception:
        return None


def _meta(use_id: Optional[str], session_id: Optional[str], api: Any) -> dict[str, str]:
    t = read_trace_context(api=api)
    return {**trace_metadata(t), **({TOOL_USE_ID_META_KEY: use_id} if use_id else {}),
            **({CLAUDE_SESSION_META_KEY: session_id} if session_id else {})}


def _err(e: BaseException) -> str:
    return f"{type(e).__name__}: {e}"


class _Run:
    """One signed tool run: call record before, result record after, both linked to `span`."""

    def __init__(self, trail: Trail, name: str, use_id: Optional[str], args: Any, session_id: Optional[str], span: Any, api: Any,
                 later: bool = False):
        self.trail, self.span, self.api, self.name = trail, span, api, name
        self.meta = _meta(use_id, session_id, api)
        self.key: Any = use_id or object()
        self.rec = rec = trail.call(self.key, name, args, self.meta, _later=later)
        _set(span, {"vernot.trail_id": trail.trail_id, "vernot.call_sha256": rec["wire_sha256"]})
        _link(trail, rec, "call", span, api)

    async def allowed(self) -> "_Run":
        """Waits, without holding up the event loop, to hear whether the agent was stopped."""
        await self.trail._allowed(self.key, self.name, self.rec, self.meta)
        for _ in range(3):  # signing can hold the loop past the caller's timeout: let that cancel this call first
            await asyncio.sleep(0)
        return self

    def cancelled(self) -> None:
        """The runner stopped waiting before the tool started, so it never ran."""
        self.trail._give_back(self.key)
        try:
            self.done("call_cancelled: Claude's tool runner stopped waiting for this call. The call did not run.", True)
        except Exception as e:  # the caller has to see its own cancellation
            logging.getLogger("vernot").error("a cancelled tool call was not fully recorded: %s", e)

    def done(self, output: Any, is_error: bool = False) -> None:
        rec = self.trail.result(self.key, output, is_error, self.meta)
        _set(self.span, {"vernot.result_sha256": rec["wire_sha256"]})
        _link(self.trail, rec, "result", self.span, self.api)


def vernot_claude_tools(tools: Iterable[Any], trail: Trail, *, session_id: Optional[str] = None,
                        allow_trace_ids_to_cloud: bool = False, api: Any = _UNSET) -> list[Any]:
    """Copies of SDK tools (@beta_tool, @beta_async_tool, builtin tools) whose call() is signed into `trail` and
    linked to the runner's tool span. Objects without call() pass through unchanged."""
    _check(trail, allow_trace_ids_to_cloud)
    out = []
    for tool in tools:
        call = getattr(tool, "call", None)
        if not callable(call):
            out.append(tool)
            continue
        out.append(_wrap(tool, call, trail, session_id, api))
    return out


def _check_cancelled() -> None:
    """In a worker thread of Anthropic's runner, raises if the runner no longer waits for this call."""
    try:
        from anyio.from_thread import check_cancelled  # type: ignore[import-not-found]
    except ImportError:
        return
    try:
        check_cancelled()
    except RuntimeError:  # not in such a thread
        pass


def _wrap(tool: Any, call: Callable[..., Any], trail: Trail, session_id: Optional[str], api: Any) -> Any:
    name = str(getattr(tool, "name", "tool"))
    trail._local_tools.add(name)

    def start(input: Any, later: bool = False) -> _Run:
        a = _otel_trace() if api is _UNSET else api
        span = _active_span(a)
        return _Run(trail, name, _span_attr(span, "gen_ai.tool.call.id"), input, session_id, span, a, later=later)

    if inspect.iscoroutinefunction(call):
        @functools.wraps(call)
        async def acall(input: Any) -> Any:
            run = start(input, later=True)
            try:
                await run.allowed()
            except asyncio.CancelledError:
                run.cancelled()
                raise
            try:
                out = await call(input)
            except BaseException as e:
                run.done(_err(e), True)
                raise
            run.done(out)
            return out
        wrapped: Callable[..., Any] = acall
    else:
        @functools.wraps(call)
        def scall(input: Any) -> Any:
            run = start(input)
            try:
                _check_cancelled()
            except BaseException:
                run.cancelled()
                raise
            try:
                out = call(input)
            except BaseException as e:
                run.done(_err(e), True)
                raise
            run.done(out)
            return out
        wrapped = scall
    clone = copy.copy(tool)
    clone.call = wrapped  # an instance attribute shadows the class's call()
    return clone


def _get(use: Any, key: str, default: Any = None) -> Any:
    return use.get(key, default) if isinstance(use, dict) else getattr(use, key, default)


def _blocks(x: Any) -> list[Any]:
    import json
    if isinstance(x, list):
        return x
    return [{"type": "text", "text": x if isinstance(x, str) else json.dumps(x)}]


def _result(use: Any, content: Any, is_error: bool) -> dict[str, Any]:
    kind, uid = _get(use, "type"), _get(use, "id")
    err = {"is_error": True} if is_error else {}
    if kind == "agent.custom_tool_use":
        return {"type": "user.custom_tool_result", "custom_tool_use_id": uid, "content": _blocks(content), **err}
    if kind == "agent.tool_use":
        return {"type": "user.tool_result", "tool_use_id": uid, "content": _blocks(content), **err}
    return {"type": "tool_result", "tool_use_id": uid, "content": content if isinstance(content, str) else _blocks(content), **err}


class _ToolSpan:
    def __init__(self, use: Any, session_id: Optional[str], api: Any):
        self.api = _otel_trace() if api is _UNSET else api
        self.name, self.id = str(_get(use, "name")), str(_get(use, "id"))
        self.cm: Any = None
        self.span: Any = None
        if self.api is not None:
            try:
                attrs = {"gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": self.name, "gen_ai.tool.call.id": self.id}
                if session_id:
                    attrs["anthropic.session.id"] = session_id
                self.cm = self.api.get_tracer("vernot").start_as_current_span(
                    f"execute_tool {self.name}", attributes=attrs, record_exception=False, set_status_on_exception=False)
            except Exception:
                self.cm = None

    def __enter__(self) -> "_ToolSpan":
        if self.cm is not None:
            try:
                self.span = self.cm.__enter__()
            except Exception:
                self.cm = None
        return self

    def error(self) -> None:
        try:
            from opentelemetry.trace import Status, StatusCode  # type: ignore[import-not-found]
            if self.span is not None:
                self.span.set_status(Status(StatusCode.ERROR, "tool_error"))
        except Exception:
            pass

    def __exit__(self, *exc: Any) -> None:
        if self.cm is not None:
            try:
                self.cm.__exit__(*exc)
            except Exception:
                pass


def _check_permission(use: Any, confirmed: bool) -> None:
    """Raises for a Managed Agents call that must not run yet, or at all. Any answer but "allow" needs a person's yes."""
    said, name = _get(use, "evaluated_permission"), _get(use, "name")
    if said == "allow":
        return
    if said is None:
        if _get(use, "type") not in ("agent.custom_tool_use", "agent.tool_use") or confirmed:
            return
        raise PermissionError(f"claude_permission_needed: Claude's event for {name} has no decision, and the call may have been "
                              "refused. Wait until a session.status_idle lists its id in stop_reason.event_ids, then pass confirmed=True.")
    if said == "deny":
        raise PermissionError(f"claude_permission_denied: the agent's permission policy denied {name}. Send no result for it.")
    if not confirmed:
        raise PermissionError(f"claude_permission_needed: {name} waits for a user.tool_confirmation. Send one, then pass confirmed=True.")


def run_claude_tool_use(trail: Trail, use: Any, fn: Callable[[Any], Any], *, session_id: Optional[str] = None,
                        allow_trace_ids_to_cloud: bool = False, api: Any = _UNSET, confirmed: bool = False) -> dict[str, Any]:
    """For a loop you write yourself: signs and runs one tool use (a Messages tool_use block, or a Managed Agents
    agent.custom_tool_use / agent.tool_use event, as an SDK object or a dict) inside an `execute_tool <name>` span,
    and returns the result to send back. fn gets the input dict. A tool that raises becomes an error result.

    An event whose evaluated_permission is "deny" raises PermissionError; "ask" does too until you pass confirmed=True,
    after sending a user.tool_confirmation that allows it. So does an event without the field: Anthropic says
    to run it only once a session.status_idle lists its id. None of these runs fn or signs anything."""
    _check_permission(use, confirmed)
    _check(trail, allow_trace_ids_to_cloud)
    args = _get(use, "input") or {}
    with _ToolSpan(use, session_id, api) as s:
        try:
            run = _Run(trail, s.name, s.id, args, session_id, s.span, s.api)
        except ToolRefusedError as e:
            s.error()
            return _result(use, str(e), True)
        try:
            out, is_error = fn(args), False
        except Exception as e:
            out, is_error = _err(e), True
            s.error()
        run.done(out, is_error)
    return _result(use, out, is_error)


async def arun_claude_tool_use(trail: Trail, use: Any, fn: Callable[[Any], Any], *, session_id: Optional[str] = None,
                               allow_trace_ids_to_cloud: bool = False, api: Any = _UNSET, confirmed: bool = False) -> dict[str, Any]:
    """run_claude_tool_use for async loops; fn may be async."""
    _check_permission(use, confirmed)
    _check(trail, allow_trace_ids_to_cloud)
    args = _get(use, "input") or {}
    with _ToolSpan(use, session_id, api) as s:
        try:
            run = _Run(trail, s.name, s.id, args, session_id, s.span, s.api, later=True)
            await run.allowed()
        except asyncio.CancelledError:
            run.cancelled()
            raise
        except ToolRefusedError as e:
            s.error()
            return _result(use, str(e), True)
        try:
            out = fn(args)
            if inspect.isawaitable(out):
                out = await out
            is_error = False
        except Exception as e:
            out, is_error = _err(e), True
            s.error()
        run.done(out, is_error)
    return _result(use, out, is_error)


def claude_session_recorder(trail: Trail, *, session_id: Optional[str] = None) -> Callable[[Any], None]:
    """Signs what a Managed Agents session says about the tools that Anthropic runs: the built-in tools in its cloud
    sandbox, web search and fetch, and MCP connector tools. Give it every event of the session, in order:

        record = claude_session_recorder(trail, session_id=session.id)
        for event in stream:
            record(event)

    This is a record of what Anthropic reported, not a control: these calls have already run, so no limit, hold or Stop
    can hold them back. Each record says so (vernot.reported_by). A call is recorded together with its result, once,
    even if the same events are read again after a reconnect or a Trail.resume. A spending limit does not count them.
    Calls your own code answers are left to vernot_claude_tools and run_claude_tool_use. A custom tool call that
    was never allowed is recorded with Anthropic's refusal. verify_trail with required approvals flags it: no signed approval
    exists for it. If it raises because a stamp failed, read
    the events again."""
    waiting: dict[str, Any] = {}
    said: dict[str, Any] = {}  # what a person answered, by call
    lock = threading.Lock()

    def on(event: Any) -> None:
        kind = _get(event, "type")
        if kind == "user.tool_confirmation":
            said[_get(event, "tool_use_id")] = _get(event, "result")
        if kind in ("agent.tool_use", "agent.mcp_tool_use", "agent.custom_tool_use"):
            uid = _get(event, "id")
            if uid and not trail._reported.get(uid, (None, False))[1]:
                waiting[uid] = event
            return
        field = {"agent.tool_result": "tool_use_id", "agent.mcp_tool_result": "mcp_tool_use_id"}.get(kind)
        uid = _get(event, field) if field else None
        use = waiting.get(uid) if uid else None
        if use is None:
            return
        answer = said.get(uid) or _get(use, "evaluated_permission")
        here = _get(use, "type") != "agent.mcp_tool_use" and _get(use, "name") in trail._local_tools
        if (_get(use, "type") == "agent.custom_tool_use" and answer == "allow") or (here and answer != "deny"):
            # Your own tool: Anthropic also closes a call that was interrupted, and that one may be running in your code. One that
            # was never allowed did not run, so its refusal is recorded. `here`: without OpenTelemetry a wrapped tool can't
            # know Claude's id for its call, so it goes by the tool's name.
            del waiting[uid]
            return
        meta = {TOOL_USE_ID_META_KEY: uid, REPORTED_BY_META_KEY: REPORTED_BY_CLAUDE,
                **({CLAUDE_SESSION_META_KEY: session_id} if session_id else {})}
        # What is signed already is kept on the trail, so events read again after a failure or a restart add only what is missing.
        at = trail._reported.get(uid)
        if at is None:
            server, name = _get(use, "mcp_server_name"), str(_get(use, "name"))
            trail.call(object(), f"mcp__{server}__{name}" if server else name, _get(use, "input") or {}, meta, observed=True, _elsewhere=True)
            at = trail._reported.get(uid)
        if at is not None and not at[1]:
            content = [b.model_dump(mode="json", exclude_none=True) if hasattr(b, "model_dump") else b for b in _get(event, "content") or []]
            trail._reported_result(at[0], content, _get(event, "is_error") is True, meta)
        waiting.pop(uid, None)

    def record(event: Any) -> None:
        with lock:
            on(event)

    return record
