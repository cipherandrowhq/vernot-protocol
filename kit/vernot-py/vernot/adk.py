# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for Google's Agent Development Kit (ADK): every tool call, tool result, tool
error and final answer is signed by the agent's key, chained, and optionally stamped.

    from vernot.adk import VernotAdkPlugin
    runner = Runner(agent=agent, app_name="rates", session_service=sessions,
                    plugins=[VernotAdkPlugin(v, path="trail.jsonl")])

A plugin sees every agent the runner drives. With stamp="required" a tool does not run unless
its call was stamped: the plugin raises before the tool and the run stops. Check a trail later
with vernot.trail.verify_trail.
"""
from __future__ import annotations

from typing import Any, Optional

from google.adk.plugins.base_plugin import BasePlugin

from .sdk import Vernot
from .tool_refused import ToolRefusedError
from .stamp import Stamper
from .trail import StampMode, Trail

__all__ = ["VernotAdkPlugin"]


def _key(tool: Any, tool_context: Any) -> Any:
    return getattr(tool_context, "function_call_id", None) or (id(tool_context), getattr(tool, "name", ""))


def _text(content: Any) -> Optional[str]:
    parts = getattr(content, "parts", None) or []
    texts = [p.text for p in parts if getattr(p, "text", None) and not getattr(p, "thought", False)]
    return "".join(texts) if texts else None


class VernotAdkPlugin(BasePlugin):
    """An ADK plugin that writes a signed VERNOT trail. Pass it in Runner(..., plugins=[...])."""

    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 record_output: bool = True, redactable: bool = False, name: str = "vernot"):
        super().__init__(name=name)
        if trail is None:
            if v is None:
                raise TypeError("VernotAdkPlugin: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        self.trail = trail
        self.record_output = record_output

    async def before_tool_callback(self, *, tool: Any, tool_args: dict[str, Any], tool_context: Any) -> Optional[dict]:
        try:
            await self.trail.acall(_key(tool, tool_context), getattr(tool, "name", "tool"), tool_args)
        except ToolRefusedError as e:
            return {"error": str(e)}  # ADK gives this to the model in place of running the tool
        return None  # let the tool run

    async def after_tool_callback(self, *, tool: Any, tool_args: dict[str, Any], tool_context: Any, result: Any) -> Optional[dict]:
        # Waiting for a person (ADK starts the call again, and counts it, once they confirm or sign in), or they said no.
        actions = getattr(tool_context, "actions", None)
        asked = {**(getattr(actions, "requested_tool_confirmations", None) or {}), **(getattr(actions, "requested_auth_configs", None) or {})}
        answer = getattr(tool_context, "tool_confirmation", None)
        if getattr(tool_context, "function_call_id", None) in asked or (answer is not None and not answer.confirmed):
            self.trail._give_back(_key(tool, tool_context))
        self.trail.result(_key(tool, tool_context), result)
        return None  # keep the tool's own result

    async def on_tool_error_callback(self, *, tool: Any, tool_args: dict[str, Any], tool_context: Any, error: Exception) -> Optional[dict]:
        self.trail.result(_key(tool, tool_context), f"{type(error).__name__}: {error}", is_error=True)
        return None  # the error goes on as ADK would handle it

    async def on_event_callback(self, *, invocation_context: Any, event: Any) -> Any:
        if self.record_output and event.is_final_response() and not event.get_function_responses():
            text = _text(event.content)
            if text is not None:
                self.trail.output(text, agent=str(event.author or ""))
        return None
