# SPDX-License-Identifier: Apache-2.0
"""vernot_stream on a real AutoGen AssistantAgent run (replayed model, real tool execution)."""
import pytest

pytest.importorskip("autogen_agentchat")
pytest.importorskip("autogen_ext")
from autogen_agentchat.agents import AssistantAgent
from autogen_agentchat.base import TaskResult
from autogen_core import FunctionCall
from autogen_core.models import CreateResult, RequestUsage
from autogen_ext.models.replay import ReplayChatCompletionClient

from vernot import Trail, Vernot
from vernot.autogen import vernot_stream
from vernot.tools import signed_tool

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v

U = RequestUsage(prompt_tokens=0, completion_tokens=0)


def client():
    return ReplayChatCompletionClient([
        CreateResult(finish_reason="function_calls", usage=U, cached=False,
                     content=[FunctionCall(id="c1", name="quote", arguments='{"lane": "CHI-DAL", "miles": 100}')]),
        CreateResult(finish_reason="stop", usage=U, cached=False, content="CHI-DAL is $215.00"),
    ], model_info={"function_calling": True, "vision": False, "json_output": False, "family": "unknown", "structured_output": False})


async def test_trail_from_a_real_run():
    calls = []

    async def quote(lane: str, miles: float) -> str:
        """Price a freight lane."""
        calls.append(lane)
        return f"{lane}: ${2.15 * miles:.2f}"

    agent = AssistantAgent("rates", model_client=client(), tools=[quote], reflect_on_tool_use=True)
    trail = Trail(json_v())
    items = [m async for m in vernot_stream(agent.run_stream(task="quote CHI-DAL"), trail)]
    assert isinstance(items[-1], TaskResult)  # the stream passes through unchanged
    assert calls == ["CHI-DAL"]
    assert_ok(trail.records)
    k = by_kind(trail.records)
    assert k["tool_call"] == [{"name": "quote", "arguments": {"lane": "CHI-DAL", "miles": 100}}]
    assert k["tool_result"] == [{"output": "CHI-DAL: $215.00", "isError": False}]
    assert k["agent_output"] == [{"output": "CHI-DAL is $215.00", "agent": "rates"}]


async def test_required_stamping_with_signed_tool():
    calls = []
    trail = Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required")

    @signed_tool(trail=trail)
    async def quote(lane: str, miles: float) -> str:
        """Price a freight lane."""
        calls.append(lane)
        return "x"

    agent = AssistantAgent("rates", model_client=client(), tools=[quote])
    result = await agent.run(task="quote CHI-DAL")
    assert calls == []  # AutoGen reports the tool error to the model; the tool never ran
    assert any("stamp_failed" in str(m.content) for m in result.messages if type(m).__name__ == "ToolCallExecutionEvent")
