# SPDX-License-Identifier: Apache-2.0
"""Why a trail did not let a tool run: over a spending limit, or the agent was stopped in VERNOT Cloud.

Stop: before a tool runs, a trail asks Cloud whether the agent was stopped, and waits for the answer, never longer than
STOP_WAIT_S. A Cloud that does not know the question says it with the receipts: a stopped agent's is refused with
`agent_stopped`, and one that lands says it may go on."""
from __future__ import annotations

import os
import threading
import time
import weakref
from concurrent.futures import Future, InvalidStateError, wait
from typing import Any, Callable, Literal, Optional, Union

from .message import VernotError

STOP_WAIT_S = 2.0
STOP_SKIP_S = 30.0  # after Cloud was too slow or down, calls go on without waiting for this long
SURE_WAIT_S = 6.0  # the longest a call waits when it may only run once Cloud said that the agent may work (block_if_unsure)
_COPY_AGE_S = 60.0  # receipts go by a copy of the account that can be this old; the question reads the newest one


class ToolRefusedError(VernotError):
    """The trail refused this call, so the tool must not run. The refusal is already signed as the call's result."""

    def __init__(self, code: str, detail: str):
        super().__init__(code, f"{detail} The call did not run.")


class AgentStoppedError(ToolRefusedError):
    """Someone pressed Stop for this agent in VERNOT Cloud. It works again once they press Start."""

    def __init__(self, tool: str):
        super().__init__("agent_stopped", "This agent was stopped in the VERNOT Cloud dashboard.")
        self.tool = tool


class StopUnknownError(ToolRefusedError):
    """VERNOT Cloud did not say that the agent may work, and this tool runs only when it does (block_if_unsure)."""

    def __init__(self, tool: str):
        super().__init__("stop_unknown", "VERNOT Cloud did not say that this agent may work. Try again in a few minutes.")
        self.tool = tool


def refusal_text(e: BaseException, otherwise: str) -> str:
    """What to tell the model: the refusal's own words, or `otherwise` when the call was stopped for another reason."""
    return str(e) if isinstance(e, ToolRefusedError) else otherwise


StopAnswer = Union[bool, None, Literal["unknown"]]
"""What Cloud says to the question. "unknown": this Cloud does not know the question. None: no answer."""


class StopState:
    """What Cloud last said about Stop, for one Stamper and signing key. Jobs that share a Stamper share this."""

    def __init__(self) -> None:
        self.stopped = False
        self._lock = threading.Lock()
        self._sent = 0
        self._heard = 0  # number of the newest stamp that said so, because answers can arrive out of order
        self._asked = self._answered = 0  # the same for questions
        self._skip_until = self._ask_skip_until = 0.0  # until when calls don't wait for a receipt, and for an answer
        self._told_stopped_at: Optional[float] = None  # when Cloud last answered the question with "stopped"
        self._open: "Optional[tuple[int, float, Future[StopAnswer]]]" = None  # the newest question: the process that asked, when, and its answer

    def next(self) -> int:
        with self._lock:
            self._sent += 1
            return self._sent

    def heard(self, n: int, status: str, reason: Optional[str], took: float) -> None:
        """`took`: seconds the answer took."""
        says = False if status == "stamped" else True if status == "rejected" and reason == "agent_stopped" else None
        with self._lock:
            if says is None or n < self._heard:
                return
            if not says and self.stopped and self._told_stopped_at is not None and time.monotonic() - self._told_stopped_at < _COPY_AGE_S:
                return  # a receipt made from an old copy is no sign that someone pressed Start
            self._heard, self.stopped = n, says
            if took < STOP_WAIT_S:  # a late answer says nothing good about the next, so calls still go on without waiting
                self._skip_until = 0.0

    def ask(self, question: Callable[[], Any], sure: bool = False) -> "Future[StopAnswer]":
        """Asks Cloud whether the agent was stopped, beside the caller. Each call asks for itself: an answer to an older question
        can be from before someone pressed Stop. While Cloud is slow and calls don't wait, they share one."""
        at = time.monotonic()
        with self._lock:
            o = self._open
            if not sure and o is not None and o[0] == os.getpid() and at < self._ask_skip_until and at - o[1] < STOP_WAIT_S:
                return o[2]
            self._asked += 1
            n, out = self._asked, Future()  # type: ignore[var-annotated]
            self._open = (os.getpid(), at, out)

        def run() -> None:
            says: StopAnswer = None
            try:
                a = question()
                says = a if isinstance(a, bool) else "unknown" if a == "unknown" else None
            except Exception:
                pass
            if isinstance(says, bool):
                with self._lock:
                    if time.monotonic() - at < STOP_WAIT_S:
                        self._ask_skip_until = 0.0
                    if n < self._answered:  # a newer question was answered first
                        says = self._told_stopped_at is not None
                    else:
                        self._answered, self._heard, self.stopped = n, self._sent, says  # newer than every stamp sent so far
                        self._told_stopped_at = time.monotonic() if says else None
            out.set_result(says)
        try:
            threading.Thread(target=run, name="vernot-stop", daemon=True).start()
        except RuntimeError:  # the program is ending
            out.set_result(None)
        return out


class StopWait:
    """What one call waits for: what Cloud answers to the question and, where there is no answer, the call's own stamp.
    `sure`: the call may not run without an answer, so it always waits, and longer. When the agent is known to be stopped it
    always waits too: this may be the first call after Start."""

    def __init__(self, state: StopState, stamp: Optional[Future], asked: Optional[Future], sure: bool) -> None:
        self._state, self._stamp, self._asked, self._sure = state, stamp, asked, sure
        now, always = time.monotonic(), sure or state.stopped
        self._asks = asked is not None and (always or now >= state._ask_skip_until)
        self._reads = stamp is not None and (always or now >= state._skip_until)
        self.most = SURE_WAIT_S if sure else STOP_WAIT_S if self._asks or self._reads else 0.0
        self.done: "Future[None]" = Future()
        if self._asks:
            asked.add_done_callback(lambda f: self._finish() if isinstance(f.result(), bool) else self._read())  # type: ignore[union-attr]
        else:
            self._read()

    def _read(self) -> None:
        if self._reads:
            self._stamp.add_done_callback(lambda _: self._finish())  # type: ignore[union-attr]
        else:
            self._finish()

    def _finish(self) -> None:
        try:
            self.done.set_result(None)
        except InvalidStateError:
            pass

    def late(self) -> None:
        """Nothing came in time, so the next calls don't wait for it."""
        until = time.monotonic() + STOP_SKIP_S
        if self._asks and not self._asked.done():  # type: ignore[union-attr]
            self._state._ask_skip_until = until
        if self._reads and not self._stamp.done():  # type: ignore[union-attr]
            self._state._skip_until = until

    def wait(self) -> None:
        if self.most and wait([self.done], self.most).not_done:
            self.late()

    @property
    def says(self) -> StopAnswer:
        """True: stopped. False: Cloud said that the agent may work."""
        a: StopAnswer = "unknown" if self._asked is None else self._asked.result() if self._asked.done() else None
        return a if isinstance(a, bool) else self._state.stopped or a


_states: "weakref.WeakKeyDictionary[Any, dict[str, StopState]]" = weakref.WeakKeyDictionary()
_states_lock = threading.Lock()


def stop_state(stamper: Any, key_id: str) -> StopState:
    with _states_lock:
        try:
            return _states.setdefault(stamper, {}).setdefault(key_id, StopState())
        except TypeError:  # a stamper of your own that cannot be a dictionary key
            return StopState()
