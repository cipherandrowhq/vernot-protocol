# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for Upsonic agents: every tool call and tool result is signed by the agent's key,
chained, and optionally stamped.

    from vernot.upsonic import vernot_tools
    agent = Agent("openai/gpt-6-luna", tools=vernot_tools([quote, PricingToolKit()], trail))
    trail.output(agent.do(Task("Quote Chicago to Dallas")))      # the final answer, signed

Takes functions, methods, @tool functions, Upsonic Tool objects and ToolKits. The call is recorded before the tool
runs. With stamp="required" a call that could not be stamped raises first, so the tool never runs. Upsonic retries a
failed tool (max_retries, 5 by default) and each try is recorded. A result that could not be stamped or
saved is logged, not raised, so a tool that worked is not run again. A cached result (cache_results=True) does not run the
tool, so it is not recorded. For MCP servers use `vernot-mcp run`, which signs in front of the server.
"""
from __future__ import annotations

import copy
import inspect
from typing import Any, Iterable

from upsonic.tools.base import Tool, ToolKit
from upsonic.tools.normalizer import ToolNormalizer

from .tools import signed_tool
from .trail import Trail

__all__ = ["vernot_tools"]


def _sign(tool: Tool, trail: Trail) -> Tool:
    out = copy.copy(tool)
    out.execute = signed_tool(tool.execute, trail=trail, name=tool.name, keep_output=True)  # type: ignore[method-assign]
    if hasattr(tool, "function"):  # Upsonic runs this one directly once a person has confirmed the call
        out.function = signed_tool(tool.function, trail=trail, name=tool.name, keep_output=True)
    return out


def vernot_tools(tools: Iterable[Any], trail: Trail) -> list[Any]:
    """Tools that record every call and result in `trail`. A ToolKit becomes one tool per method."""
    out: list[Any] = []
    for t in tools:
        if isinstance(t, Tool):
            out.append(_sign(t, trail))
        elif inspect.isfunction(t) or inspect.ismethod(t):
            out.append(signed_tool(t, trail=trail, keep_output=True))
        elif isinstance(t, ToolKit) or (inspect.isclass(t) and issubclass(t, ToolKit)):
            out.extend(_sign(x, trail) for x in ToolNormalizer().normalize([t], set()).tools.values())
        else:
            raise TypeError(f"cannot sign {t!r}: pass functions, Tool objects or ToolKits")
    return out
