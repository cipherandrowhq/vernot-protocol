# SPDX-License-Identifier: Apache-2.0
"""vernot_tools on a real LlamaIndex FunctionAgent (mock function-calling model, real tool calls)."""
import pytest

pytest.importorskip("llama_index.core")
from llama_index.core.agent.workflow import FunctionAgent
from llama_index.core.base.llms.types import ChatMessage, ToolCallBlock
from llama_index.core.llms.mock import MockFunctionCallingLLM

from vernot import Trail, Vernot
from vernot.llamaindex import vernot_tools

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v


def quote_fn(calls):
    def quote(lane: str, miles: float) -> str:
        """Price a freight lane."""
        calls.append(lane)
        return f"{lane}: ${2.15 * miles:.2f}"
    return quote


def llm():
    state = {"n": 0}

    def gen(messages, **kwargs):
        state["n"] += 1
        if state["n"] == 1:
            return ChatMessage(role="assistant", blocks=[
                ToolCallBlock(tool_call_id="c1", tool_name="quote", tool_kwargs={"lane": "CHI-DAL", "miles": 100})])
        return ChatMessage(role="assistant", content="CHI-DAL is $215.00")
    return MockFunctionCallingLLM(response_generator=gen)


async def test_tool_calls_from_a_real_agent():
    calls = []
    trail = Trail(json_v())
    tools = vernot_tools([quote_fn(calls)], trail)
    assert tools[0].metadata.name == "quote" and "lane" in tools[0].metadata.fn_schema_str
    out = await FunctionAgent(tools=tools, llm=llm()).run("quote CHI-DAL")
    trail.output(str(out))
    assert calls == ["CHI-DAL"]
    assert_ok(trail.records)
    k = by_kind(trail.records)
    assert k["tool_call"] == [{"name": "quote", "arguments": {"lane": "CHI-DAL", "miles": 100}}]
    assert k["tool_result"] == [{"output": "CHI-DAL: $215.00", "isError": False}]
    assert "215" in k["agent_output"][0]["output"]


async def test_required_stamping_stops_the_tool():
    calls = []
    trail = Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required")
    tool = vernot_tools([quote_fn(calls)], trail)[0]
    with pytest.raises(Exception, match="stamp_failed"):
        await tool.acall(lane="CHI-DAL", miles=1)
    assert calls == []
