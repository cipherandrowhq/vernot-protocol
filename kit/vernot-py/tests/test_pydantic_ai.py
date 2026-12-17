# SPDX-License-Identifier: Apache-2.0
"""VernotCapability on a real PydanticAI agent (TestModel, real tools and capability hooks)."""
import pytest

pytest.importorskip("pydantic_ai")
from pydantic_ai import Agent
from pydantic_ai.models.test import TestModel

from vernot import Trail, Vernot
from vernot.pydantic_ai import VernotCapability

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v


def agent(cap, calls):
    a = Agent(TestModel(call_tools=["quote", "fails"]), capabilities=[cap], retries=0)

    @a.tool_plain
    def quote(lane: str) -> str:
        calls.append(lane)
        return f"{lane}: $215"

    @a.tool_plain
    def fails(x: int) -> str:
        raise ValueError("no rate")

    return a


async def test_calls_results_and_errors_are_signed():
    calls: list = []
    cap = VernotCapability(json_v())
    with pytest.raises(ValueError):
        await agent(cap, calls).run("go")
    assert len(calls) == 1
    assert_ok(cap.trail.records)
    k = by_kind(cap.trail.records)
    assert len(k["tool_call"]) == 2 and len(k["tool_result"]) == 2
    assert any("ValueError" in str(r["output"]) for r in k["tool_result"])


async def test_required_stamping_stops_the_tool():
    calls: list = []
    cap = VernotCapability(trail=Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))
    a = Agent(TestModel(call_tools=["quote"]), capabilities=[cap], retries=0)

    @a.tool_plain
    def quote(lane: str) -> str:
        calls.append(lane)
        return "x"

    with pytest.raises(Exception):
        await a.run("go")
    assert calls == []


async def test_before_call_hook_point_can_stop_a_tool_and_the_error_is_signed():
    calls: list = []
    seen: list = []

    def stop(name, args):
        seen.append(name)
        raise ValueError("gateway says no")

    cap = VernotCapability(json_v(), before_call=stop)
    a = Agent(TestModel(call_tools=["quote"]), capabilities=[cap], retries=0)

    @a.tool_plain
    def quote(lane: str) -> str:
        calls.append(lane)
        return "x"

    with pytest.raises(ValueError):
        await a.run("go")
    assert calls == [] and seen == ["quote"]
    assert [x["kind"] for x in cap.trail.records] == ["tool_call", "tool_result"]
