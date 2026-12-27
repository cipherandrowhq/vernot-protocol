# SPDX-License-Identifier: Apache-2.0
"""VERNOT with Microsoft Agent Framework: the real Agent and OpenAIChatCompletionClient over a mocked OpenAI HTTP
API (no network, no API spend), the real OpenTelemetry SDK, and a mocked VERNOT Cloud."""
import json
import time

import pytest

pytest.importorskip("agent_framework")
afo = pytest.importorskip("agent_framework_openai")
httpx = pytest.importorskip("httpx2")  # openai 3.x speaks httpx2
pytest.importorskip("opentelemetry.sdk.trace")

from agent_framework import Agent, tool  # noqa: E402
from openai import AsyncOpenAI  # noqa: E402
from opentelemetry import trace  # noqa: E402
from opentelemetry.sdk.trace import TracerProvider  # noqa: E402
from opentelemetry.sdk.trace.export import SimpleSpanProcessor  # noqa: E402
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter  # noqa: E402

from vernot import Stamper, Vernot  # noqa: E402
from vernot.agent_framework import BLOCKED_TEXT, VernotFunctionMiddleware  # noqa: E402
from vernot.trail import Trail, _decode, verify_trail  # noqa: E402

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v  # noqa: E402

EXPORTER = InMemorySpanExporter()
if not isinstance(trace.get_tracer_provider(), TracerProvider):
    _p = TracerProvider()
    _p.add_span_processor(SimpleSpanProcessor(EXPORTER))
    trace.set_tracer_provider(_p)
else:
    trace.get_tracer_provider().add_span_processor(SimpleSpanProcessor(EXPORTER))


@pytest.fixture(autouse=True)
def _reset():
    EXPORTER.clear()


def spans(name=None):
    return [s for s in EXPORTER.get_finished_spans() if name is None or s.name == name]


class Cloud:
    def __init__(self, delay=0.0):
        self.sent, self.n, self.delay = [], 0, delay

    def __call__(self, url, headers, body, timeout):
        if url.endswith("/api/vernot/agent/stopped"):  # the question before a call, not a stamp
            return 404, b"{}"
        self.sent.append(body)
        time.sleep(self.delay)
        self.n += 1
        receipt = {"attestation": {"log_id": "c" * 64, "log_index": self.n, "message_sha256": "d" * 64}, "signature": "x"}
        return 200, json.dumps({"stamped": True, "receipt": receipt}).encode()


