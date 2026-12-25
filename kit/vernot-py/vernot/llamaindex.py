# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for LlamaIndex agents: every tool call and tool result is signed by the
agent's key, chained, and optionally stamped.

    from vernot.llamaindex import vernot_tools
    agent = FunctionAgent(tools=vernot_tools([quote_tool, search_tool], trail), llm=llm)
    out = await agent.run("Quote Chicago to Dallas")
    trail.output(str(out))                 # the final answer, signed

Each tool is wrapped (same name, description and schema), and the call is recorded before the
tool runs. With stamp="required" a call that could not be stamped raises before the tool runs.
Plain functions are accepted too and turned into FunctionTools first.
"""
from __future__ import annotations

from typing import Any, Iterable

from llama_index.core.tools import FunctionTool
from llama_index.core.tools.types import AsyncBaseTool, BaseTool, ToolMetadata, ToolOutput, adapt_to_async_tool

from .trail import Trail

__all__ = ["VernotTool", "vernot_tools"]


def _call_args(args: tuple, kwargs: dict) -> dict[str, Any]:
    if args and not kwargs and len(args) == 1:
        return {"input": args[0]}
    return {"args": list(args), **kwargs} if args else dict(kwargs)


class VernotTool(AsyncBaseTool):
    """A LlamaIndex tool that records each call and result in a VERNOT trail, then runs the inner tool."""

    def __init__(self, inner: BaseTool, trail: Trail):
        self.inner = adapt_to_async_tool(inner)
        self.trail = trail

    @property
    def metadata(self) -> ToolMetadata:
        return self.inner.metadata

    def _end(self, key: Any, out: ToolOutput) -> ToolOutput:
        self.trail.result(key, out.raw_output if out.raw_output is not None else out.content,
                          is_error=bool(getattr(out, "is_error", False)))
        return out

    def call(self, *args: Any, **kwargs: Any) -> ToolOutput:
        key = object()
        self.trail.call(key, self.metadata.get_name(), _call_args(args, kwargs))
        try:
            out = self.inner.call(*args, **kwargs)
        except Exception as e:
            self.trail.result(key, f"{type(e).__name__}: {e}", is_error=True)
            raise
        return self._end(key, out)

    async def acall(self, *args: Any, **kwargs: Any) -> ToolOutput:
        key = object()
        await self.trail.acall(key, self.metadata.get_name(), _call_args(args, kwargs))
        try:
            out = await self.inner.acall(*args, **kwargs)
        except Exception as e:
            self.trail.result(key, f"{type(e).__name__}: {e}", is_error=True)
            raise
        return self._end(key, out)


def vernot_tools(tools: Iterable[Any], trail: Trail) -> list[VernotTool]:
    """Wraps LlamaIndex tools (or plain functions) so every call is recorded in `trail`."""
    return [VernotTool(t if isinstance(t, BaseTool) else FunctionTool.from_defaults(fn=t), trail) for t in tools]
