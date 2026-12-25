# SPDX-License-Identifier: Apache-2.0
"""Sign any Python tool function, for frameworks that build tools from plain functions
(LlamaIndex FunctionTool, AutoGen FunctionTool, Google ADK, CrewAI @tool, Pydantic AI, smolagents...).

    from vernot.tools import signed_tool
    trail = Trail(v, path="trail.jsonl")

    @signed_tool(trail=trail)
    def quote(lane: str, miles: float) -> str: ...

Each call is recorded (signed, chained) before the function runs, and its result or error after.
With Trail(..., stamp="required") a call that could not be stamped raises before the function
runs, so the tool never acts unrecorded. The wrapper keeps the function's name, docstring and
signature, so a framework reading them to build the tool schema sees the original.
"""
from __future__ import annotations

import functools
import inspect
import logging
from typing import Any, Callable, Optional, TypeVar

from .trail import Trail, error_text

__all__ = ["signed_tool"]

F = TypeVar("F", bound=Callable[..., Any])


def _arguments(sig: Optional[inspect.Signature], args: tuple, kwargs: dict, defaults: bool = False) -> dict[str, Any]:
    if sig is not None:
        try:
            b = sig.bind(*args, **kwargs)
            if defaults:
                b.apply_defaults()
            out: dict[str, Any] = {}
            for k, val in b.arguments.items():
                kind = sig.parameters[k].kind
                if kind is inspect.Parameter.VAR_KEYWORD:
                    out.update(val)
                elif kind is inspect.Parameter.VAR_POSITIONAL:
                    out[k] = list(val)
                else:
                    out[k] = val
            return out
        except TypeError:
            pass
    return {"args": list(args), **kwargs} if args else dict(kwargs)


def record_result(trail: Trail, key: object, out: Any, is_error: bool = False) -> None:
    """Records a result, and logs a failure to do so: the tool has already run, so its outcome comes first."""
    try:
        trail.result(key, out, is_error=is_error)
    except Exception as e:
        logging.getLogger("vernot").error("the result of a tool call was not fully recorded: %s", e)


def signed_tool(fn: Optional[F] = None, *, trail: Trail, name: Optional[str] = None, keep_output: bool = False) -> Any:
    """Decorator (or wrapper: signed_tool(fn, trail=t)) that records every call and its result in `trail`.

    A tool's own error always reaches the caller. When the tool worked but its result cannot be signed, stamped or
    saved, the call raises; with keep_output=True that is logged and the output returned, for frameworks that would tell
    the model the tool failed, so it runs twice."""

    def signed_result(key: object, out: Any) -> Any:
        if keep_output:
            record_result(trail, key, out)
        else:
            trail.result(key, out)
        return out

    def signed_error(key: object, e: BaseException) -> None:
        record_result(trail, key, error_text(e), is_error=True)

    def wrap(f: F) -> F:
        tool_name = name or getattr(f, "__name__", "tool")
        try:
            sig: Optional[inspect.Signature] = inspect.signature(f)
        except (TypeError, ValueError):
            sig = None

        def record_call(key: object, args: tuple, kwargs: dict, later: bool = False) -> dict[str, Any]:
            # Default values count towards a spending limit but are not signed: the caller never sent them.
            spend = (tool_name, _arguments(sig, args, kwargs, defaults=True)) if trail.limit is not None else None
            return trail.call(key, tool_name, _arguments(sig, args, kwargs), _spend=spend, _later=later)

        if inspect.iscoroutinefunction(f) or inspect.iscoroutinefunction(getattr(f, "__call__", None)):
            @functools.wraps(f)
            async def awrapper(*args: Any, **kwargs: Any) -> Any:
                key = object()
                await trail._allowed(key, tool_name, record_call(key, args, kwargs, later=True))
                try:
                    out = await f(*args, **kwargs)
                except BaseException as e:
                    signed_error(key, e)
                    raise
                return signed_result(key, out)
            return awrapper  # type: ignore[return-value]

        async def finish(key: object, coro: Any) -> Any:
            try:
                out = await coro
            except BaseException as e:
                signed_error(key, e)
                raise
            return signed_result(key, out)

        @functools.wraps(f)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            key = object()
            record_call(key, args, kwargs)
            try:
                out = f(*args, **kwargs)
            except BaseException as e:
                signed_error(key, e)
                raise
            if inspect.iscoroutine(out):  # a plain function that hands back a coroutine
                return finish(key, out)
            return signed_result(key, out)
        return wrapper  # type: ignore[return-value]

    return wrap(fn) if fn is not None else wrap
