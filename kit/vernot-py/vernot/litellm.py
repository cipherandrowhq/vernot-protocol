# SPDX-License-Identifier: Apache-2.0
"""VERNOT for LiteLLM: a signed ledger of every model call that goes through LiteLLM (SDK or proxy),
whatever provider answers it. Each completion is one signed call (model + messages) and one signed
result (the reply, including tool calls it asks for), chained and optionally stamped.

    import litellm
    from vernot.litellm import VernotLogger
    litellm.callbacks = [VernotLogger(v, path="llm-trail.jsonl", redactable=True)]

With redactable=True the signed records hold salted digests of the messages and replies, not the text.
Proxy: put the instance in a module and list it under `litellm_settings: callbacks:` in the config.
This records; it does not block a call. Check a trail with vernot.trail.verify_trail.
"""
from __future__ import annotations

from typing import Any, Optional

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

    def _record(self, kwargs: dict, output: Any, is_error: bool) -> None:
        key = kwargs.get("litellm_call_id") or f"llm#{len(self.trail.records)}"
        model = str(kwargs.get("model") or "model")
        self.trail.call(key, f"llm:{model}", {"model": model, "messages": kwargs.get("messages")}, observed=True)
        self.trail.result(key, output, is_error=is_error)

    def log_success_event(self, kwargs, response_obj, start_time, end_time):
        self._record(kwargs, _reply(response_obj), False)

    async def async_log_success_event(self, kwargs, response_obj, start_time, end_time):
        self._record(kwargs, _reply(response_obj), False)

    def log_failure_event(self, kwargs, response_obj, start_time, end_time):
        self._record(kwargs, f"{type(kwargs.get('exception')).__name__}: {kwargs.get('exception')}", True)

    async def async_log_failure_event(self, kwargs, response_obj, start_time, end_time):
        self.log_failure_event(kwargs, response_obj, start_time, end_time)
