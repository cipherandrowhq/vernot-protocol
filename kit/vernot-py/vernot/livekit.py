# SPDX-License-Identifier: Apache-2.0
"""VERNOT for LiveKit Agents: every tool call and tool result of a voice agent is signed by the agent's key,
hash-chained into a Trail, and optionally stamped with Vernot Cloud.

    from livekit.agents import Agent, function_tool
    from vernot import Vernot, create_identity, public_record
    from vernot.livekit import VernotLiveKit

    me = create_identity()
    vk = VernotLiveKit(Vernot(me, [public_record(me)]), path="call.jsonl")

    class Assistant(Agent):
        def __init__(self):
            super().__init__(instructions="...", tools=vk.wrap_all([lookup_balance]))

    # in the entrypoint (LiveKit awaits the callback, and close() is not async):
    #   async def finish(): await asyncio.to_thread(vk.close)
    #   ctx.add_shutdown_callback(finish)

`vk.tool(...)` is the same as livekit's `function_tool` with signing built in. `vk.wrap(tool)` signs a tool that
already exists (a `@function_tool` function, a method on an Agent, or a raw tool).

This signs and stamps. It holds, approves or blocks nothing: `before_call(name, args)` is the one hook point. It runs
after the call is signed and before the tool, and whatever it raises stops the tool; the error is signed as the
result and the model is told. Holds, approvals and kill are Vernot Cloud (the paid gateway) features that plug in
there. With stamp="required" a tool does not run unless its call was stamped. Signed messages hold salted digests
of arguments and results, not the values (redactable=True is the default here: voice calls carry personal data).

Stamp what was said (optional). `stamp_scope` is "tools" by default: nothing but the tool trail. One line more:

    vk = VernotLiveKit(v, stamper=stamper, stamp_scope="conversation")
    vk.attach(session)          # in the entrypoint, after AgentSession(...)

stamps each finished spoken turn and the transcript as one record bundle at `close()` (`vk.record`: bundle, files,
error). Keep `files` with the bundle. The bundle holds names and SHA-256 hashes, never what was said, and the stamp
is blind. Scope "everything" also lists a recording you saved yourself (`vk.add_recording(path)`, e.g. from LiveKit
Egress); the audio is hashed from that file and never read by Vernot. It proves the text is unchanged since the stamp,
not that it matches the audio or that speech-to-text was right. One extra receipt per call.
"""
from __future__ import annotations

import functools
import inspect
from typing import Any, Awaitable, Callable, Iterable, Optional, Union

from livekit.agents import RunContext, ToolError
from livekit.agents.llm import FunctionTool, RawFunctionTool, function_tool

from .message import VernotError
from .record import hash_file, resolve_scope
from .sdk import Vernot
from .tool_refused import refusal_text
from .stamp import Stamper
from .twilio_stamp import CallRecorder
from .trail import StampMode, Trail, jsonable

__all__ = ["VernotLiveKit"]

BeforeCall = Callable[[str, Any], Union[None, Awaitable[None]]]


