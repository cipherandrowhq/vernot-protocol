# SPDX-License-Identifier: Apache-2.0
"""Builders for the VERNOT callback handler: from environment, and attached to tools directly."""
from __future__ import annotations

import os
import warnings
from collections.abc import Sequence
from typing import Any, TypeVar

from langchain_core.callbacks import BaseCallbackManager
from langchain_core.tools import BaseTool
from vernot import Identity, Stamper, Vernot, load_or_create_identity, public_record, register_agent_key
from vernot.langchain import VernotCallbackHandler as _BaseHandler
from vernot.trail import StampMode, Trail

from ._values import answer_kept, check_setup, error_of, flush_trail, output_of, seal_trail, signable

__all__ = ["VernotCallbackHandler", "sign_tools", "vernot_handler"]

DEFAULT_API_URL = "https://api.vernot.dev"
T = TypeVar("T", bound=BaseTool)


class _Output:
    """The shape the base handler reads a tool's output from."""

    def __init__(self, content: Any, is_error: bool = False):
        self.content, self.status = content, "error" if is_error else "success"


class VernotCallbackHandler(_BaseHandler):
    """The SDK's LangChain handler, with the same promises as `VernotMiddleware`: `stamp="required"` without a
    working Stamper is an error, any argument or answer can be signed, and once a tool has run, a refused stamp
    on its result stays on the record instead of losing the answer."""

    def __init__(self, v: Vernot | None = None, *, trail: Trail | None = None, path: str | None = None, stamper: Stamper | None = None,
                 stamp: StampMode = "best_effort", redactable: bool = False, **kwargs: Any):
        super().__init__(v, trail=trail, path=path, stamper=stamper, stamp=stamp, redactable=redactable, **kwargs)
        check_setup("VernotCallbackHandler", self.trail, trail, path, stamper, stamp, redactable)

    def flush(self, timeout: float | None = None) -> None:
        """Waits for background stamps and file writes, and with no `timeout` sends again any stamp an outage held up."""
        flush_trail(self.trail, timeout)

    def seal(self) -> None:
        """Ends the trail with a signed closing record. See `VernotMiddleware.seal`."""
        seal_trail(self.trail)

    def on_tool_start(self, serialized: dict[str, Any], input_str: str, *, inputs: dict[str, Any] | None = None, **kwargs: Any) -> None:
        super().on_tool_start(serialized, signable(input_str), inputs=signable(inputs) if isinstance(inputs, dict) else None, **kwargs)

    def on_tool_end(self, output: Any, **kwargs: Any) -> None:
        with answer_kept():
            super().on_tool_end(_Output(*output_of(output)), **kwargs)

    def on_tool_error(self, error: BaseException, **kwargs: Any) -> None:
        with answer_kept():
            super().on_tool_end(_Output(*error_of(error)), **kwargs)

    def on_chain_end(self, outputs: Any, **kwargs: Any) -> None:
        if isinstance(outputs, dict) and isinstance(outputs.get("messages"), list) and outputs["messages"]:
            last = outputs["messages"][-1]
            outputs = getattr(last, "content", last)
        with answer_kept():
            super().on_chain_end(signable(outputs) if kwargs.get("parent_run_id") is None else None, **kwargs)


def vernot_handler(agent_id: str, *, identity: Identity | None = None, path: str | None = None,
                   api_key: str | None = None, api_url: str | None = None, stamp: str = "best_effort",
                   **kwargs: Any) -> VernotCallbackHandler:
    """A ready callback handler for one agent.

    identity: the agent's key; default is the key file at ~/.vernot/identity.json (made on first use).
    api_key:  VERNOT Cloud API key; default is $VERNOT_API_KEY. With none, records are signed and chained
              locally and not stamped. With one, the agent's public key is registered (once) and each record
              is stamped in the background. If Cloud cannot be reached, "best_effort" warns and carries on. Only a digest of each record and its signature are sent.
    stamp:    "best_effort" (default), or "required" to stop a tool from running when its call is not stamped.
    Other keyword arguments go to VernotCallbackHandler (to=, redactable=, record_output=, ...).
    """
    idt = identity or load_or_create_identity()
    key = api_key if api_key is not None else os.environ.get("VERNOT_API_KEY")
    url = api_url or os.environ.get("VERNOT_API_URL") or DEFAULT_API_URL
    stamper = None
    if key:
        try:
            reg = register_agent_key(url, key, idt, agent_id)
            failed, down = reg.get("status") == "failed", int(reg.get("http_status") or 0) >= 500
            why = reg.get("error")
        except OSError as e:  # no network, or a timeout
            failed, down, why = True, True, e
        if failed and down and stamp != "required":
            warnings.warn(f"VERNOT Cloud could not be reached ({why}). The agent runs and signs; if its key was never "
                          "registered, stamps are refused until this is called again.", RuntimeWarning, stacklevel=2)
        elif failed:
            raise RuntimeError(f"could not register the agent key with VERNOT Cloud: {why}")
        stamper = Stamper(url, key, signer_public_key=idt.public_key)  # inline: the trail has its own thread, and keeps the receipt
    elif stamp == "required":
        raise ValueError('stamp="required" needs a VERNOT Cloud API key (api_key= or $VERNOT_API_KEY)')
    v = Vernot(idt, [public_record(idt)])
    return VernotCallbackHandler(v, path=path, stamper=stamper, stamp=stamp, **kwargs)  # type: ignore[arg-type]


def sign_tools(tools: Sequence[T], handler: VernotCallbackHandler) -> list[T]:
    """Copies of `tools` that always report to `handler`, with no need to pass callbacks at invoke time.

    Use it when you cannot control the run config (a tool handed to someone else's agent). The originals
    are not changed. Calls and results are signed; the final answer is only recorded when the handler is
    passed in the run config as well."""
    out: list[T] = []
    for t in tools:
        existing = t.callbacks.handlers if isinstance(t.callbacks, BaseCallbackManager) else (t.callbacks or [])
        if handler in existing:
            out.append(t)
            continue
        if isinstance(t.callbacks, BaseCallbackManager):
            mgr = t.callbacks.copy()
            mgr.add_handler(handler, inherit=False)
            out.append(t.model_copy(update={"callbacks": mgr}))
        else:
            out.append(t.model_copy(update={"callbacks": [*(t.callbacks or []), handler]}))
    return out
