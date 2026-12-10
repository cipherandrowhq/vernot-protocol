# SPDX-License-Identifier: Apache-2.0
"""VernotCrewHooks through CrewAI's own hook dispatch (the functions its tool executor calls)."""
import pytest

pytest.importorskip("crewai")
from crewai.hooks import ToolCallHookContext
from crewai.hooks.tool_hooks import run_after_tool_call_hooks, run_before_tool_call_hooks

from vernot import Trail, Vernot
from vernot.crewai import VernotCrewHooks

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v

BLOCKED = "Tool execution blocked by hook. Tool: quote"


def execute(name, tool_input, tool_fn):
    """What crewai.utilities.tool_utils does around a tool: before hooks, the tool, after hooks."""
    ctx = ToolCallHookContext(tool_name=name, tool_input=tool_input, tool=None)
    if run_before_tool_call_hooks(ctx):
        after = ToolCallHookContext(tool_name=name, tool_input=tool_input, tool=None, tool_result=BLOCKED, raw_tool_result=BLOCKED)
        return run_after_tool_call_hooks(after) or BLOCKED
    out = tool_fn(**tool_input)
    after = ToolCallHookContext(tool_name=name, tool_input=tool_input, tool=None, tool_result=out, raw_tool_result=out)
    return run_after_tool_call_hooks(after)


def test_calls_and_results_are_signed_and_paired():
    calls = []

    def quote(lane, miles):
        calls.append(lane)
        return f"{lane}: ${2.15 * miles:.2f}"

    with VernotCrewHooks(json_v()) as hooks:
        assert execute("quote", {"lane": "CHI-DAL", "miles": 100}, quote) == "CHI-DAL: $215.00"
        assert execute("quote", {"lane": "NYC-BOS", "miles": 10}, quote) == "NYC-BOS: $21.50"
        hooks.output("Two quotes sent", agent="Pricing analyst")
    execute("quote", {"lane": "after", "miles": 1}, quote)  # uninstalled: not recorded
    assert calls == ["CHI-DAL", "NYC-BOS", "after"]
    assert_ok(hooks.trail.records)
    k = by_kind(hooks.trail.records)
    assert [c["arguments"]["lane"] for c in k["tool_call"]] == ["CHI-DAL", "NYC-BOS"]
    assert [r["output"] for r in k["tool_result"]] == ["CHI-DAL: $215.00", "NYC-BOS: $21.50"]
    assert k["agent_output"] == [{"output": "Two quotes sent", "agent": "Pricing analyst"}]


def test_required_stamping_blocks_the_tool():
    calls = []
    hooks = VernotCrewHooks(trail=Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))
    with hooks:
        out = execute("quote", {"lane": "CHI-DAL", "miles": 1}, lambda **kw: calls.append(kw))
    assert out == BLOCKED and calls == []
    assert hooks.blocked and "stamp_failed" in hooks.blocked[0]
