# SPDX-License-Identifier: Apache-2.0
"""VernotClaudeHooks driven the way the Claude Agent SDK drives hooks: input dicts per event, tool_use_id pairing.
The SDK needs the Claude Code CLI to run a real query, so the callbacks are called directly with SDK-shaped input."""
import pytest

pytest.importorskip("claude_agent_sdk")
from claude_agent_sdk import HookMatcher

from vernot import Trail, Vernot
from vernot.claude_agent_sdk import VernotClaudeHooks

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v


def pre(name, args, uid):
    return {"hook_event_name": "PreToolUse", "tool_name": name, "tool_input": args, "tool_use_id": uid}


def post(name, args, resp, uid):
    return {"hook_event_name": "PostToolUse", "tool_name": name, "tool_input": args, "tool_response": resp, "tool_use_id": uid}


async def test_calls_and_results_paired_by_tool_use_id():
    h = VernotClaudeHooks(json_v())
    assert await h.pre_tool_use(pre("Read", {"file_path": "/a"}, "t1"), "t1", None) == {}
    assert await h.pre_tool_use(pre("Bash", {"command": "ls"}, "t2"), "t2", None) == {}
    await h.post_tool_use(post("Bash", {"command": "ls"}, "x.txt", "t2"), "t2", None)
    await h.post_tool_use_failure({"hook_event_name": "PostToolUseFailure", "tool_name": "Read", "tool_input": {}, "tool_use_id": "t1", "error": "ENOENT"}, "t1", None)
    h.output("done")
    assert_ok(h.trail.records)
    k = by_kind(h.trail.records)
    assert [c["name"] if "name" in c else c for c in k["tool_call"]]
    assert [r["output"] for r in k["tool_result"]] == ["x.txt", "ENOENT"]
    assert k["agent_output"][0]["output"] == "done"


async def test_before_call_hook_point_output_goes_back_to_the_sdk_after_signing():
    out = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "gateway"}}
    seen = []
    h = VernotClaudeHooks(json_v(), before_call=lambda name, args: (seen.append(name), out)[1])
    assert await h.pre_tool_use(pre("Bash", {"command": "ls"}, "t1"), "t1", None) == out
    assert seen == ["Bash"] and [r["kind"] for r in h.trail.records] == ["tool_call"]


async def test_required_stamping_denies():
    h = VernotClaudeHooks(trail=Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))
    out = await h.pre_tool_use(pre("Bash", {}, "t1"), "t1", None)
    assert out["hookSpecificOutput"]["permissionDecision"] == "deny"
    assert h.blocked
    await h.post_tool_use(post("Bash", {}, "x", "t1"), "t1", None)  # never opened: not recorded
    assert not [r for r in h.trail.records if r["kind"] == "tool_result"]


async def test_other_events_ignored_and_hooks_dict_shape():
    h = VernotClaudeHooks(json_v())
    assert await h.pre_tool_use({"hook_event_name": "PostToolUse"}, None, None) == {}
    d = h.hooks()
    assert set(d) == {"PreToolUse", "PostToolUse", "PostToolUseFailure"}
    assert all(isinstance(m[0], HookMatcher) for m in d.values())
