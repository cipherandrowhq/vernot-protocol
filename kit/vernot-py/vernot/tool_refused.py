# SPDX-License-Identifier: Apache-2.0
"""Why a trail did not let a tool run: over a spending limit, or the agent was stopped in VERNOT Cloud.

Stop: every stamp says whether the agent may work. A stopped agent's receipt is refused with `agent_stopped`, and one that
lands says it may go on. A trail waits for a tool call's stamp before the tool runs, never longer than STOP_WAIT_S."""
from __future__ import annotations

import threading
import time
import weakref
from concurrent.futures import Future, wait
from typing import Any, Optional

from .message import VernotError

STOP_WAIT_S = 2.0
STOP_SKIP_S = 30.0  # after Cloud was too slow or down, calls go on without waiting for this long


class ToolRefusedError(VernotError):
    """The trail refused this call, so the tool must not run. The refusal is already signed as the call's result."""

    def __init__(self, code: str, detail: str):
        super().__init__(code, f"{detail} The call did not run.")


class AgentStoppedError(ToolRefusedError):
    """Someone pressed Stop for this agent in VERNOT Cloud. It works again once they press Start."""

    def __init__(self, tool: str):
        super().__init__("agent_stopped", "This agent was stopped in the VERNOT Cloud dashboard.")
        self.tool = tool


def refusal_text(e: BaseException, otherwise: str) -> str:
    """What to tell the model: the refusal's own words, or `otherwise` when the call was stopped for another reason."""
    return str(e) if isinstance(e, ToolRefusedError) else otherwise


class StopState:
    """What Cloud last said about Stop, for one Stamper and signing key. Jobs that share a Stamper share this."""

    def __init__(self) -> None:
        self.stopped = False
        self._lock = threading.Lock()
        self._sent = 0
        self._heard = 0  # number of the newest stamp that said so, because answers can arrive out of order
        self._skip_until = 0.0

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
            self._heard, self.stopped = n, says
            if took < STOP_WAIT_S:  # a late answer says nothing good about the next, so calls still go on without waiting
                self._skip_until = 0.0

    def should_wait(self) -> bool:
        """When it is known to be stopped, always ask: this may be the first call after Start."""
        return self.stopped or time.monotonic() >= self._skip_until

    def slow(self) -> None:
        self._skip_until = time.monotonic() + STOP_SKIP_S

    def wait(self, answer: Optional[Future]) -> bool:
        if answer is not None and self.should_wait() and wait([answer], STOP_WAIT_S).not_done:
            self.slow()
        return self.stopped


_states: "weakref.WeakKeyDictionary[Any, dict[str, StopState]]" = weakref.WeakKeyDictionary()
_states_lock = threading.Lock()


def stop_state(stamper: Any, key_id: str) -> StopState:
    with _states_lock:
        try:
            return _states.setdefault(stamper, {}).setdefault(key_id, StopState())
        except TypeError:  # a stamper of your own that cannot be a dictionary key
            return StopState()
