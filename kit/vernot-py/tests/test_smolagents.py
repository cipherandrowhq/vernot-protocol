# SPDX-License-Identifier: Apache-2.0
"""vernot.smolagents through real CodeAgent and ToolCallingAgent runs, with a scripted model."""
import pytest

pytest.importorskip("smolagents")
from smolagents import CodeAgent, Tool, ToolCallingAgent
from smolagents.models import ChatMessage, ChatMessageToolCall, ChatMessageToolCallFunction, MessageRole, Model

from vernot import Trail, Vernot
from vernot.smolagents import vernot_agent, vernot_tools

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v, required_once


class Quote(Tool):
    name = "quote"
    description = "Quotes a lane."
    inputs = {"lane": {"type": "string", "description": "the lane"}}
    output_type = "string"

    def __init__(self, ran):
        super().__init__()
        self.ran = ran

    def setup(self):
        self.price = 900  # made on first use, on whichever object is called
        self.is_initialized = True

    def forward(self, lane: str) -> str:
        self.ran.append(lane)
        return f"{lane}: ${self.price}"


class Scripted(Model):
    def __init__(self, *turns):
        super().__init__(model_id="scripted")
        self.turns = list(turns)

    def generate(self, messages, **kw):
        t = self.turns.pop(0)
        if isinstance(t, str):
            return ChatMessage(role=MessageRole.ASSISTANT, content=t)
        name, args = t
        call = ChatMessageToolCall(id="c1", type="function", function=ChatMessageToolCallFunction(name=name, arguments=args))
        return ChatMessage(role=MessageRole.ASSISTANT, content="", tool_calls=[call])


def code(src):
    return f"Thought: go\n<code>\n{src}\n</code>"


def test_code_agent():
    ran, trail = [], Trail(json_v())
    tool = Quote(ran)
    a = vernot_agent(CodeAgent(tools=[tool], model=Scripted(code("a = quote(lane='CHI-DAL')\nb = quote('NYC-BOS')\nfinal_answer(a + ' / ' + b)"))), trail)
    out = a.run("quote")
    trail.output(out)
    assert out == "CHI-DAL: $900 / NYC-BOS: $900" and ran == ["CHI-DAL", "NYC-BOS"]
    assert_ok(trail.records)
    k = by_kind(trail.records)
    assert k["tool_call"] == [{"name": "quote", "arguments": {"lane": x}} for x in ran]
    assert k["agent_output"] == [{"output": out}]
    assert "forward" not in tool.__dict__  # the caller's tool is untouched


def test_tool_calling_agent_and_managed_agent():
    ran, trail = [], Trail(json_v())
    helper = ToolCallingAgent(tools=[Quote(ran)], name="helper", description="Quotes.",
                              model=Scripted(("quote", {"lane": "CHI-DAL"}), ("final_answer", {"answer": "900"})))
    boss = CodeAgent(tools=[], managed_agents=[helper], model=Scripted(code("final_answer(helper(task='quote'))")))
    vernot_agent(boss, trail)
    vernot_agent(boss, trail)  # twice does not sign twice
    boss.run("go")
    assert ran == ["CHI-DAL"]
    assert_ok(trail.records)
    assert [c["name"] for c in by_kind(trail.records)["tool_call"]] == ["quote"]


def test_required_stamping_blocks_the_tool():
    ran = []
    trail = Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required")
    a = vernot_agent(ToolCallingAgent(tools=[Quote(ran)], model=Scripted(("quote", {"lane": "X"}), ("final_answer", {"answer": "no"}))), trail)
    a.run("quote")
    assert ran == [] and "stamp_failed" in str(a.memory.steps[1].error)
    with pytest.raises(Exception, match="stamp_failed"):
        vernot_tools([Quote(ran)], trail)[0](lane="X")


def test_remote_executor_is_refused():
    a = CodeAgent(tools=[Quote([])], model=Scripted())
    a.python_executor = object()
    with pytest.raises(ValueError, match="executor_type='local'"):
        vernot_agent(a, Trail(json_v()))


def test_positional_arguments_keep_their_names():
    from smolagents import tool

    @tool
    def quote(lane: str) -> str:
        """Quotes a lane.

        Args:
            lane: the lane
        """
        return lane
    trail = Trail(json_v())
    signed = vernot_tools([quote, Quote([])], trail)
    assert signed[0]("A") == "A" and signed[1]("B") == "B: $900"
    assert [c["arguments"] for c in by_kind(trail.records)["tool_call"]] == [{"lane": "A"}, {"lane": "B"}]


def test_a_result_that_cannot_be_stamped_does_not_make_the_agent_run_the_tool_again():
    ran = []

    class Refund(Tool):
        name, description, output_type = "refund", "Pays back.", "string"
        inputs = {"cents": {"type": "integer", "description": "How much."}}

        def forward(self, cents):
            ran.append(cents)
            return "paid"
    [t] = vernot_tools([Refund()], required_once())
    assert t(cents=5) == "paid" and ran == [5]


def test_the_same_agent_run_again_signs_each_call_once_on_the_new_trail():
    ran = []
    a = CodeAgent(tools=[Quote(ran)], model=Scripted())
    trails = [Trail(json_v()) for _ in range(3)]
    for t in trails:
        vernot_agent(a, t).tools["quote"](lane="A")
    assert [[r["kind"] for r in t.records] for t in trails] == [["tool_call", "tool_result"]] * 3
    assert len(ran) == 3
