# SPDX-License-Identifier: Apache-2.0
"""Stamping for short-lived containers (serverless functions, CI jobs, ephemeral sandboxes, zero-data-retention runtimes).

A background Stamper that sends blind requests (spec 10.4.1: only the signature and a digest leave the process,
never the message) and flushes what is still queued when the process is told to stop.

    from vernot import ephemeral_stamper
    e = ephemeral_stamper("https://api.vernot.dev", api_key, signer_public_key=identity.public_key)
    e.stamper.stamp(envelope)      # queues at once, no network wait
    # SIGTERM or a normal exit flushes the queue (up to timeout_s) before the process ends

Where no signal or exit hook runs (a runtime that freezes after the handler returns), call `e.dispose()` as the
last thing the handler does. The queue is in memory: a container killed without warning (SIGKILL, power loss)
loses what was not yet sent. The signed messages are not lost; stamp them again later, a retry is billed once.
"""
from __future__ import annotations

import atexit
import os
import signal
import threading
from typing import Any, Callable, Optional

from .stamp import MemoryStampStore, Stamper


class Ephemeral:
    def __init__(self, stamper: Stamper, timeout_s: float, on_unsent: Optional[Callable[[int], None]]) -> None:
        self.stamper = stamper
        self._timeout_s, self._on_unsent = timeout_s, on_unsent
        self._lock = threading.Lock()
        self._left: Optional[int] = None
        self._restore: list[tuple[int, Any]] = []
        self._atexit_registered = False

    def dispose(self) -> int:
        """Flushes the queue now (up to timeout_s), removes the hooks, returns how many stamps are left unsent. Safe to call twice."""
        with self._lock:
            if self._left is None:
                self._unhook()
                self._left = self.stamper.close(self._timeout_s)
                if self._left and self._on_unsent:
                    self._on_unsent(self._left)
            return self._left

    def _unhook(self) -> None:
        if self._atexit_registered:
            atexit.unregister(self.dispose)
            self._atexit_registered = False
        for sig, prev in self._restore:
            try:
                signal.signal(sig, prev)
            except (ValueError, OSError):
                pass
        self._restore = []

    def _install(self, signals: tuple[int, ...]) -> None:
        atexit.register(self.dispose)
        self._atexit_registered = True
        if threading.current_thread() is not threading.main_thread():
            return  # Python only allows signal handlers on the main thread; atexit still flushes on a normal end
        for sig in signals:
            prev = signal.getsignal(sig)

            def handler(signum: int, frame: Any, prev: Any = prev) -> None:
                self.dispose()
                if callable(prev):
                    prev(signum, frame)
                elif prev == signal.SIG_IGN:
                    return
                else:  # SIG_DFL or None: the default action is to end the process
                    signal.signal(signum, signal.SIG_DFL)
                    os.kill(os.getpid(), signum)

            try:
                signal.signal(sig, handler)
                self._restore.append((sig, prev))
            except (ValueError, OSError):
                pass


def ephemeral_stamper(api_url: str, api_key: str, *, timeout_s: float = 8.0, on_unsent: Optional[Callable[[int], None]] = None,
                      signals: tuple[int, ...] = (signal.SIGTERM, signal.SIGINT), hook: bool = True, **stamper_args: Any) -> Ephemeral:
    """A background, blind Stamper with an in-memory queue that flushes on SIGTERM, SIGINT and normal exit.
    timeout_s: longest wait for the queue to empty at shutdown (most platforms give 10 s after SIGTERM).
    on_unsent(n): called with how many stamps were still unsent when the flush gave up.
    hook=False installs nothing (call dispose() yourself). Other arguments go to Stamper (signer_public_key, on_error, ...)."""
    for k in ("mode", "store"):
        stamper_args.pop(k, None)
    stamper_args.setdefault("blind", True)
    e = Ephemeral(Stamper(api_url, api_key, store=MemoryStampStore(), mode="background", **stamper_args), timeout_s, on_unsent)
    if hook:
        e._install(signals)
    return e
