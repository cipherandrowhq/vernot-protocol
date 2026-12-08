# SPDX-License-Identifier: Apache-2.0
"""VernotRunHooks on a real OpenAI Agents SDK run (fake model, real runner, tools and handoff)."""
import json

import pytest

pytest.importorskip("agents")
from agents import Agent, Runner, function_tool, set_tracing_disabled
from agents.items import ModelResponse
from agents.models.interface import Model
from agents.usage import Usage
from openai.types.responses import ResponseFunctionToolCall, ResponseOutputMessage, ResponseOutputText

from vernot import Stamper, Vernot, create_identity, public_record
from vernot.openai_agents import VernotRunHooks
from vernot.trail import verify_trail

from _trail_helpers import FakeStampService

ME = create_identity()
set_tracing_disabled(True)
PEERS = [public_record(ME)]


def call(name, args, cid):
    return ResponseFunctionToolCall(type="function_call", name=name, arguments=json.dumps(args), call_id=cid, id=cid)


def text(t):
    return ResponseOutputMessage(id="m", type="message", role="assistant", status="completed",
                                 content=[ResponseOutputText(type="output_text", text=t, annotations=[])])


class Scripted(Model):
    def __init__(self, turns):
        self.turns = list(turns)

    async def get_response(self, *a, **kw):
        return ModelResponse(output=self.turns.pop(0), usage=Usage(), response_id=None)

    def stream_response(self, *a, **kw):  # pragma: no cover
        raise NotImplementedError


def agents_pair(calls):
    @function_tool
    def quote(lane: str, miles: float) -> str:
        """Price a freight lane."""
        calls.append((lane, miles))
        return f"{lane}: ${2.15 * miles:.2f}"

    pricing = Agent(name="pricing", tools=[quote], model=Scripted([
        [call("quote", {"lane": "CHI-DAL", "miles": 1000}, "c1")],
        [text("CHI-DAL is $2150.00")],
    ]))
    triage = Agent(name="triage", handoffs=[pricing], model=Scripted([[call("transfer_to_pricing", {}, "h1")]]))
    return triage


async def test_one_line_trail():
    calls = []
    hooks = VernotRunHooks(Vernot(ME, PEERS, format="json"))
    res = await Runner.run(agents_pair(calls), "quote CHI-DAL", hooks=hooks)
    assert res.final_output == "CHI-DAL is $2150.00" and calls == [("CHI-DAL", 1000)]
    recs = hooks.trail.records
    rep = verify_trail(recs, PEERS)
    assert rep.ok, rep.problems
    assert [r["kind"] for r in recs] == ["handoff", "tool_call", "tool_result", "agent_output"]
    c = [json.loads(r["envelope"]["message"]["content"]) for r in recs]
    assert c[0] == {"from": "triage", "to": "pricing"}
    assert c[1] == {"name": "quote", "arguments": {"lane": "CHI-DAL", "miles": 1000}}
    assert c[2]["output"] == "CHI-DAL: $2150.00"
    assert c[3] == {"agent": "pricing", "output": "CHI-DAL is $2150.00"}


async def test_required_stamping_stops_the_tool():
    calls = []
    st = Stamper("https://stamp.test", "test-key", post=FakeStampService(status=403))
    with pytest.raises(Exception, match="stamp_failed"):
        await Runner.run(agents_pair(calls), "quote", hooks=VernotRunHooks(Vernot(ME, PEERS), stamper=st, stamp="required"))
    assert calls == []


async def test_best_effort_stamps_everything():
    svc = FakeStampService()
    hooks = VernotRunHooks(Vernot(ME, PEERS), stamper=Stamper("https://stamp.test", "test-key", post=svc))
    await Runner.run(agents_pair([]), "quote", hooks=hooks)
    hooks.trail.flush()
    assert len(svc.wires) == 4 and verify_trail(hooks.trail.records, PEERS).ok
