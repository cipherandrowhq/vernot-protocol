# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for CrewAI: every tool call and tool result is signed by the agent's key,
chained, and optionally stamped, through CrewAI's tool-call hooks.

    from vernot.crewai import VernotCrewHooks
    with VernotCrewHooks(v, path="trail.jsonl") as hooks:
        out = crew.kickoff(inputs={...})
        hooks.output(out.raw)            # the crew's final answer, signed

CrewAI tool hooks are global: while installed they see every crew in the process. With
stamp="required" a tool does not run unless its call was stamped: the hook blocks the call and
CrewAI hands the agent a "blocked" result, which is recorded as an error. Check a trail later
with vernot.trail.verify_trail.
"""
from __future__ import annotations

import threading
from collections import defaultdict, deque
from typing import Any, Optional

from crewai.hooks import (register_after_tool_call_hook, register_before_tool_call_hook,
                          unregister_after_tool_call_hook, unregister_before_tool_call_hook)

from .message import VernotError
from .sdk import Vernot
from .tool_refused import ToolRefusedError
from .stamp import Stamper
from .trail import StampMode, Trail

__all__ = ["VernotCrewHooks"]


def _agent(ctx: Any) -> str:
    a = getattr(ctx, "agent", None)
    return str(getattr(a, "role", "") or "")


class VernotCrewHooks:
    """Installs CrewAI before/after tool-call hooks that write a signed VERNOT trail."""

    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 redactable: bool = False):
        if trail is None:
            if v is None:
                raise TypeError("VernotCrewHooks: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        self.trail = trail
        self._lock = threading.Lock()
        # CrewAI builds a new context for the result but passes the same tool_input dict to both.
        self._by_input: dict[int, tuple[Any, Any]] = {}
        self._by_name: dict[str, deque] = defaultdict(deque)
        self._installed = False
        self.blocked: list[str] = []
        self._refusals: dict[Any, str] = {}  # what the agent is told when its spending limit refused a call

    # ─── CrewAI hooks ──────────────────────────────────────────────────────

    def before_tool_call(self, ctx: Any) -> Optional[bool]:
        key = object()
        try:
            self.trail.call(key, ctx.tool_name, ctx.tool_input)
        except VernotError as e:
            # required stamping failed: block the tool; CrewAI still calls the after hook
            self.blocked.append(f"{ctx.tool_name}: {e}")
            if isinstance(e, ToolRefusedError):
                self._refusals[key] = str(e)
            self._remember(ctx, key)
            return False
        self._remember(ctx, key)
        return None

    def after_tool_call(self, ctx: Any) -> Optional[str]:
        key = self._take(ctx)
        result = ctx.tool_result
        is_error = isinstance(result, str) and result.startswith("Tool execution blocked by hook")
        self.trail.result(key, result, is_error=is_error)
        return self._refusals.pop(key, None)  # None keeps CrewAI's result

    def output(self, output: Any, agent: str = "") -> dict[str, Any]:
        """Records the crew's (or an agent's) final answer."""
        return self.trail.output(getattr(output, "raw", output), agent=agent)

    # ─── install ───────────────────────────────────────────────────────────

    def install(self) -> "VernotCrewHooks":
        if not self._installed:
            register_before_tool_call_hook(self.before_tool_call)
            register_after_tool_call_hook(self.after_tool_call)
            self._installed = True
        return self

    def uninstall(self) -> None:
        if self._installed:
            unregister_before_tool_call_hook(self.before_tool_call)
            unregister_after_tool_call_hook(self.after_tool_call)
            self._installed = False
        self.trail.flush()

    def __enter__(self) -> "VernotCrewHooks":
        return self.install()

    def __exit__(self, *exc: Any) -> None:
        self.uninstall()

    # ─── pairing ───────────────────────────────────────────────────────────

    def _remember(self, ctx: Any, key: Any) -> None:
        with self._lock:
            self._by_input[id(ctx.tool_input)] = (ctx.tool_input, key)
            self._by_name[ctx.tool_name].append(key)

    def _take(self, ctx: Any) -> Any:
        with self._lock:
            hit = self._by_input.pop(id(ctx.tool_input), None)
            q = self._by_name.get(ctx.tool_name)
            if hit is not None and hit[0] is ctx.tool_input:
                if q and hit[1] in q:
                    q.remove(hit[1])
                return hit[1]
            return q.popleft() if q else object()
