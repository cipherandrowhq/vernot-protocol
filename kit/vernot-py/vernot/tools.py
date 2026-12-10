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
from typing import Any, Callable, Optional, TypeVar

from .trail import Trail

__all__ = ["signed_tool"]

F = TypeVar("F", bound=Callable[..., Any])


def _arguments(sig: Optional[inspect.Signature], args: tuple, kwargs: dict) -> dict[str, Any]:
    if sig is not None:
        try:
            b = sig.bind(*args, **kwargs)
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


def signed_tool(fn: Optional[F] = None, *, trail: Trail, name: Optional[str] = None) -> Any:
    """Decorator (or wrapper: signed_tool(fn, trail=t)) that records every call and its result in `trail`."""

    def wrap(f: F) -> F:
        tool_name = name or getattr(f, "__name__", "tool")
        try:
            sig: Optional[inspect.Signature] = inspect.signature(f)
        except (TypeError, ValueError):
            sig = None

        if inspect.iscoroutinefunction(f):
            @functools.wraps(f)
            async def awrapper(*args: Any, **kwargs: Any) -> Any:
                key = object()
                trail.call(key, tool_name, _arguments(sig, args, kwargs))
                try:
                    out = await f(*args, **kwargs)
                except BaseException as e:
                    trail.result(key, f"{type(e).__name__}: {e}", is_error=True)
                    raise
                trail.result(key, out)
                return out
            return awrapper  # type: ignore[return-value]

        @functools.wraps(f)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            key = object()
            trail.call(key, tool_name, _arguments(sig, args, kwargs))
            try:
                out = f(*args, **kwargs)
            except BaseException as e:
                trail.result(key, f"{type(e).__name__}: {e}", is_error=True)
                raise
            trail.result(key, out)
            return out
        return wrapper  # type: ignore[return-value]

    return wrap(fn) if fn is not None else wrap
