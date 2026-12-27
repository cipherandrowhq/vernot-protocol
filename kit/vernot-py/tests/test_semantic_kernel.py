# SPDX-License-Identifier: Apache-2.0
"""VERNOT with Semantic Kernel: the real Kernel and OpenAIChatCompletion over a mocked OpenAI HTTP API (no network,
no API spend), automatic function calling, the real OpenTelemetry SDK, and a mocked VERNOT Cloud."""
import json
import time

import pytest

pytest.importorskip("semantic_kernel")
httpx = pytest.importorskip("httpx2")  # openai 3.x speaks httpx2
pytest.importorskip("opentelemetry.sdk.trace")

from openai import AsyncOpenAI  # noqa: E402
from opentelemetry import trace  # noqa: E402
from opentelemetry.sdk.trace import TracerProvider  # noqa: E402
from opentelemetry.sdk.trace.export import SimpleSpanProcessor  # noqa: E402
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter  # noqa: E402
from semantic_kernel import Kernel  # noqa: E402
from semantic_kernel.connectors.ai import FunctionChoiceBehavior  # noqa: E402
from semantic_kernel.connectors.ai.open_ai import OpenAIChatCompletion, OpenAIChatPromptExecutionSettings  # noqa: E402
from semantic_kernel.contents import ChatHistory  # noqa: E402
from semantic_kernel.exceptions import KernelInvokeException  # noqa: E402
from semantic_kernel.functions import kernel_function  # noqa: E402

from vernot import Stamper, Vernot  # noqa: E402
from vernot.message import VernotError  # noqa: E402
from vernot.semantic_kernel import BLOCKED_TEXT, VernotKernelFilter  # noqa: E402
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


RAN: list = []


class Weather:
    @kernel_function(description="Current weather for a city.")
    def get_weather(self, city: str) -> str:
        RAN.append(city)
        return json.dumps({"city": city, "temp_c": 18})

    @kernel_function(description="Always fails.")
    def explode(self, city: str) -> str:
        raise ValueError("no such city")


def setup(requests, calls, vf):
    kernel = Kernel()
    oc = AsyncOpenAI(api_key="test-key", base_url="https://api.test/v1", max_retries=0,
                     http_client=httpx.AsyncClient(transport=httpx.MockTransport(fake_openai(requests, calls))))
    svc = OpenAIChatCompletion(ai_model_id="gpt-test", async_client=oc)
    kernel.add_service(svc)
    kernel.add_plugin(Weather(), "weather")
    vf.register(kernel)
    return kernel, svc


async def ask(kernel, svc, text="Weather?"):
    h = ChatHistory()
    h.add_user_message(text)
    st = OpenAIChatPromptExecutionSettings(function_choice_behavior=FunctionChoiceBehavior.Auto())
    return await svc.get_chat_message_content(h, st, kernel=kernel), h


def signed_meta(rec):
    m = _decode(rec, Vernot(ME, PEERS))
    assert m is not None, "signature does not verify"
    return m["metadata"]


async def test_signs_and_pairs_calls_and_results():
    requests = []
    vf = VernotKernelFilter(json_v())
    kernel, svc = setup(requests, [("call_A", "weather-get_weather", {"city": "Paris"}),
                                   ("call_B", "weather-get_weather", {"city": "Oslo"})], vf)
    answer, _ = await ask(kernel, svc)
    vf.output(str(answer))
    assert str(answer) == "Fog, 18 C."

    assert_ok(vf.trail.records)
    k = by_kind(vf.trail.records)
    assert sorted((c["name"], c["arguments"]["city"]) for c in k["tool_call"]) == [
        ("weather-get_weather", "Oslo"), ("weather-get_weather", "Paris")]
    assert sorted(r["output"] for r in k["tool_result"]) == [
        json.dumps({"city": "Oslo", "temp_c": 18}), json.dumps({"city": "Paris", "temp_c": 18})]
    assert k["agent_output"] == [{"output": "Fog, 18 C."}]
    calls = {_decode(r, json_v())["id"]: signed_meta(r)["vernot.tool_use_id"]
             for r in vf.trail.records if r["kind"] == "tool_call"}
    assert sorted(calls.values()) == ["call_A", "call_B"]
    for r in vf.trail.records:
        if r["kind"] == "tool_result":
            m = signed_meta(r)
            assert calls[m["in_reply_to"]] == m["vernot.tool_use_id"]
    assert {m["tool_call_id"] for m in requests[1]["messages"] if m["role"] == "tool"} == {"call_A", "call_B"}


async def test_a_failing_function_is_signed_as_an_error():
    vf = VernotKernelFilter(json_v())
    kernel, svc = setup([], [("call_X", "weather-explode", {"city": "Nowhere"})], vf)
    await ask(kernel, svc)
    assert_ok(vf.trail.records)
    (res,) = by_kind(vf.trail.records)["tool_result"]
    assert res["isError"] is True and "no such city" in res["output"]


