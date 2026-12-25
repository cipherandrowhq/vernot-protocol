# SPDX-License-Identifier: Apache-2.0
"""VERNOT for the Google Gen AI SDK (`google-genai`, Gemini) outside ADK: each function call Gemini asks
for and each result your code returns is signed into a Trail, linked to OpenTelemetry when it is there.

    trail = Trail(v, stamper=stamper, stamp="required")
    # Automatic function calling: plain Python functions as tools
    client.models.generate_content(model=..., contents=...,
        config=types.GenerateContentConfig(tools=vernot_gemini_tools([get_weather], trail)))
    # Your own loop (automatic function calling off)
    parts = run_gemini_function_calls(response, {"get_weather": get_weather}, trail)

vernot_gemini_tools returns wrappers made with functools.wraps: same __name__, docstring, signature and
annotations, so the SDK builds the same function declarations. The SDK hands a callable no call id, so
each wrapper pairs a call with its result under a key of its own (the function name and a process wide
counter); the signed result names its call by in_reply_to. run_gemini_function_calls signs
function_call.id as vernot.gemini_call_id when the API sent one.

google-genai makes no spans of its own. When opentelemetry-instrumentation-google-genai is on, its
`execute_tool <name>` span is current while the tool runs and the wrapper uses it. Otherwise the wrapper
starts its own `execute_tool <name>` span under the current one (span=False: none, and the records carry
the current span's ids). Inside the signed records go the tool span's vernot.trace_id and
vernot.span_id; on the tool span go vernot.trail_id, vernot.call_sha256, vernot.result_sha256 and, once
stamped, the receipt ids, as in vernot.anthropic (a finished child span `vernot.receipt` when the
stamp lands after the span ended).

In automatic function calling the SDK catches what a tool raises and tells the model, so a failed
required stamp stops the tool (it never runs) but not the run. The manual helpers raise it.
No tool arguments or results go on spans. Full (non blind) stamps are refused unless
allow_trace_ids_to_cloud=True.
"""
from __future__ import annotations

import contextlib
import functools
import inspect
import itertools
from typing import Any, Callable, Iterable, Iterator, Mapping, Optional, Union

from google.genai import types

from .anthropic import _check, _err, _link, _set, _span_attr
from .otel import _UNSET, _active_span, _otel_trace, read_trace_context, trace_metadata
from .tool_refused import ToolRefusedError
from .trail import Trail

__all__ = ["GEMINI_CALL_ID_META_KEY", "vernot_gemini_tools", "run_gemini_function_calls",
           "arun_gemini_function_calls"]

GEMINI_CALL_ID_META_KEY = "vernot.gemini_call_id"

_seq = itertools.count(1)


@contextlib.contextmanager
def _tool_span(name: str, call_id: Optional[str], api: Any, enabled: bool) -> Iterator[Any]:
    """The tool span: a current `execute_tool <name>` span made by someone else (the google-genai OTel
    instrumentation), else one of ours when enabled and OTel is there, else None."""
    cur = _active_span(api)
    if (cur is not None and _span_attr(cur, "gen_ai.operation.name") == "execute_tool"
            and _span_attr(cur, "gen_ai.tool.name") == name):
        yield cur
        return
    cm = None
    if enabled and api is not None:
        try:
            attrs = {"gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": name, "gen_ai.tool.type": "function"}
            if call_id:
                attrs["gen_ai.tool.call.id"] = call_id
            cm = api.get_tracer("vernot").start_as_current_span(
                f"execute_tool {name}", attributes=attrs, record_exception=False, set_status_on_exception=False)
        except Exception:
            cm = None
    if cm is None:
        yield None
        return
    with cm as span:
        yield span


def _error_status(span: Any) -> None:
    try:
        from opentelemetry.trace import Status, StatusCode  # type: ignore[import-not-found]
        if span is not None:
            span.set_status(Status(StatusCode.ERROR, "tool_error"))
    except Exception:
        pass


class _Signed:
    """One signed run: the call record now, the result record in done()."""

    def __init__(self, trail: Trail, name: str, key: Any, call_id: Optional[str], args: Any, span: Any, api: Any,
                 later: bool = False):
        self.trail, self.span, self.api, self.key, self.name = trail, span, api, key, name
        self.meta = {**trace_metadata(read_trace_context(api=api)),
                     **({GEMINI_CALL_ID_META_KEY: call_id} if call_id else {})}
        self.rec = rec = trail.call(key, name, args, self.meta, _later=later)
        _set(span, {"vernot.trail_id": trail.trail_id, "vernot.call_sha256": rec["wire_sha256"]})
        _link(trail, rec, "call", span, api)

    async def allowed(self) -> "_Signed":
        """Waits, without holding up the event loop, to hear whether the agent was stopped."""
        await self.trail._allowed(self.key, self.name, self.rec, self.meta)
        return self

    def done(self, output: Any, is_error: bool = False) -> None:
        if is_error:
            _error_status(self.span)
        rec = self.trail.result(self.key, output, is_error, self.meta)
        _set(self.span, {"vernot.result_sha256": rec["wire_sha256"]})
        _link(self.trail, rec, "result", self.span, self.api)


def _plain(x: Any) -> Any:
    dump = getattr(x, "model_dump", None)  # the SDK passes pydantic models for model-typed parameters
    return dump(mode="json") if callable(dump) and not isinstance(x, type) else x


def _bound(fn: Callable[..., Any], args: tuple, kwargs: dict) -> dict[str, Any]:
    try:
        got = dict(inspect.signature(fn).bind_partial(*args, **kwargs).arguments)
    except Exception:
        got = {**({"args": list(args)} if args else {}), **kwargs}
    return {k: _plain(v) for k, v in got.items()}


