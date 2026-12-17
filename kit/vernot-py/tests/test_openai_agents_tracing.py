# SPDX-License-Identifier: Apache-2.0
"""VernotRunHooks linked to the OpenAI Agents SDK's own tracing, on the real runner: a scripted model and a
Grok model through xAI's OpenAI compatible API with mocked HTTP. A collecting TracingProcessor replaces the
default exporter, so nothing is sent to OpenAI."""
import json

import pytest

pytest.importorskip("agents")
httpx2 = pytest.importorskip("httpx2")
from agents import Agent, OpenAIChatCompletionsModel, Runner, function_tool, set_trace_processors, set_tracing_disabled
from agents.items import ModelResponse
from agents.models.interface import Model
from agents.tracing import TracingProcessor
from agents.usage import Usage
from openai import AsyncOpenAI
from openai.types.responses import ResponseFunctionToolCall, ResponseOutputMessage, ResponseOutputText

from vernot import Stamper, Vernot, create_identity, public_record
from vernot.openai_agents import VernotRunHooks
from vernot.trail import _decode, verify_trail

from _trail_helpers import FakeStampService as _Plain


class FakeStampService(_Plain):
    """Like the shared fake, with receipts shaped like VERNOT Cloud's (an attestation with log_id/log_index)."""

    def __call__(self, url, headers, body, timeout):
        status, raw = super().__call__(url, headers, body, timeout)
        out = json.loads(raw)
        if out.get("stamped"):
            r = out["receipt"]
            out["receipt"] = {"attestation": {"log_id": "c" * 64, "log_index": r["log_index"],
                                              "message_sha256": r["message_sha256"]}, "signature": "x"}
        return status, json.dumps(out).encode()

ME = create_identity()
PEERS = [public_record(ME)]


class Collect(TracingProcessor):
    def __init__(self):
        self.spans, self.traces = [], []

    def on_trace_start(self, trace): pass
    def on_trace_end(self, trace): self.traces.append(trace)
    def on_span_start(self, span): pass
    def on_span_end(self, span): self.spans.append(span)
    def shutdown(self): pass
    def force_flush(self): pass


@pytest.fixture
def col():
    c = Collect()
    set_trace_processors([c])  # replaces the OpenAI exporter: nothing leaves the process
    set_tracing_disabled(False)
    yield c
    set_tracing_disabled(True)
    set_trace_processors([])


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


def quote_tool(ran, seen=None):
    @function_tool
    def quote(lane: str, miles: float) -> str:
        """Price a freight lane."""
        ran.append(lane)
        if seen is not None:
            seen.append([s.span_data.data["record"] for s in receipts(seen.col)])
        return f"{lane}: ${2.15 * miles:.2f}"
    return quote


class Seen(list):
    col = None


def meta(rec, v):
    return _decode(rec, v)["metadata"]


def function_spans(col, name):
    return [s for s in col.spans if s.span_data.type == "function" and s.span_data.name == name]


def receipts(col):
    return [s for s in col.spans if s.span_data.type == "custom" and s.span_data.name == "vernot.receipt"]


async def test_ids_both_ways_with_required_stamps(col):
    v = Vernot(ME, PEERS)
    svc, ran = FakeStampService(), []
    seen = Seen()
    seen.col = col
    hooks = VernotRunHooks(v, stamper=Stamper("https://stamp.test", "test-key", post=svc), stamp="required")
    agent = Agent(name="pricing", tools=[quote_tool(ran, seen)], model=Scripted([
        [call("quote", {"lane": "CHI-DAL", "miles": 1000}, "call_1")], [text("CHI-DAL is $2150.00")]]))
    res = await Runner.run(agent, "quote CHI-DAL", hooks=hooks)
    assert res.final_output == "CHI-DAL is $2150.00" and ran == ["CHI-DAL"]

    (fn,) = function_spans(col, "quote")
    assert fn.trace_id.startswith("trace_") and fn.span_id.startswith("span_")
    c, r = [x for x in hooks.trail.records if x["kind"] in ("tool_call", "tool_result")]
    for rec in (c, r):
        m = meta(rec, v)
        assert m["vernot.openai_trace_id"] == fn.trace_id and m["vernot.openai_span_id"] == fn.span_id
        assert m["vernot.tool_call_id"] == "call_1"

    rs = receipts(col)
    assert [s.span_data.data["record"] for s in rs] == ["call", "result"]
    for s, rec in zip(rs, (c, r)):
        assert s.trace_id == fn.trace_id and s.parent_id == fn.span_id
        d = s.span_data.data
        assert d["trail_id"] == hooks.trail.trail_id and d["wire_sha256"] == rec["wire_sha256"]
        assert d["tool_call_id"] == "call_1" and d["stamp_status"] == "stamped"
        att = rec["stamp"]["receipt"]["attestation"]
        assert d["receipt_id"] == f"{'c' * 64}/{att['log_index']}" and d["stamp_hash"] == att["message_sha256"]
        assert "arguments" not in json.dumps(d) and "CHI-DAL" not in json.dumps(d)
    # With stamp="required" the call's receipt span was in the trace before the tool ran.
    assert seen == [["call"]]
    # Blind stamps: VERNOT Cloud never saw the trace id.
    assert len(svc.wires) == 3 and all(fn.trace_id.encode() not in w for w in svc.wires)
    assert verify_trail(hooks.trail.records, PEERS).ok