class VernotLiveKit:
    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 redactable: bool = True, before_call: Optional[BeforeCall] = None,
                 stamp_scope: Union[str, dict, None] = "tools", call_id: Optional[str] = None):
        if trail is None:
            if v is None:
                raise TypeError("VernotLiveKit: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        self.trail = trail
        self._before = before_call
        self._n = 0
        self.stamp_scope = resolve_scope(stamp_scope)
        self._call_id = call_id or trail.trail_id
        # Turns and transcript go through the same recorder as the Twilio kit: salted, capped, one bundle.
        self._rec = CallRecorder(self._call_id, trail.v.identity, trail.stamper, self.stamp_scope, now=lambda: trail.v.now_ms())
        self._closed: Optional[dict[str, Any]] = None
        self.record: Optional[dict[str, Any]] = None  # after close(): {"bundle", "files", "error"}

    # -- signing ---------------------------------------------------------------------------------------------

    def _signed(self, name: str, func: Callable[..., Any], raw: bool) -> Callable[..., Any]:
        """The same function, with its call and result signed around it. Same signature, so LiveKit builds the same schema."""
        sig = inspect.signature(func)

        async def run(*a: Any, **kw: Any) -> Any:
            ctx = next((x for x in (*a, *kw.values()) if isinstance(x, RunContext)), None)
            call_id = getattr(getattr(ctx, "function_call", None), "call_id", None)
            if not call_id:
                self._n += 1
                call_id = f"{name}#{self._n}"
            if raw:
                given = next((x for x in a if isinstance(x, dict)), kw.get("raw_arguments", {}))
            else:
                bound = sig.bind_partial(*a, **kw).arguments
                given = {k: v for k, v in bound.items() if k not in ("self", "cls") and not isinstance(v, RunContext)}
            args = jsonable(given)
            try:
                await self.trail.acall(call_id, name, args, _spend=(name, given))
            except VernotError as e:
                raise ToolError(refusal_text(e, f"Vernot could not stamp this call, so it did not run: {e}")) from e
            try:
                if self._before:
                    r = self._before(name, args)
                    if inspect.isawaitable(r):
                        await r
                out = func(*a, **kw)
                if inspect.isawaitable(out):
                    out = await out
            except BaseException as e:
                self.trail.result(call_id, f"{type(e).__name__}: {e}", True)
                raise
            self.trail.result(call_id, out, False)
            return out

        functools.update_wrapper(run, func)
        return run

    def tool(self, f: Optional[Callable[..., Any]] = None, **opts: Any) -> Any:
        """Like livekit's `@function_tool` (same options), with the call and result signed."""
        def deco(fn: Callable[..., Any]) -> Any:
            name = opts.get("name") or fn.__name__
            return function_tool(self._signed(name, fn, bool(opts.get("raw_schema"))), **opts)
        return deco(f) if f is not None else deco

    def wrap(self, tool: Any) -> Any:
        """A signed copy of an existing tool (function tool or raw tool). Other tools (provider tools) are returned as they are."""
        if not isinstance(tool, (FunctionTool, RawFunctionTool)):
            return tool
        inner = tool._func
        wrapped = self._signed(tool.info.name, inner, isinstance(tool, RawFunctionTool))
        new = type(tool)(wrapped, tool.info, instance=tool._instance)
        if tool._instance is not None:  # as LiveKit's own binding: hide the instance parameter from the signature
            params = list(inspect.signature(inner).parameters.values())[1:]
            new.__signature__ = inspect.signature(inner).replace(parameters=params)  # type: ignore[attr-defined]
        return new

    def wrap_all(self, tools: Iterable[Any]) -> list[Any]:
        return [self.wrap(t) for t in tools]

    # -- the rest of the trail -------------------------------------------------------------------------------

    def say(self, speaker: str, text: str) -> None:
        """One finished spoken turn, `speaker` "caller" or "agent". Kept only when stamp_scope includes messages or transcripts."""
        self._rec.say(speaker, text)

    def attach(self, session: Any) -> None:
        """Listen to a LiveKit `AgentSession`: each finished user and assistant message becomes a turn (`conversation_item_added`)."""
        def on_item(ev: Any) -> None:
            item = getattr(ev, "item", None)
            who = {"user": "caller", "assistant": "agent"}.get(getattr(item, "role", None))
            text = getattr(item, "text_content", None)
            if who and text:
                self.say(who, text)
        session.on("conversation_item_added", on_item)

    def add_recording(self, path: str, mime: str = "audio/ogg") -> None:
        """A recording you saved (for example from LiveKit Egress), hashed from the file. Kept only with scope "everything"."""
        if not self.stamp_scope["recordings"]:
            return
        h = hash_file(path)
        self._rec.recording({"name": path.replace("\\", "/").rsplit("/", 1)[-1], "sha256": h["sha256"], "size": h["size"], "mime": mime})

    def _stamp_conversation(self) -> Optional[dict[str, Any]]:
        if not self._rec.records_conversation:
            return None
        r = self._rec.close()
        if r.bundle is None and not r.files and r.error is None:
            return None
        return {"bundle": r.bundle, "files": r.files, "error": r.error}

    def output(self, output: Any, agent: str = "") -> dict[str, Any]:
        """Sign what the agent finally said (one spoken turn, or the call summary)."""
        return self.trail.output(output, agent=agent)

    def close(self, *_: Any) -> dict[str, Any]:
        """Seal the trail (a closing record naming the count, so cut-off records show) and flush stamps.
        Call it from an async shutdown callback: LiveKit awaits the callback, so passing close itself logs an error."""
        if self._closed is not None:  # a second shutdown callback must not seal or stamp again
            return self._closed
        rec = self.trail.seal()
        self.trail.flush()
        self.record = self._stamp_conversation()
        self._closed = rec
        return rec
