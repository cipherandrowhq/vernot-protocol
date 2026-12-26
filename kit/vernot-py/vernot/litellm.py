# SPDX-License-Identifier: Apache-2.0
"""VERNOT for LiteLLM: a signed ledger of every model call that goes through LiteLLM (SDK or proxy),
whatever provider answers it. Each completion is one signed call (model + messages) and one signed
result (the reply, including tool calls it asks for), chained and optionally stamped.

    import litellm
    from vernot.litellm import VernotLogger
    litellm.callbacks = [VernotLogger(v, path="llm-trail.jsonl", redactable=True)]

For one run inside a program that lives on, use it as a block. LiteLLM reports a call just after it returns, so the block
waits for the last reports, then takes the logger off again. Other callbacks stay:

    with VernotLogger(trail=trail):        # in async code: async with
        run_my_agent()

LiteLLM's callbacks see every call in the process, so run one such block at a time.

With redactable=True the signed records hold salted digests of the messages and replies, not the text.
Proxy: put the instance in a module and list it under `litellm_settings: callbacks:` in the config.
This records; it does not block a call. Check a trail with vernot.trail.verify_trail.
"""
from __future__ import annotations

import asyncio
import logging
import threading
import time
from typing import Any, Optional

import litellm
from litellm.integrations.custom_logger import CustomLogger

from .sdk import Vernot
from .stamp import Stamper
from .trail import StampMode, Trail

__all__ = ["VernotLogger"]


def _reply(resp: Any) -> Any:
    try:
        d = resp.model_dump() if hasattr(resp, "model_dump") else dict(resp)
        return [c.get("message") for c in d.get("choices", [])]
    except Exception:
        return str(resp)


class VernotLogger(CustomLogger):
    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 redactable: bool = False):
        super().__init__()
        if trail is None:
            if v is None:
                raise TypeError("VernotLogger: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        if trail.limit is not None:
            raise TypeError("VernotLogger records model calls after they happen, so a limit here could not stop one: wrap "
                            "your tool functions with limit.tool")
        self.trail = trail
        self._open: set = set()
        self._last = 0.0
        self._depth, self._added, self._lock = 0, [], threading.Lock()

    def log_pre_api_call(self, model, messages, kwargs):
        self._open.add(kwargs.get("litellm_call_id"))

    def __enter__(self) -> "VernotLogger":
        # In every list by hand: LiteLLM adds one logger of a class and passes over the next one.
        with self._lock:
            self._depth += 1
            if self._depth == 1:
                others = [c for c in litellm.callbacks if isinstance(c, VernotLogger) and c is not self]
                self._added = [n for n in self._LISTS if self not in getattr(litellm, n)]
                for n in self._LISTS:
                    at = getattr(litellm, n)
                    at.extend(c for c in ([self] if n in self._added else []) + others if c not in at)
        return self

    _LISTS = ("callbacks", "input_callback", "success_callback", "failure_callback", "_async_success_callback", "_async_failure_callback")

    def _settled(self) -> bool:
        return not self._open and time.monotonic() - self._last > 0.5

    def _off(self) -> None:
        with self._lock:
            self._depth -= 1
            if self._depth:
                return
            for n in self._added:  # read again, because LiteLLM puts new lists in place
                at = getattr(litellm, n)
                at[:] = [c for c in at if c is not self]
        if self._open:
            logging.getLogger("vernot").warning("VERNOT: LiteLLM had not reported the end of %d model call(s) when the block ended. They may have no receipt.", len(self._open))
            self._open.clear()

    def __exit__(self, *_: Any) -> None:
        self._last, end = time.monotonic(), time.monotonic() + 5
        while not self._settled() and time.monotonic() < end:
            time.sleep(0.05)
        self._off()

    async def __aenter__(self) -> "VernotLogger":
        return self.__enter__()

    async def __aexit__(self, *_: Any) -> None:
        self._last, end = time.monotonic(), time.monotonic() + 5
        try:
            while not self._settled() and time.monotonic() < end:
                await asyncio.sleep(0.05)
        finally:
            self._off()

    def _record(self, kwargs: dict, output: Any, is_error: bool) -> None:
        key = kwargs.get("litellm_call_id") or f"llm#{len(self.trail.records)}"
        model = str(kwargs.get("model") or "model")
        self.trail.call(key, f"llm:{model}", {"model": model, "messages": kwargs.get("messages")}, observed=True)
        self.trail.result(key, output, is_error=is_error)
        self._open.discard(kwargs.get("litellm_call_id"))
        self._last = time.monotonic()

    def log_success_event(self, kwargs, response_obj, start_time, end_time):
        self._record(kwargs, _reply(response_obj), False)

    async def async_log_success_event(self, kwargs, response_obj, start_time, end_time):
        self._record(kwargs, _reply(response_obj), False)

    def log_failure_event(self, kwargs, response_obj, start_time, end_time):
        self._record(kwargs, f"{type(kwargs.get('exception')).__name__}: {kwargs.get('exception')}", True)

    async def async_log_failure_event(self, kwargs, response_obj, start_time, end_time):
        self.log_failure_event(kwargs, response_obj, start_time, end_time)