async def test_best_effort_receipt_spans_land_after_flush(col):
    v = Vernot(ME, PEERS)
    hooks = VernotRunHooks(v, stamper=Stamper("https://stamp.test", "test-key", post=FakeStampService()))
    agent = Agent(name="pricing", tools=[quote_tool([])], model=Scripted([
        [call("quote", {"lane": "A-B", "miles": 1}, "call_7")], [text("ok")]]))
    await Runner.run(agent, "q", hooks=hooks)
    hooks.trail.flush()
    (fn,) = function_spans(col, "quote")
    rs = receipts(col)
    assert sorted(s.span_data.data["record"] for s in rs) == ["call", "result"]
    assert all(s.parent_id == fn.span_id and s.span_data.data["stamp_status"] == "stamped" for s in rs)
    assert all(s.span_data.data["receipt_id"].startswith("c" * 64 + "/") for s in rs)


async def test_tracing_off_still_signs(col):
    set_tracing_disabled(True)
    v = Vernot(ME, PEERS, format="json")
    hooks = VernotRunHooks(v)
    agent = Agent(name="pricing", tools=[quote_tool([])], model=Scripted([
        [call("quote", {"lane": "A-B", "miles": 1}, "call_2")], [text("ok")]]))
    await Runner.run(agent, "q", hooks=hooks)
    c = hooks.trail.records[0]
    m = c["envelope"]["message"]["metadata"]
    assert "vernot.openai_trace_id" not in m and m["vernot.tool_call_id"] == "call_2"
    assert receipts(col) == []


def test_refuses_full_stamps_unless_opted_in():
    st = Stamper("https://stamp.test", "test-key", post=FakeStampService(), blind=False)
    with pytest.raises(ValueError, match="trace_ids_need_blind"):
        VernotRunHooks(Vernot(ME, PEERS), stamper=st)
    VernotRunHooks(Vernot(ME, PEERS), stamper=st, allow_trace_ids_to_cloud=True)
    VernotRunHooks(Vernot(ME, PEERS), stamper=st, link_trace=False)


def grok_http(requests):
    """xAI's chat completions endpoint, mocked: one tool call, then an answer."""
    def handler(req: "httpx2.Request"):
        body = json.loads(req.content)
        requests.append((str(req.url), body))
        if len(requests) == 1:
            msg = {"role": "assistant", "content": None, "tool_calls": [{"id": "call_grok_1", "type": "function",
                   "function": {"name": "quote", "arguments": json.dumps({"lane": "CHI-DAL", "miles": 1000})}}]}
            finish = "tool_calls"
        else:
            msg, finish = {"role": "assistant", "content": "CHI-DAL is $2150.00"}, "stop"
        return httpx2.Response(200, json={
            "id": f"chatcmpl-{len(requests)}", "object": "chat.completion", "created": 0, "model": body["model"],
            "choices": [{"index": 0, "message": msg, "finish_reason": finish}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}})
    return handler


async def test_grok_through_xai_openai_compatible_api(col):
    requests, ran = [], []
    client = AsyncOpenAI(base_url="https://api.x.ai/v1", api_key="test-key", max_retries=0,
                         http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(grok_http(requests))))
    model = OpenAIChatCompletionsModel(model="grok-4", openai_client=client)
    v = Vernot(ME, PEERS)
    hooks = VernotRunHooks(v, stamper=Stamper("https://stamp.test", "test-key", post=FakeStampService()), stamp="required")
    agent = Agent(name="pricing", tools=[quote_tool(ran)], model=model)
    res = await Runner.run(agent, "quote CHI-DAL", hooks=hooks)
    assert res.final_output == "CHI-DAL is $2150.00" and ran == ["CHI-DAL"]
    assert [u for u, _ in requests] == ["https://api.x.ai/v1/chat/completions"] * 2
    assert requests[0][1]["model"] == "grok-4" and requests[0][1]["tools"][0]["function"]["name"] == "quote"
    # The tool result went back to Grok under the same call id the trail signed.
    tool_msg = [m for m in requests[1][1]["messages"] if m["role"] == "tool"][0]
    assert tool_msg["tool_call_id"] == "call_grok_1"

    (fn,) = function_spans(col, "quote")
    c, r = [x for x in hooks.trail.records if x["kind"] in ("tool_call", "tool_result")]
    for rec in (c, r):
        m = meta(rec, v)
        assert m["vernot.openai_span_id"] == fn.span_id and m["vernot.tool_call_id"] == "call_grok_1"
    assert [s.parent_id for s in receipts(col)] == [fn.span_id, fn.span_id]
    assert any(s.span_data.type == "generation" and s.span_data.model == "grok-4" for s in col.spans)
    assert verify_trail(hooks.trail.records, PEERS).ok
