# SPDX-License-Identifier: Apache-2.0
"""LangChain v1 agent middleware that signs every tool call and its result."""
from __future__ import annotations

import asyncio
from typing import Any, Awaitable, Callable, Optional

from langchain.agents.middleware import AgentMiddleware
from langchain.agents.middleware.types import ToolCallRequest
from langchain_core.messages import ToolMessage
from vernot import Vernot
from vernot.message import VernotError
from vernot.sdk import fresh_id
from vernot.stamp import Stamper
from vernot.trail import StampMode, Trail

from ._values import answer_kept, check_setup, error_of, flush_trail, output_of, seal_trail, signable

TOOL_CALL_ID_META_KEY = "vernot.tool_call_id"

__all__ = ["VernotMiddleware", "TOOL_CALL_ID_META_KEY"]


class VernotMiddleware(AgentMiddleware):
    """Signs each tool call before the tool runs and its result after, in one hash-chained trail.

    Pass a `Vernot` (your agent's key) or a ready `Trail`. `stamp="required"` with a `Stamper` makes the
    call fail closed: if the call cannot be stamped, the tool does not run and the model gets an error
    ToolMessage. Once a tool has run, its answer is always returned; a refused stamp on the result stays on
    the record. The default `stamp="best_effort"` stamps beside the agent; with vernot
    0.7.5 a sync tool call waits up to 2 seconds for its receipt, so Stop in the VERNOT Cloud dashboard works.
    """

    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 record_output: bool = True, redactable: bool = False):
        super().__init__()
        given = trail
        if trail is None:
            if v is None:
                raise TypeError("VernotMiddleware: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        check_setup("VernotMiddleware", trail, given, path, stamper, stamp, redactable)
        self.trail = trail
        self.record_output = record_output

    def flush(self, timeout: Optional[float] = None) -> None:
        """Waits for background stamps and file writes, and with no `timeout` sends again any stamp an outage held up."""
        flush_trail(self.trail, timeout)

    def seal(self) -> None:
        """Ends the trail with a signed closing record, so records cut from its end are noticed by
        `verify_trail(..., require_sealed=True)`. Call it once, when the agent is finished for good and no tool is
        running. If the closing stamp is refused, the trail is sealed all the same and the record says so."""
        seal_trail(self.trail)

    # ─── helpers ──────────────────────────────────────────────────────────

    def _start(self, request: ToolCallRequest) -> tuple[str, Optional[ToolMessage]]:
        """Signs the call. Returns this run's own key for it (model ids can repeat) and, when it may not run, the reply."""
        tc, key = request.tool_call, fresh_id("tc")
        name, call_id = str(tc.get("name") or "tool"), str(tc.get("id") or key)
        try:
            self.trail.call(key, signable(name), signable(tc.get("args") or {}), {TOOL_CALL_ID_META_KEY: signable(call_id)})
        except VernotError as e:
            if e.code != "stamp_failed":
                raise
            # The refused call stays in the trail with no result: it never ran.
            return key, ToolMessage(content=f"Tool call blocked: VERNOT could not stamp this call ({e}).",
                                    tool_call_id=call_id, name=name, status="error")
        return key, None

    def _finish(self, request: ToolCallRequest, key: str, out: Any = None, error: Optional[BaseException] = None) -> None:
        output, is_error = error_of(error) if error is not None else output_of(out, request.tool_call.get("id"))
        with answer_kept():
            self.trail.result(key, output, is_error=is_error)

    # ─── hooks ────────────────────────────────────────────────────────────

    def wrap_tool_call(self, request: ToolCallRequest, handler: Callable[[ToolCallRequest], Any]) -> Any:
        key, blocked = self._start(request)
        if blocked is not None:
            return blocked
        try:
            out = handler(request)
        except Exception as e:
            self._finish(request, key, error=e)
            raise
        self._finish(request, key, out)
        return out

    async def awrap_tool_call(self, request: ToolCallRequest,
                              handler: Callable[[ToolCallRequest], Awaitable[Any]]) -> Any:
        # Signing and stamping block, so they run on a worker thread, off the event loop.
        key, blocked = await asyncio.to_thread(self._start, request)
        if blocked is not None:
            return blocked
        try:
            out = await handler(request)
        except (Exception, asyncio.CancelledError) as e:  # shielded: a cancelled run still signs what happened
            await asyncio.shield(asyncio.to_thread(self._finish, request, key, None, e))
            raise
        await asyncio.to_thread(self._finish, request, key, out)
        return out

    def after_agent(self, state: Any, runtime: Any) -> None:
        if not self.record_output:
            return None
        msgs = state.get("messages") if isinstance(state, dict) else None
        if msgs:
            last = msgs[-1]
            with answer_kept():
                self.trail.output(signable(getattr(last, "content", last)))
        return None
