# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for the OpenAI Agents SDK: every tool call, tool result, handoff and final
answer is signed by the agent's key, chained, and optionally stamped.

    from vernot.openai_agents import VernotRunHooks
    result = await Runner.run(agent, "Quote Chicago to Dallas", hooks=VernotRunHooks(v, path="trail.jsonl"))

With stamp="required" a tool does not run unless its call was stamped: the hook raises and the
run stops. Check a trail later with vernot.trail.verify_trail.
"""
from __future__ import annotations

import json
from typing import Any, Optional

from agents import RunHooks

from .sdk import Vernot
from .stamp import Stamper
from .trail import StampMode, Trail

__all__ = ["VernotRunHooks"]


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


class VernotRunHooks(RunHooks):
    """RunHooks that write a signed VERNOT trail. Pass as Runner.run(..., hooks=VernotRunHooks(v))."""

    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 record_output: bool = True, redactable: bool = False):
        if trail is None:
            if v is None:
                raise TypeError("VernotRunHooks: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        self.trail = trail
        self.record_output = record_output

    async def on_tool_start(self, context: Any, agent: Any, tool: Any) -> None:
        self.trail.call(_call_key(context, tool), _name(tool) or getattr(context, "tool_name", "tool"), _arguments(context))

    async def on_tool_end(self, context: Any, agent: Any, tool: Any, result: Any) -> None:
        self.trail.result(_call_key(context, tool), result)

    async def on_handoff(self, context: Any, from_agent: Any, to_agent: Any) -> None:
        self.trail.handoff(_name(from_agent), _name(to_agent))

    async def on_agent_end(self, context: Any, agent: Any, output: Any) -> None:
        if self.record_output:
            self.trail.output(output, agent=_name(agent))
