# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for the Claude Agent SDK (Python): every tool call and tool result of a `query()` /
`ClaudeSDKClient` run is signed by the agent's key, chained, and optionally stamped, through the SDK's
PreToolUse / PostToolUse / PostToolUseFailure hooks.

    from claude_agent_sdk import ClaudeAgentOptions, query
    from vernot.claude_agent_sdk import VernotClaudeHooks

    h = VernotClaudeHooks(v, path="trail.jsonl")
    async for msg in query(prompt="...", options=ClaudeAgentOptions(hooks=h.hooks())): ...
    h.output(final_text); h.trail.seal()

This signs and stamps; it holds or approves nothing. `before_call(name, args)` is the one hook point: whatever
dict it returns goes back to the SDK as the PreToolUse output (the paid gateway plugs in there). With
stamp="required", a call whose stamp fails is denied. A hook that raises lets the tool run (the SDK's rule).
Check a trail later with vernot.trail.verify_trail.
"""
from __future__ import annotations

from typing import Any, Callable, Optional

from .message import VernotError
from .sdk import Vernot
from .tool_refused import refusal_text
from .stamp import Stamper
from .trail import StampMode, Trail

__all__ = ["VernotClaudeHooks"]


class VernotClaudeHooks:
    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 redactable: bool = False, before_call: Optional[Callable[[str, Any], Optional[dict]]] = None):
        if trail is None:
            if v is None:
                raise TypeError("VernotClaudeHooks: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        self.trail = trail
        self._before = before_call
        self.blocked: list[str] = []
        self._open: set[str] = set()

    async def pre_tool_use(self, input_data: dict, tool_use_id: Optional[str], context: Any) -> dict:
        if input_data.get("hook_event_name") != "PreToolUse":
            return {}
        key = tool_use_id or f"{input_data.get('tool_name')}#{len(self.trail.records)}"
        name, args = input_data["tool_name"], input_data.get("tool_input") or {}
        try:
            await self.trail.acall(key, name, args)
        except VernotError as e:
            self.blocked.append(f"{name}: {e}")
            return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                            "permissionDecisionReason": refusal_text(e, "Vernot: the call could not be stamped")}}
        self._open.add(key)
        return (self._before(name, args) if self._before else None) or {}

    async def post_tool_use(self, input_data: dict, tool_use_id: Optional[str], context: Any) -> dict:
        return self._finish(input_data, tool_use_id, input_data.get("tool_response"), False)

    async def post_tool_use_failure(self, input_data: dict, tool_use_id: Optional[str], context: Any) -> dict:
        return self._finish(input_data, tool_use_id, input_data.get("error"), True)

    def _finish(self, input_data: dict, tool_use_id: Optional[str], output: Any, is_error: bool) -> dict:
        if tool_use_id in self._open:
            self._open.discard(tool_use_id)
            self.trail.result(tool_use_id, output, is_error=is_error)
        return {}

    def output(self, output: Any, agent: str = "") -> dict[str, Any]:
        """Records the run's final answer."""
        return self.trail.output(output, agent=agent)

    def hooks(self) -> dict[str, list]:
        """The `hooks=` value for ClaudeAgentOptions."""
        from claude_agent_sdk import HookMatcher
        return {
            "PreToolUse": [HookMatcher(hooks=[self.pre_tool_use])],
            "PostToolUse": [HookMatcher(hooks=[self.post_tool_use])],
            "PostToolUseFailure": [HookMatcher(hooks=[self.post_tool_use_failure])],
        }
