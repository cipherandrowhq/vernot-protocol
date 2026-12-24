# SPDX-License-Identifier: Apache-2.0
"""vernot.haystack through a real Haystack Agent and its own tool runner, with a scripted chat generator."""
import asyncio

import pytest

pytest.importorskip("haystack")
from haystack.components.agents import Agent
from haystack.components.generators.chat import MockChatGenerator
from haystack.dataclasses import ChatMessage, ToolCall
from haystack.tools import ComponentTool, SearchableToolset, Tool, Toolset
from haystack import component

from vernot import Trail, Vernot
from vernot.haystack import vernot_tools

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v, required_once

PARAMS = {"type": "object", "properties": {"lane": {"type": "string"}}, "required": ["lane"]}


def make(ran, **kw):
    def quote(lane):
        ran.append(lane)
        if lane == "nowhere":
            raise ValueError("no such lane")
        return f"{lane}: $900"
    return Tool(name="quote", description="Quotes a lane.", parameters=PARAMS, function=quote, **kw)


def agent(tools, *lanes, **kw):
    turns = [ChatMessage.from_assistant(tool_calls=[ToolCall(tool_name=tools[0].name, arguments={"lane": x}, id=f"c{i}")])
             for i, x in enumerate(lanes)]
    return Agent(chat_generator=MockChatGenerator(responses=[*turns, "Done"]), tools=tools, **kw)


ASK = [ChatMessage.from_user("Quote it")]


def test_agent_run_is_signed_and_the_tool_is_left_alone():
    ran, trail = [], Trail(json_v())
    plain = make(ran)
    out = agent(vernot_tools([plain], trail), "CHI-DAL", "NYC-BOS").run(messages=ASK)
    assert out["last_message"].text == "Done" and ran == ["CHI-DAL", "NYC-BOS"]
    trail.output(out["last_message"].text)
    assert_ok(trail.records)
    k = by_kind(trail.records)
    assert k["tool_call"][0] == {"name": "quote", "arguments": {"lane": "CHI-DAL"}}
    assert [r["output"] for r in k["tool_result"]] == ["CHI-DAL: $900", "NYC-BOS: $900"]
    n = len(trail.records)
    plain.invoke(lane="x")
    assert len(trail.records) == n


def test_async_run_and_tool_error():
    ran, trail = [], Trail(json_v())
    asyncio.run(agent(vernot_tools([make(ran)], trail), "nowhere").run_async(messages=ASK))
    assert_ok(trail.records)
    r = by_kind(trail.records)["tool_result"]
    assert r == [{"output": "ValueError: no such lane", "isError": True}]


def test_required_stamping_blocks_the_tool():
    ran = []
    t = vernot_tools([make(ran)], Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))
    with pytest.raises(Exception, match="stamp_failed"):
        agent(t, "CHI-DAL", raise_on_tool_invocation_failure=True).run(messages=ASK)
    out = agent(t, "CHI-DAL").run(messages=ASK)
    assert "stamp_failed" in str([m.tool_call_results for m in out["messages"]])
    assert ran == []


def test_component_tool_and_toolset():
    @component
    class Pricer:
        @component.output_types(price=int)
        def run(self, lane: str):
            return {"price": len(lane)}

    trail = Trail(json_v())
    tools = vernot_tools(Toolset([ComponentTool(component=Pricer(), name="pricer", description="Prices a lane.")]), trail)
    agent(tools, "CHI").run(messages=ASK)
    assert_ok(trail.records)
    assert by_kind(trail.records)["tool_result"][0]["output"] == {"price": 3}


def test_a_signed_tool_cannot_be_saved_unsigned():
    trail = Trail(json_v())
    with pytest.raises(ValueError, match="cannot be saved"):
        vernot_tools([make([])], trail)[0].to_dict()
    with pytest.raises(TypeError, match="SearchableToolset"):
        vernot_tools(SearchableToolset(catalog=[make([])]), trail)
    with pytest.raises(TypeError, match="SearchableToolset"):
        vernot_tools([SearchableToolset(catalog=[make([])])], trail)


def test_a_result_that_cannot_be_stamped_still_returns_the_output():
    ran = []
    [t] = vernot_tools([make(ran)], required_once())
    assert t.invoke(lane="X") and len(ran) == 1
