# SPDX-License-Identifier: Apache-2.0
"""VERNOT for Pipecat: every function call a voice agent makes, and what it returns, is signed by the agent's key,
hash-chained into a Trail, and optionally stamped with Vernot Cloud.

    from vernot import Vernot, create_identity, public_record
    from vernot.pipecat import VernotPipecat

    me = create_identity()
    vp = VernotPipecat(Vernot(me, [public_record(me)]), path="call.jsonl")

    vp.register(llm, {"lookup_balance": lookup_balance})     # replaces llm.register_function(...) per tool
    # when the call ends:  vp.close()

Pipecat handlers deliver their answer through `params.result_callback`, so the wrapper signs the call, runs your
handler with a result callback that signs what it returns, then passes the result on unchanged.

This signs and stamps. It holds, approves or blocks nothing: `before_call(name, args)` is the one hook point; it
runs after the call is signed and before the handler, and whatever it raises stops the handler (the error is
signed as the result and handed to the model). With stamp="required" a handler does not run unless its call was
stamped. Signed messages hold salted digests of arguments and results (redactable=True by default).
It does not sign spoken turns or audio: `vp.say("caller" | "agent", text)` keeps a turn only when stamp_scope
includes them.
"""
from __future__ import annotations

import dataclasses
import inspect
from typing import Any, Awaitable, Callable, Mapping, Optional, Union

from .message import VernotError
from .record import resolve_scope
from .sdk import Vernot
from .stamp import Stamper
from .trail import StampMode, Trail, jsonable
from .twilio_stamp import CallRecorder

__all__ = ["VernotPipecat"]

BeforeCall = Callable[[str, Any], Union[None, Awaitable[None]]]


class VernotPipecat:
    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 redactable: bool = True, before_call: Optional[BeforeCall] = None,
                 stamp_scope: Union[str, dict, None] = "tools", call_id: Optional[str] = None):
        if trail is None:
            if v is None:
                raise TypeError("VernotPipecat: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        self.trail = trail
        self._before = before_call
        self._n = 0
        self.stamp_scope = resolve_scope(stamp_scope)
        self._rec = CallRecorder(call_id or trail.trail_id, trail.v.identity, trail.stamper, self.stamp_scope,
                                 now=lambda: trail.v.now_ms())
        self._closed: Optional[dict[str, Any]] = None
        self.record: Optional[dict[str, Any]] = None

    def wrap(self, name: str, handler: Callable[[Any], Any]) -> Callable[[Any], Any]:
        """A handler with the same signature as Pipecat expects (`async def h(params)`), signed around your own."""
        async def signed(params: Any) -> None:
            call_id = getattr(params, "tool_call_id", None)
            if not call_id:
                self._n += 1
                call_id = f"{name}#{self._n}"
            args = jsonable(dict(getattr(params, "arguments", None) or {}))
            real_cb = params.result_callback
            done = False

            def sign_result(out: Any, is_error: bool) -> Optional[str]:
                """Sign the result once. Returns a message if it could not be signed (stamp="required")."""
                nonlocal done
                if done:
                    return None
                done = True
                try:
                    self.trail.result(call_id, out, is_error)
                except VernotError as e:
                    return f"Vernot could not stamp this result: {e}"
                return None

            async def result_cb(result: Any, *a: Any, **kw: Any) -> Any:
                nonlocal done
                # Intermediate async updates (is_final=False) are not the result; sign only the first final one.
                props = kw.get("properties") or (a[0] if a else None)
                if not done and getattr(props, "is_final", True) is not False:
                    problem = sign_result(result, False)
                    if problem:
                        return await real_cb({"error": problem})
                return await real_cb(result, *a, **kw)

            try:
                self.trail.call(call_id, name, args)
            except VernotError as e:
                await real_cb({"error": f"Vernot could not stamp this call, so it did not run: {e}"})
                return
            try:
                if self._before:
                    r = self._before(name, args)
                    if inspect.isawaitable(r):
                        await r
                out = handler(dataclasses.replace(params, result_callback=result_cb))
                if inspect.isawaitable(out):
                    await out
            except BaseException as e:
                sign_result(f"{type(e).__name__}: {e}", True)
                if isinstance(e, Exception):
                    await real_cb({"error": f"{type(e).__name__}: {e}"})
                    return
                raise

        signed.__name__ = getattr(handler, "__name__", name)
        return signed

    def register(self, llm: Any, handlers: Mapping[str, Callable[[Any], Any]], **opts: Any) -> None:
        """`llm.register_function(name, signed handler, **opts)` for each tool."""
        for name, h in handlers.items():
            llm.register_function(name, self.wrap(name, h), **opts)

    def say(self, speaker: str, text: str) -> None:
        """One finished spoken turn, `speaker` "caller" or "agent". Kept only when stamp_scope includes turns."""
        self._rec.say(speaker, text)

    def output(self, output: Any, agent: str = "") -> dict[str, Any]:
        return self.trail.output(output, agent=agent)

    def close(self, *_: Any) -> dict[str, Any]:
        """Seal the trail (a closing record naming the count) and flush stamps. Call it when the call ends."""
        if self._closed is not None:
            return self._closed
        rec = self.trail.seal()
        self.trail.flush()
        if self._rec.records_conversation:
            r = self._rec.close()
            if r.bundle is not None or r.files or r.error is not None:
                self.record = {"bundle": r.bundle, "files": r.files, "error": r.error}
        self._closed = rec
        return rec
