# SPDX-License-Identifier: Apache-2.0
"""VernotAdkPlugin on a real ADK Runner (scripted model, real tools, real plugin callbacks)."""
from typing import AsyncGenerator

import pytest

pytest.importorskip("google.adk")
from google.adk.agents import LlmAgent
from google.adk.models.base_llm import BaseLlm
from google.adk.models.llm_response import LlmResponse
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types

from vernot import Trail, Vernot
from vernot.adk import VernotAdkPlugin

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v


class ScriptedLlm(BaseLlm):
    """Asks for the quote tool once, then answers. No network."""
    model: str = "scripted"

    async def generate_content_async(self, llm_request, stream: bool = False) -> AsyncGenerator[LlmResponse, None]:
        answered = any(p.function_response for c in llm_request.contents for p in (c.parts or []))
        if answered:
            part = types.Part(text="CHI-DAL is $215.00")
        else:
            part = types.Part(function_call=types.FunctionCall(id="call-1", name="quote", args={"lane": "CHI-DAL", "miles": 100}))
        yield LlmResponse(content=types.Content(role="model", parts=[part]))


async def run(plugin, calls):
    def quote(lane: str, miles: float) -> dict:
        """Price a freight lane."""
        calls.append((lane, miles))
        return {"price": f"${2.15 * miles:.2f}"}

    agent = LlmAgent(name="rates", model=ScriptedLlm(), tools=[quote], instruction="Quote lanes.")
    sessions = InMemorySessionService()
    runner = Runner(agent=agent, app_name="rates", session_service=sessions, plugins=[plugin])
    s = await sessions.create_session(app_name="rates", user_id="u1")
    msg = types.Content(role="user", parts=[types.Part(text="quote CHI-DAL")])
    return [e async for e in runner.run_async(user_id="u1", session_id=s.id, new_message=msg)]


async def test_trail_from_a_real_run():
    calls = []
    plugin = VernotAdkPlugin(json_v())
    await run(plugin, calls)
    assert calls == [("CHI-DAL", 100)]
    assert_ok(plugin.trail.records)
    k = by_kind(plugin.trail.records)
    assert k["tool_call"] == [{"name": "quote", "arguments": {"lane": "CHI-DAL", "miles": 100}}]
    assert k["tool_result"] == [{"output": {"price": "$215.00"}, "isError": False}]
    assert k["agent_output"] == [{"output": "CHI-DAL is $215.00", "agent": "rates"}]


async def test_required_stamping_stops_the_tool():
    calls = []
    plugin = VernotAdkPlugin(trail=Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))
    with pytest.raises(Exception, match="stamp_failed"):
        await run(plugin, calls)
    assert calls == []
