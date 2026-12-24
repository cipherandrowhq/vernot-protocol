# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for Haystack agents: every tool call and tool result is signed by the agent's
key, chained, and optionally stamped.

    from vernot.haystack import vernot_tools
    agent = Agent(chat_generator=llm, tools=vernot_tools([quote, search], trail))
    out = agent.run(messages=[...])
    trail.output(out["last_message"].text)      # the final answer, signed

Works for Tool, ComponentTool, PipelineTool, AgentTool and a Toolset (which becomes a list of tools). Each tool
is copied, not changed, and the call is recorded before it runs. With stamp="required" a call that could not be
stamped raises first, so the tool never runs; Haystack gives the model that error, or stops the run if the
agent has raise_on_tool_invocation_failure=True.

A signed tool refuses to_dict: a saved pipeline would come back with the unsigned function. Save the
pipeline with the plain tools and sign them after loading.
"""
from __future__ import annotations

import copy
from typing import Any, Iterable, Union

from haystack.tools import SearchableToolset, Tool, Toolset

from .tools import signed_tool
from .trail import Trail

__all__ = ["vernot_tools"]


def _refuse_to_dict() -> dict[str, Any]:
    raise ValueError("a VERNOT signed tool cannot be saved: save the pipeline with the plain tool and sign it after loading")


def _sign(tool: Tool, trail: Trail) -> Tool:
    out = copy.copy(tool)  # keeps the subclass (ComponentTool...) and its state mappings
    if tool.function is not None:
        out.function = signed_tool(tool.function, trail=trail, name=tool.name, keep_output=True)
    if tool.async_function is not None:
        out.async_function = signed_tool(tool.async_function, trail=trail, name=tool.name, keep_output=True)
    out.to_dict = _refuse_to_dict  # type: ignore[method-assign]
    return out


def vernot_tools(tools: Union[Toolset, Iterable[Union[Tool, Toolset]]], trail: Trail) -> list[Tool]:
    """Copies of the tools that record every call and result in `trail`."""
    if isinstance(tools, SearchableToolset):
        raise TypeError("SearchableToolset picks tools while the agent runs: sign its catalog first, SearchableToolset(catalog=vernot_tools(...))")
    if isinstance(tools, Toolset):
        getattr(tools, "warm_up", lambda: None)()  # a toolset that loads its tools from a server has none before this
    out: list[Tool] = []
    for t in tools:
        out.extend(vernot_tools(t, trail) if isinstance(t, Toolset) else [_sign(t, trail)])
    return out
