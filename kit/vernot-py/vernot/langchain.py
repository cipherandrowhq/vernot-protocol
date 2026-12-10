# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for LangChain and LangGraph: every tool call, tool result and final answer
is signed by the agent's key, chained, and optionally stamped.

    from vernot.langchain import VernotCallbackHandler
    agent.invoke({"messages": [...]}, config={"callbacks": [VernotCallbackHandler(v, path="trail.jsonl")]})

With stamp="required" a tool does not run unless its call was stamped: the handler raises and
LangChain stops the run. Check a trail later with vernot.trail.verify_trail.
"""
from __future__ import annotations

from typing import Any, Optional
from uuid import UUID

from langchain_core.callbacks import BaseCallbackHandler

from .sdk import Vernot
from .stamp import Stamper
from .trail import StampMode, Trail

__all__ = ["VernotCallbackHandler"]


def _final_output(outputs: Any) -> Any:
    """The last message of a LangGraph state, or the chain's outputs as they are."""
    if isinstance(outputs, dict) and isinstance(outputs.get("messages"), list) and outputs["messages"]:
        last = outputs["messages"][-1]
        return getattr(last, "content", last)
    return outputs


class VernotCallbackHandler(BaseCallbackHandler):
    """A LangChain callback handler that writes a signed VERNOT trail. Pass it in `callbacks`."""

    run_inline = True  # keep call order: sign on the thread that runs the tool

    def __init__(self, v: Optional[Vernot] = None, *, trail: Optional[Trail] = None, to: Optional[str] = None,
                 path: Optional[str] = None, stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort",
                 record_output: bool = True, redactable: bool = False):
        if trail is None:
            if v is None:
                raise TypeError("VernotCallbackHandler: pass a Vernot or a Trail")
            trail = Trail(v, to=to, path=path, stamper=stamper, stamp=stamp, redactable=redactable)
        self.trail = trail
        self.record_output = record_output
        # Required stamping must stop the run, so LangChain has to see our errors.
        self.raise_error = trail.stamp_mode == "required" and trail.stamper is not None

    def on_tool_start(self, serialized: dict[str, Any], input_str: str, *, run_id: UUID,
                      parent_run_id: Optional[UUID] = None, inputs: Optional[dict[str, Any]] = None, **kwargs: Any) -> None:
        name = (serialized or {}).get("name") or kwargs.get("name") or "tool"
        self.trail.call(run_id, name, inputs if isinstance(inputs, dict) else {"input": input_str})

    def on_tool_end(self, output: Any, *, run_id: UUID, parent_run_id: Optional[UUID] = None, **kwargs: Any) -> None:
        self.trail.result(run_id, getattr(output, "content", output), is_error=getattr(output, "status", "") == "error")

    def on_tool_error(self, error: BaseException, *, run_id: UUID, parent_run_id: Optional[UUID] = None, **kwargs: Any) -> None:
        self.trail.result(run_id, f"{type(error).__name__}: {error}", is_error=True)

    def on_chain_end(self, outputs: Any, *, run_id: UUID, parent_run_id: Optional[UUID] = None, **kwargs: Any) -> None:
        if self.record_output and parent_run_id is None:
            self.trail.output(_final_output(outputs))
