# SPDX-License-Identifier: Apache-2.0
"""vernot.langflow in a real Langflow (lfx) graph: a tool component, VERNOT Signed Tools, and the Agent component
over a scripted model on a local server."""
import asyncio

import pytest

pytest.importorskip("lfx")
pytest.importorskip("langchain_openai")
from langchain_core.tools import BaseTool, StructuredTool
from langchain_openai import ChatOpenAI
from lfx.base.langchain_utilities.model import LCToolComponent
from lfx.base.models.model import LCModelComponent
from lfx.components.models_and_agents.agent import AgentComponent
from lfx.field_typing import LanguageModel, Tool
from lfx.graph import Graph

from vernot import Trail, Vernot, load_or_create_identity, load_trail, public_record, verify_trail
from vernot.langflow import VernotSignedTools, sign_langflow_tools

from _fake_openai import fake_openai
from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v, required_once


class AgentWithModelHandle(AgentComponent):
    """The Agent with its model input connected to a component, as "Connect other models" does in the editor."""
    inputs = [i.model_copy(update={"input_types": ["LanguageModel"]}) if i.name == "model" else i for i in AgentComponent.inputs]


def quote_tool(ran):
    def quote(lane: str) -> str:
        """Quotes a lane."""
        ran.append(lane)
        return f"{lane}: $900"
    return StructuredTool.from_function(quote)


def test_signs_tools_inside_a_langflow_graph(tmp_path):
    ran = []

    class QuoteComponent(LCToolComponent):
        display_name, name, inputs = "Quote", "Quote", []

        def run_model(self):
            return []

        def build_tool(self) -> Tool:
            return quote_tool(ran)

    class ScriptedModel(LCModelComponent):
        display_name, name, inputs = "Scripted", "Scripted", []

        def build_model(self) -> LanguageModel:
            return ChatOpenAI(model="scripted", api_key="test", base_url=url, max_retries=0)

    source = QuoteComponent(_id="quote")
    signed = VernotSignedTools(_id="signed").set(
        tools=source.build_tool, trail_path=str(tmp_path / "trails" / "run.jsonl"), identity_path=str(tmp_path / "key.json"))
    with fake_openai(("quote", {"lane": "LAX-DFW"}), "It is $900.") as (url, seen):
        agent = AgentWithModelHandle(_id="agent").set(
            model=ScriptedModel(_id="model").build_model, tools=signed.build_signed_tools, input_value="Quote LAX to DFW", system_prompt="You quote lanes.",
            add_current_date_tool=False, add_calculator_tool=False)
        graph = Graph(source, agent)

        async def go():
            return [r async for r in graph.async_start()]
        asyncio.run(go())
    assert ran == ["LAX-DFW"]
    assert "LAX-DFW: $900" in str(seen[1]["messages"])
    [path] = (tmp_path / "trails").iterdir()
    records = load_trail(str(path))
    rep = verify_trail(records, [public_record(load_or_create_identity(tmp_path / "key.json"))])
    assert rep.ok, rep.problems
    assert [r["kind"] for r in records] == ["tool_call", "tool_result"]


def test_each_run_is_signed_once_sync_or_async():
    class Echo(BaseTool):
        name: str = "echo"
        description: str = "Echoes."

        def _run(self, text: str) -> str:
            if text == "bad":
                raise ValueError("no")
            return text

    trail, ran = Trail(json_v()), []
    plain = [quote_tool(ran), Echo()]
    quote, echo = sign_langflow_tools(plain, trail)
    assert quote.invoke({"lane": "a"}) == "a: $900"
    assert asyncio.run(quote.ainvoke({"lane": "b"})) == "b: $900"
    assert asyncio.run(echo.ainvoke({"text": "hi"})) == "hi"
    with pytest.raises(ValueError):
        echo.invoke({"text": "bad"})
    plain[0].invoke({"lane": "unsigned"})
    assert_ok(trail.records)
    kinds = by_kind(trail.records)
    assert [c["arguments"] for c in kinds["tool_call"]] == [{"lane": "a"}, {"lane": "b"}, {"text": "hi"}, {"text": "bad"}]
    assert [r["isError"] for r in kinds["tool_result"]] == [False, False, False, True]


def test_required_stamp_refused_stops_the_tool():
    ran = []
    [quote] = sign_langflow_tools([quote_tool(ran)], Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))
    with pytest.raises(Exception, match="stamp_failed"):
        asyncio.run(quote.ainvoke({"lane": "a"}))
    assert ran == []


def test_refuses_what_it_cannot_sign():
    with pytest.raises(TypeError):
        sign_langflow_tools([lambda: 1], Trail(json_v()))
    c = VernotSignedTools().set(tools=[], require_stamp=True)
    with pytest.raises(ValueError, match="needs a VERNOT Cloud API key"):
        c.build_signed_tools()


def test_a_signed_tool_inside_another_is_signed_too():
    ran, outer, inner = [], Trail(json_v()), Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required")
    quote = sign_langflow_tools([quote_tool(ran)], inner)[0]

    async def desk(lane: str) -> str:
        """Asks another agent."""
        return await quote.ainvoke({"lane": lane})
    tool = sign_langflow_tools([StructuredTool.from_function(coroutine=desk, name="desk")], outer)[0]
    with pytest.raises(Exception, match="stamp_failed"):
        asyncio.run(tool.ainvoke({"lane": "X"}))
    assert ran == [] and len(outer.records) == 2


def test_a_tool_does_not_run_while_its_trail_cannot_be_saved(tmp_path):
    ran, trail = [], Trail(Vernot(ME, PEERS), path=str(tmp_path / "gone" / "t.jsonl"), stamper=failing_stamper())
    tool = sign_langflow_tools([quote_tool(ran)], trail)[0]
    with pytest.raises(OSError):
        tool.invoke({"lane": "X"})
    with pytest.raises(OSError):
        asyncio.run(tool.ainvoke({"lane": "X"}))
    assert ran == []


def test_a_stamping_service_that_is_down_only_stops_a_required_stamp(tmp_path):
    opts = dict(tools=[quote_tool([])], identity_path=str(tmp_path / "k.json"), trail_path=str(tmp_path / "t.jsonl"),
                vernot_api_key="k", api_url="http://127.0.0.1:9")
    assert len(VernotSignedTools().set(**opts, require_stamp=False).build_signed_tools()) == 1
    with pytest.raises(ValueError, match="Could not register the agent key"):
        VernotSignedTools().set(**opts, require_stamp=True).build_signed_tools()
    opts["vernot_api_key"] = "vn_live_SECRET\nX"  # a key that cannot work is the same
    with pytest.warns(RuntimeWarning, match="without stamping") as w:
        assert len(VernotSignedTools().set(**opts, require_stamp=False).build_signed_tools()) == 1
    assert "SECRET" not in str(w[0].message)
    with pytest.raises(ValueError, match="API key"):
        VernotSignedTools().set(**opts, require_stamp=True).build_signed_tools()


def test_a_result_that_cannot_be_stamped_still_returns_the_output():
    ran = []
    [t] = sign_langflow_tools([quote_tool(ran)], required_once())
    assert t.invoke({"lane": "X"}) and len(ran) == 1
