# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for DSPy: every tool call and tool result is signed by the agent's key,
chained, and optionally stamped.

    from vernot.dspy import vernot_tools
    react = dspy.ReAct("question -> answer", tools=vernot_tools([quote, search], trail))
    out = react(question="Quote Chicago to Dallas")
    trail.output(out.toDict())                  # the final answer, signed

Takes plain functions and dspy.Tool, sync or async. The call is recorded before the tool runs. With
stamp="required" a call that could not be stamped raises first, so the tool never runs; ReAct shows the model
that error. This wraps the tools and does not use a DSPy callback, because DSPy logs a callback's error and carries on.
"""
from __future__ import annotations

from typing import Any, Callable, Iterable, Union

import dspy

from .tools import signed_tool
from .trail import Trail

__all__ = ["vernot_tools"]


def vernot_tools(tools: Iterable[Union[dspy.Tool, Callable[..., Any]]], trail: Trail) -> list[dspy.Tool]:
    """Tools with the same name, description and arguments that record every call and result in `trail`."""
    out = []
    for t in tools:
        t = t if isinstance(t, dspy.Tool) else dspy.Tool(t)
        out.append(t.model_copy(update={"func": signed_tool(t.func, trail=trail, name=t.name, keep_output=True)}))
    return out
