# SPDX-License-Identifier: Apache-2.0
"""vernot.upsonic through a real Upsonic Agent and Task, against a local scripted endpoint."""
import asyncio
import os

os.environ.setdefault("UPSONIC_TELEMETRY", "False")

import pytest

pytest.importorskip("upsonic")
from upsonic import Agent, Task
from upsonic.models.openai import OpenAIChatModel
from upsonic.providers.openai import OpenAIProvider
from upsonic.tools import ToolKit, tool

from vernot import Trail, Vernot
from vernot.stamp import StampOutcome
from vernot.upsonic import vernot_tools

from _fake_openai import fake_openai
from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v


def run(tools, *turns):
    with fake_openai(*turns, "Done") as (url, seen):
        agent = Agent(OpenAIChatModel("scripted", provider=OpenAIProvider(base_url=url, api_key="k")), tools=tools)
        return agent.do(Task("Quote it")), seen


class Kit(ToolKit):
    @tool(max_retries=0)
    def price(self, lane: str) -> str:
        """Prices a lane."""
        return f"{lane}: $1"


def test_functions_and_toolkits_are_signed():
    ran, trail = [], Trail(json_v())

    @tool(max_retries=0)
    def quote(lane: str) -> str:
        """Quotes a lane."""
        ran.append(lane)
        return f"{lane}: $900"

    async def slow(lane: str) -> str:
        """Looks a lane up."""
        ran.append(lane)
        return "ok"

    out, seen = run(vernot_tools([quote, slow, Kit()], trail), ("quote", {"lane": "CHI-DAL"}), ("slow", {"lane": "B"}), ("price", {"lane": "C"}))
    trail.output(out)
    assert out == "Done" and ran == ["CHI-DAL", "B"]
    assert {t["function"]["name"] for t in seen[0]["tools"]} >= {"quote", "slow", "price"}
    assert_ok(trail.records)
    k = by_kind(trail.records)
    assert k["tool_call"] == [{"name": n, "arguments": {"lane": x}} for n, x in [("quote", "CHI-DAL"), ("slow", "B"), ("price", "C")]]
    assert [r["output"] for r in k["tool_result"]] == ["CHI-DAL: $900", "ok", "C: $1"]


def test_required_stamping_blocks_the_tool():
    ran = []

    @tool(max_retries=0)
    def quote(lane: str) -> str:
        """Quotes a lane."""
        ran.append(lane)
        return lane

    tools = vernot_tools([quote], Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))
    try:
        said = str(run(tools, ("quote", {"lane": "X"}))[1])  # what the model was sent back
    except Exception as e:
        said = str(e)
    assert ran == [] and "stamp_failed" in said


def test_other_tool_kinds_are_refused():
    with pytest.raises(TypeError, match="cannot sign"):
        vernot_tools([object()], Trail(json_v()))


def test_a_confirmed_tool_is_signed_once():
    ran, trail = [], Trail(json_v())

    class Risky(ToolKit):
        @tool(requires_confirmation=True)
        def refund(self, cents: int) -> str:
            """Pays back."""
            ran.append(cents)
            return "paid"

    async def confirmed():  # what Upsonic runs once the person has said yes
        agent = Agent(OpenAIChatModel("scripted", provider=OpenAIProvider(base_url="http://x.test", api_key="k")), tools=vernot_tools([Risky()], trail))
        return await agent._execute_hitl_tool_directly("refund", {"cents": 5})
    assert asyncio.run(confirmed()) == "paid" and ran == [5]
    assert_ok(trail.records)
    assert [r["kind"] for r in trail.records] == ["tool_call", "tool_result"]


def test_a_result_that_cannot_be_stamped_does_not_make_upsonic_run_the_tool_again():
    ran, left = [], [1]

    class OneStamp:
        def stamp(self, *a, **kw):
            return StampOutcome("stamped", receipt={"id": "r"}) if left and left.pop() else StampOutcome("rejected", reason="no")

    def refund(cents: int) -> str:
        """Pays back."""
        ran.append(cents)
        return "paid"
    out, seen = run(vernot_tools([refund], Trail(Vernot(ME, PEERS), stamper=OneStamp(), stamp="required")), ("refund", {"cents": 5}))
    assert ran == [5] and "paid" in str(seen[1])
