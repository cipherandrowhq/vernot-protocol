# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for Hugging Face smolagents: every tool call and tool result is signed by the
agent's key, chained, and optionally stamped. CodeAgent and ToolCallingAgent.

    from vernot.smolagents import vernot_agent
    agent = vernot_agent(CodeAgent(tools=[quote], model=model), trail)
    trail.output(agent.run("Quote Chicago to Dallas"))      # the final answer, signed

The agent's tools, and those of its managed agents, are swapped for signed copies. The call is recorded before
the tool runs. With stamp="required" a call that could not be stamped raises first, so the tool never runs and
the agent sees the error. The built-in final_answer tool is not recorded: sign the run's result as above.

A CodeAgent's own Python is not a tool call, so it is not recorded. Remote executors (e2b, docker, modal, blaxel)
rebuild each tool from its source and would drop the signature, so they are refused.
"""
from __future__ import annotations

import copy
import functools
import inspect
from typing import Any, Iterable

from smolagents import LocalPythonExecutor, Tool

from .tools import signed_tool
from .trail import Trail

__all__ = ["vernot_agent", "vernot_tools"]


def _sign(tool: Tool, trail: Trail) -> Tool:
    if tool.__dict__.get("_vernot_trail") is trail:
        return tool
    tool = tool.__dict__.get("_vernot_plain", tool)  # the same agent run again with a new trail
    out = copy.copy(tool)
    # `out.forward` is bound to the copy, so state that setup() puts on the copy is there when it runs.
    run = out.forward
    sig = inspect.signature(run)
    names = [p for n, p in sig.parameters.items() if n != "self"]  # an @tool function's forward still lists self

    @functools.wraps(run)
    def forward(*args: Any, **kwargs: Any) -> Any:
        return run(*args, **kwargs)
    forward.__signature__ = sig.replace(parameters=names)  # type: ignore[attr-defined]
    out.forward = signed_tool(forward, trail=trail, name=tool.name, keep_output=True)  # type: ignore[method-assign]
    out._vernot_trail, out._vernot_plain = trail, tool  # type: ignore[attr-defined]
    return out


def vernot_tools(tools: Iterable[Tool], trail: Trail) -> list[Tool]:
    """Signed copies of the tools. For a CodeAgent use vernot_agent, which also refuses remote executors."""
    return [_sign(t, trail) for t in tools]


def vernot_agent(agent: Any, trail: Trail) -> Any:
    """Signs every tool the agent and its managed agents can call. Returns the same agent."""
    executor = getattr(agent, "python_executor", None)
    if executor is not None and not isinstance(executor, LocalPythonExecutor):
        raise ValueError(f"{type(executor).__name__} rebuilds tools from their source, which would drop the signature: use executor_type='local'")
    for sub in (getattr(agent, "managed_agents", None) or {}).values():
        vernot_agent(sub, trail)
    for name, t in list(agent.tools.items()):
        if name != "final_answer":
            agent.tools[name] = _sign(t, trail)
    return agent