def vernot_gemini_tools(tools: Iterable[Any], trail: Trail, *, span: bool = True,
                        allow_trace_ids_to_cloud: bool = False, api: Any = _UNSET) -> list[Any]:
    """Wraps the Python functions in a tools list for automatic function calling so each call and result is
    signed into `trail`. Other entries (types.Tool, dicts, MCP sessions) pass through unchanged."""
    _check(trail, allow_trace_ids_to_cloud)
    return [_wrap(t, trail, span, api) if inspect.isfunction(t) or inspect.ismethod(t) else t for t in tools]


def _wrap(fn: Callable[..., Any], trail: Trail, span_on: bool, api: Any) -> Callable[..., Any]:
    name = fn.__name__

    def begin(span: Any, a: Any, args: tuple, kwargs: dict, later: bool = False) -> _Signed:
        return _Signed(trail, name, ("gemini", name, next(_seq)), None, _bound(fn, args, kwargs), span, a, later=later)

    if inspect.iscoroutinefunction(fn):
        @functools.wraps(fn)
        async def awrapped(*args: Any, **kwargs: Any) -> Any:
            a = _otel_trace() if api is _UNSET else api
            with _tool_span(name, None, a, span_on) as span:
                run = await begin(span, a, args, kwargs, later=True).allowed()
                try:
                    out = await fn(*args, **kwargs)
                except Exception as e:
                    run.done(_err(e), True)
                    raise
                run.done(out)
                return out
        return awrapped

    @functools.wraps(fn)
    def wrapped(*args: Any, **kwargs: Any) -> Any:
        a = _otel_trace() if api is _UNSET else api
        with _tool_span(name, None, a, span_on) as span:
            run = begin(span, a, args, kwargs)
            try:
                out = fn(*args, **kwargs)
            except Exception as e:
                run.done(_err(e), True)
                raise
            run.done(out)
            return out
    return wrapped


Handlers = Union[Mapping[str, Callable[..., Any]], Iterable[Callable[..., Any]]]


def _calls(response: Any) -> list[Any]:
    """FunctionCalls from a GenerateContentResponse, a Content, or a list of FunctionCalls or Parts."""
    if isinstance(response, types.GenerateContentResponse):
        return list(response.function_calls or [])
    if isinstance(response, types.Content):
        response = response.parts or []
    out = []
    for x in response:
        fc = x.function_call if isinstance(x, types.Part) else x
        if isinstance(fc, dict):
            fc = types.FunctionCall.model_validate(fc)
        if fc is not None:
            out.append(fc)
    return out


def _handlers(handlers: Handlers) -> dict[str, Callable[..., Any]]:
    return dict(handlers) if isinstance(handlers, Mapping) else {f.__name__: f for f in handlers}


def _reply(fc: Any, out: Any, is_error: bool) -> types.Part:
    # Same response shape the SDK's automatic function calling sends.
    return types.Part.from_function_response(name=fc.name, response={"error": out} if is_error else {"result": out},
                                             id=fc.id)


def run_gemini_function_calls(response: Any, handlers: Handlers, trail: Trail, *, span: bool = True,
                              allow_trace_ids_to_cloud: bool = False, api: Any = _UNSET) -> list[types.Part]:
    """For a loop you write yourself: signs and runs each function call in `response` with
    handlers[name](**args), and returns the function_response Parts to send back (same order, same ids).
    A handler that raises, or a name with no handler, becomes an {"error": ...} response."""
    _check(trail, allow_trace_ids_to_cloud)
    hs, a = _handlers(handlers), (_otel_trace() if api is _UNSET else api)
    parts = []
    for fc in _calls(response):
        args = dict(fc.args or {})
        with _tool_span(str(fc.name), fc.id, a, span) as s:
            try:
                run = _Signed(trail, str(fc.name), fc.id or object(), fc.id, args, s, a)
            except ToolRefusedError as e:
                _error_status(s)
                parts.append(_reply(fc, str(e), True))
                continue
            fn = hs.get(str(fc.name))
            try:
                if fn is None:
                    raise LookupError(f"no handler for function {fc.name}")
                out, is_error = fn(**args), False
            except Exception as e:
                out, is_error = _err(e), True
            run.done(out, is_error)
        parts.append(_reply(fc, out, is_error))
    return parts


async def arun_gemini_function_calls(response: Any, handlers: Handlers, trail: Trail, *, span: bool = True,
                                     allow_trace_ids_to_cloud: bool = False, api: Any = _UNSET) -> list[types.Part]:
    """run_gemini_function_calls for async loops; handlers may be async."""
    _check(trail, allow_trace_ids_to_cloud)
    hs, a = _handlers(handlers), (_otel_trace() if api is _UNSET else api)
    parts = []
    for fc in _calls(response):
        args = dict(fc.args or {})
        with _tool_span(str(fc.name), fc.id, a, span) as s:
            try:
                run = await _Signed(trail, str(fc.name), fc.id or object(), fc.id, args, s, a, later=True).allowed()
            except ToolRefusedError as e:
                _error_status(s)
                parts.append(_reply(fc, str(e), True))
                continue
            fn = hs.get(str(fc.name))
            try:
                if fn is None:
                    raise LookupError(f"no handler for function {fc.name}")
                out = fn(**args)
                if inspect.isawaitable(out):
                    out = await out
                is_error = False
            except Exception as e:
                out, is_error = _err(e), True
            run.done(out, is_error)
        parts.append(_reply(fc, out, is_error))
    return parts