async def test_required_stamps_land_on_the_execute_tool_span():
    cloud = Cloud()
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://cloud.test", "k", post=cloud, signer_public_key=ME.public_key),
                  stamp="required")
    vf = VernotKernelFilter(trail=trail)
    kernel, svc = setup([], [("call_A", "weather-get_weather", {"city": "Paris"})], vf)
    with trace.get_tracer("app").start_as_current_span("question"):
        await ask(kernel, svc)

    call, result = trail.records
    (tool,) = spans("execute_tool weather-get_weather")
    a = tool.attributes
    assert a["gen_ai.tool.call.id"] == "call_A"
    assert a["vernot.trail_id"] == trail.trail_id
    assert a["vernot.call_sha256"] == call["wire_sha256"] and a["vernot.result_sha256"] == result["wire_sha256"]
    assert a["vernot.receipt_id"] == f"{'c' * 64}/{call['stamp']['receipt']['attestation']['log_index']}"
    assert a["vernot.result_receipt_id"] == f"{'c' * 64}/{result['stamp']['receipt']['attestation']['log_index']}"
    tid, sid = format(tool.context.trace_id, "032x"), format(tool.context.span_id, "016x")
    for rec in (call, result):
        m = signed_meta(rec)
        assert (m["vernot.trace_id"], m["vernot.span_id"], m["vernot.tool_use_id"]) == (tid, sid, "call_A")
    assert not any(k.startswith("gen_ai.tool.call.arguments") for k in a)
    assert len(cloud.sent) == 2 and all(b[0] == 0xB1 and tid.encode() not in b for b in cloud.sent)  # blind
    assert verify_trail(trail.records, PEERS).ok


async def test_best_effort_receipts_arrive_as_child_spans():
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://cloud.test", "k", post=Cloud(delay=0.05),
                                                     signer_public_key=ME.public_key),
                  stop_check=False)  # so the receipt lands after the tool span
    vf = VernotKernelFilter(trail=trail)
    kernel, svc = setup([], [("call_A", "weather-get_weather", {"city": "Paris"})], vf)
    await ask(kernel, svc)
    trail.flush()
    (tool,) = spans("execute_tool weather-get_weather")
    assert "vernot.receipt_id" not in tool.attributes
    receipts = spans("vernot.receipt")
    assert sorted(r.attributes["vernot.record"] for r in receipts) == ["call", "result"]
    for r in receipts:
        assert r.parent.span_id == tool.context.span_id and r.context.trace_id == tool.context.trace_id
        assert r.attributes["vernot.receipt_id"].startswith("c" * 64 + "/")
    trail.close()


async def test_required_stamping_blocks_the_function_and_terminates():
    RAN.clear()
    requests = []
    vf = VernotKernelFilter(trail=Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))
    kernel, svc = setup(requests, [("call_A", "weather-get_weather", {"city": "Paris"})], vf)
    answer, history = await ask(kernel, svc)
    assert RAN == []
    assert len(requests) == 1  # the loop stopped: no model turn after the blocked call
    assert len(vf.blocked) == 1 and "stamp_failed" in vf.blocked[0]
    results = [i for m in history.messages for i in m.items if type(i).__name__ == "FunctionResultContent"]
    assert [r.result for r in results] == [BLOCKED_TEXT]
    (tool,) = spans("execute_tool weather-get_weather")
    assert tool.attributes["vernot.stamp_status"] == "failed"
    (rec,) = vf.trail.records
    assert rec["kind"] == "tool_call" and rec["stamp"]["status"] != "stamped"
    rep = verify_trail(vf.trail.records, PEERS)
    assert rep.ok and len(rep.unanswered_calls) == 1


async def test_kernel_invoke_is_signed_and_required_raises():
    RAN.clear()
    vf = VernotKernelFilter(json_v())
    kernel, _ = setup([], [], vf)
    out = await kernel.invoke(plugin_name="weather", function_name="get_weather", city="Rome")
    assert json.loads(str(out)) == {"city": "Rome", "temp_c": 18}
    assert_ok(vf.trail.records)
    assert by_kind(vf.trail.records)["tool_call"] == [{"name": "weather-get_weather", "arguments": {"city": "Rome"}}]

    strict = VernotKernelFilter(trail=Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))
    kernel2, _ = setup([], [], strict)
    with pytest.raises(KernelInvokeException) as ei:
        await kernel2.invoke(plugin_name="weather", function_name="get_weather", city="Rome")
    assert isinstance(ei.value.__cause__, VernotError) and "stamp_failed" in str(ei.value.__cause__)
    assert RAN == ["Rome"]  # only the first, unstamped kernel ran it


def test_full_stamps_are_refused_unless_allowed():
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://s", "k", post=Cloud(), blind=False))
    with pytest.raises(ValueError, match="trace_ids_need_blind"):
        VernotKernelFilter(trail=trail)
    assert VernotKernelFilter(trail=trail, allow_trace_ids_to_cloud=True)
    trail.close()