def fake_openai(requests, calls):
    """Chat Completions that asks for `calls` (one turn, in parallel), then answers."""
    def handle(req):
        requests.append(json.loads(req.content))
        first = len(requests) == 1
        msg = {"role": "assistant", "content": None, "tool_calls": [
            {"id": cid, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
            for cid, name, args in calls]} if first else {"role": "assistant", "content": "Fog, 18 C."}
        return httpx.Response(200, json={
            "id": f"cc_{len(requests)}", "object": "chat.completion", "created": 1, "model": "gpt-test",
            "choices": [{"index": 0, "message": msg, "finish_reason": "tool_calls" if first else "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}})
    return handle


def client(requests, calls):
    oc = AsyncOpenAI(api_key="test-key", base_url="https://api.test/v1", max_retries=0,
                     http_client=httpx.AsyncClient(transport=httpx.MockTransport(fake_openai(requests, calls))))
    return afo.OpenAIChatCompletionClient(model="gpt-test", async_client=oc)


RAN: list = []


@tool
def get_weather(city: str) -> str:
    """Current weather for a city."""
    RAN.append(city)
    return json.dumps({"city": city, "temp_c": 18})


@tool
def explode(city: str) -> str:
    """Always fails."""
    raise ValueError("no such city")


def signed_meta(rec):
    m = _decode(rec, Vernot(ME, PEERS))
    assert m is not None, "signature does not verify"
    return m["metadata"]


async def test_signs_and_pairs_calls_and_results():
    requests = []
    mw = VernotFunctionMiddleware(json_v())
    agent = Agent(client=client(requests, [("call_A", "get_weather", {"city": "Paris"}),
                                           ("call_B", "get_weather", {"city": "Oslo"})]),
                  name="weather", tools=[get_weather], middleware=[mw])
    result = await agent.run("Weather in Paris and Oslo?")
    mw.output(result.text, agent="weather")
    assert result.text == "Fog, 18 C."

    assert_ok(mw.trail.records)
    k = by_kind(mw.trail.records)
    assert sorted(c["arguments"]["city"] for c in k["tool_call"]) == ["Oslo", "Paris"]
    outs = sorted(r["output"][0]["text"] for r in k["tool_result"])
    assert outs == [json.dumps({"city": "Oslo", "temp_c": 18}), json.dumps({"city": "Paris", "temp_c": 18})]
    assert k["agent_output"] == [{"output": "Fog, 18 C.", "agent": "weather"}]
    by_id = {signed_meta(r)["vernot.tool_use_id"] for r in mw.trail.records if r["kind"] == "tool_call"}
    assert by_id == {"call_A", "call_B"}
    # each result answers the call with the same id
    calls = {_decode(r, json_v())["id"]: signed_meta(r)["vernot.tool_use_id"]
             for r in mw.trail.records if r["kind"] == "tool_call"}
    for r in mw.trail.records:
        if r["kind"] == "tool_result":
            m = signed_meta(r)
            assert calls[m["in_reply_to"]] == m["vernot.tool_use_id"]
    tool_msgs = [m for m in requests[1]["messages"] if m["role"] == "tool"]
    assert {m["tool_call_id"] for m in tool_msgs} == {"call_A", "call_B"}


async def test_a_failing_function_is_signed_as_an_error():
    mw = VernotFunctionMiddleware(json_v())
    agent = Agent(client=client([], [("call_X", "explode", {"city": "Nowhere"})]), tools=[explode], middleware=[mw])
    await agent.run("go")
    assert_ok(mw.trail.records)
    (res,) = by_kind(mw.trail.records)["tool_result"]
    assert res["isError"] is True and "ValueError: no such city" in res["output"]


async def test_required_stamps_link_to_the_agent_trace():
    cloud = Cloud()
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://cloud.test", "k", post=cloud, signer_public_key=ME.public_key),
                  stamp="required")
    mw = VernotFunctionMiddleware(trail=trail)
    agent = Agent(client=client([], [("call_A", "get_weather", {"city": "Paris"})]), name="weather",
                  tools=[get_weather], middleware=[mw])
    with trace.get_tracer("app").start_as_current_span("question"):
        await agent.run("Weather in Paris?")

    call, result = trail.records
    assert call["stamp"]["status"] == result["stamp"]["status"] == "stamped"
    (agent_span,) = spans("invoke_agent weather")
    (tool_span,) = spans("execute_tool get_weather")
    assert tool_span.attributes["gen_ai.tool.call.id"] == "call_A"
    tid, sid = format(agent_span.context.trace_id, "032x"), format(agent_span.context.span_id, "016x")
    for rec in (call, result):
        m = signed_meta(rec)
        assert (m["vernot.trace_id"], m["vernot.span_id"], m["vernot.tool_use_id"]) == (tid, sid, "call_A")
    assert tool_span.context.trace_id == agent_span.context.trace_id
    assert tool_span.parent.span_id == agent_span.context.span_id

    receipts = spans("vernot.receipt")
    assert sorted(r.attributes["vernot.record"] for r in receipts) == ["call", "result"]
    for r in receipts:
        assert r.parent.span_id == agent_span.context.span_id
        assert r.attributes["gen_ai.tool.call.id"] == "call_A"
        assert r.attributes["vernot.trail_id"] == trail.trail_id
        rec = call if r.attributes["vernot.record"] == "call" else result
        assert r.attributes["vernot.wire_sha256"] == rec["wire_sha256"]
        assert r.attributes["vernot.receipt_id"] == f"{'c' * 64}/{rec['stamp']['receipt']['attestation']['log_index']}"
    assert len(cloud.sent) == 2 and all(b[0] == 0xB1 and tid.encode() not in b for b in cloud.sent)  # blind
    assert verify_trail(trail.records, PEERS).ok


async def test_best_effort_receipts_arrive_after_the_run():
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://cloud.test", "k", post=Cloud(delay=0.05),
                                                     signer_public_key=ME.public_key))
    mw = VernotFunctionMiddleware(trail=trail)
    agent = Agent(client=client([], [("call_A", "get_weather", {"city": "Paris"})]), name="weather",
                  tools=[get_weather], middleware=[mw])
    await agent.run("?")
    trail.flush()
    receipts = spans("vernot.receipt")
    assert sorted(r.attributes["vernot.record"] for r in receipts) == ["call", "result"]
    assert all(r.attributes["vernot.receipt_id"].startswith("c" * 64 + "/") for r in receipts)
    assert all(r["stamp"]["status"] == "stamped" for r in trail.records)
    trail.close()


async def test_required_stamping_blocks_the_function_and_stops_the_run():
    RAN.clear()
    requests = []
    mw = VernotFunctionMiddleware(trail=Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))
    agent = Agent(client=client(requests, [("call_A", "get_weather", {"city": "Paris"})]),
                  tools=[get_weather], middleware=[mw])
    result = await agent.run("Weather in Paris?")
    assert RAN == []
    assert len(requests) == 1  # no model turn after the blocked call
    assert len(mw.blocked) == 1 and "stamp_failed" in mw.blocked[0]
    assert BLOCKED_TEXT in json.dumps([m.to_dict() for m in result.messages])
    (rec,) = mw.trail.records  # the refused call is in the trail, with its failed stamp
    assert rec["kind"] == "tool_call" and rec["stamp"]["status"] != "stamped"
    rep = verify_trail(mw.trail.records, PEERS)
    assert rep.ok and len(rep.unanswered_calls) == 1


def test_full_stamps_are_refused_unless_allowed():
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://s", "k", post=Cloud(), blind=False))
    with pytest.raises(ValueError, match="trace_ids_need_blind"):
        VernotFunctionMiddleware(trail=trail)
    assert VernotFunctionMiddleware(trail=trail, allow_trace_ids_to_cloud=True)
    trail.close()
