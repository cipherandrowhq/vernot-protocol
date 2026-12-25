# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for AutoGen AgentChat (0.4 and later): every tool call, tool result, handoff
and final answer in a run is signed by the agent's key, chained, and optionally stamped.

    from vernot.autogen import vernot_stream
    async for m in vernot_stream(agent.run_stream(task="Quote Chicago to Dallas"), trail):
        ...                                # the same messages and TaskResult, unchanged

It reads the run's message stream, so it records what happened as AutoGen reports it, and it
needs no AutoGen import. A stream cannot stop a tool before it runs: for stamp="required", wrap
the tool functions with vernot.tools.signed_tool instead (or as well).
"""
from __future__ import annotations

import json
from typing import Any, AsyncIterator

from .trail import Trail

__all__ = ["vernot_stream"]


def _args(raw: Any) -> Any:
    if not isinstance(raw, str):
        return raw if isinstance(raw, dict) else {}
    try:
        return json.loads(raw)
    except ValueError:
        return {"input": raw}


def _final(task_result: Any) -> tuple[Any, str] | None:
    for m in reversed(list(getattr(task_result, "messages", None) or [])):
        if type(m).__name__ in ("TextMessage", "StructuredMessage") and getattr(m, "source", "user") != "user":
            content = getattr(m, "content", None)
            if hasattr(content, "model_dump"):
                content = content.model_dump()
            return content, str(m.source)
    return None


async def vernot_stream(stream: AsyncIterator[Any], trail: Trail, record_output: bool = True) -> AsyncIterator[Any]:
    """Passes every item of an AgentChat run_stream through, recording tool calls, results,
    handoffs and the final answer in `trail` as they go by."""
    if trail.limit is not None:
        raise TypeError("vernot_stream reads what already happened, so a limit here could not stop a tool: wrap the tool "
                        "functions with limit.tool or signed_tool")
    async for item in stream:
        kind = type(item).__name__
        if kind == "ToolCallRequestEvent":
            for c in item.content:
                trail.call(c.id, c.name, _args(c.arguments), observed=True)
        elif kind == "ToolCallExecutionEvent":
            for r in item.content:
                trail.result(r.call_id, r.content, is_error=bool(getattr(r, "is_error", False)))
        elif kind == "HandoffMessage":
            trail.handoff(str(item.source), str(item.target))
        elif kind == "TaskResult" and record_output:
            final = _final(item)
            if final is not None:
                trail.output(final[0], agent=final[1])
        yield item
