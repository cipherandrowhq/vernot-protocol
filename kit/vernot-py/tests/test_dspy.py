# SPDX-License-Identifier: Apache-2.0
"""vernot.dspy through a real dspy.ReAct loop with DSPy's own DummyLM."""
import asyncio

import pytest

dspy = pytest.importorskip("dspy")
from dspy.utils import DummyLM

from vernot import Trail, Vernot
from vernot.dspy import vernot_tools

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v, required_once


def lm(*calls):
    turns = [{"next_thought": "go", "tool_calls": {"tool_calls": [{"name": n, "args": a}]}} for n, a in calls]
    return DummyLM([*turns, {"next_thought": "done", "tool_calls": {"tool_calls": [{"name": "submit", "args": {"answer": "done"}}]}}])


def react(ran, trail, *calls, run=lambda r: r(question="quote")):
    def quote(lane: str) -> str:
        """Quotes a lane."""
        ran.append(lane)
        return f"{lane}: $900"

    async def slow(lane: str) -> str:
        ran.append(lane)
        raise ValueError("no such lane")

    with dspy.context(lm=lm(*calls)):
        return run(dspy.ReAct("question -> answer", tools=vernot_tools([quote, dspy.Tool(slow)], trail)))


def test_react_run_is_signed():
    ran, trail = [], Trail(json_v())
    out = react(ran, trail, ("quote", {"lane": "CHI-DAL"}), ("quote", {"lane": "NYC-BOS"}))
    trail.output(out.answer)
    assert out.answer == "done" and ran == ["CHI-DAL", "NYC-BOS"]
    assert_ok(trail.records)
    k = by_kind(trail.records)
    assert k["tool_call"] == [{"name": "quote", "arguments": {"lane": x}} for x in ran]
    assert k["tool_result"][0]["output"] == "CHI-DAL: $900"


def test_async_tool_error_is_signed():
    ran, trail = [], Trail(json_v())
    react(ran, trail, ("slow", {"lane": "X"}), run=lambda r: asyncio.run(r.acall(question="quote")))
    assert ran == ["X"]
    assert_ok(trail.records)
    assert by_kind(trail.records)["tool_result"] == [{"output": "ValueError: no such lane", "isError": True}]


def test_required_stamping_blocks_the_tool():
    ran = []
    out = react(ran, Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"), ("quote", {"lane": "X"}))
    assert ran == [] and "stamp_failed" in str(out.toDict())


def test_name_description_and_schema_are_kept():
    def quote(lane: str) -> str:
        """Quotes a lane."""
        return lane
    a, b = dspy.Tool(quote), vernot_tools([quote], Trail(json_v()))[0]
    assert (a.name, a.desc, a.args) == (b.name, b.desc, b.args)


def test_an_async_callable_object_is_awaited_before_its_result_is_signed():
    trail = Trail(json_v())

    class Api:
        async def __call__(self, lane: str) -> str:
            raise ConnectionError("API down")

    def lazy(lane: str):  # a plain function that hands back a coroutine
        return Api()(lane)
    for f in (Api(), lazy):
        tool = vernot_tools([dspy.Tool(f, name="api", desc="d")], trail)[0]
        with pytest.raises(ConnectionError):
            asyncio.run(tool.acall(lane="X"))
    assert_ok(trail.records)
    assert [r["isError"] for r in by_kind(trail.records)["tool_result"]] == [True, True]


def test_a_result_that_cannot_be_stamped_still_returns_the_output():
    ran = []

    def quote(lane: str) -> str:
        ran.append(lane)
        return "$1200"
    [t] = vernot_tools([quote], required_once())
    assert t(lane="X") == "$1200" and ran == ["X"]
