# SPDX-License-Identifier: Apache-2.0
"""VERNOT with the Anthropic SDK's OpenTelemetry spans: the real SDK tool runners over a mocked HTTP API (no
network, no API spend), the real OpenTelemetry SDK, and a mocked VERNOT Cloud."""
import json
import time

import pytest

anthropic = pytest.importorskip("anthropic")
httpx = pytest.importorskip("httpx2")  # the SDK speaks httpx2
otel_sdk = pytest.importorskip("opentelemetry.sdk.trace")

from opentelemetry import trace  # noqa: E402
from opentelemetry.sdk.trace import TracerProvider  # noqa: E402
from opentelemetry.sdk.trace.export import SimpleSpanProcessor  # noqa: E402
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter  # noqa: E402

from vernot import Stamper, Vernot, create_identity, public_record  # noqa: E402
from vernot.anthropic import arun_claude_tool_use, run_claude_tool_use, vernot_claude_tools  # noqa: E402
from vernot.trail import Trail, _decode, verify_trail  # noqa: E402

EXPORTER = InMemorySpanExporter()
if not isinstance(trace.get_tracer_provider(), TracerProvider):
    _p = TracerProvider()
    _p.add_span_processor(SimpleSpanProcessor(EXPORTER))
    trace.set_tracer_provider(_p)
else:
    trace.get_tracer_provider().add_span_processor(SimpleSpanProcessor(EXPORTER))

ME = create_identity()
PEERS = [public_record(ME)]


@pytest.fixture(autouse=True)
def _reset():
    EXPORTER.clear()


def spans(name=None):
    return [s for s in EXPORTER.get_finished_spans() if name is None or s.name == name]


def signed_meta(rec):
    m = _decode(rec, Vernot(ME, PEERS))
    assert m is not None, "signature does not verify"
    return m["metadata"]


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


def fake_messages(requests):
    """A Messages API that asks for one get_weather call, then answers."""
    def handle(req: httpx.Request) -> httpx.Response:
        requests.append(req)
        first = len(requests) == 1
        body = json.loads(req.content)
        return httpx.Response(200, headers={"request-id": f"req_{len(requests)}"}, json={
            "id": f"msg_{len(requests)}", "type": "message", "role": "assistant", "model": body["model"],
            "content": [{"type": "tool_use", "id": "toolu_01A", "name": "get_weather", "input": {"city": "San Francisco"}}]
            if first else [{"type": "text", "text": "Fog, 18 C."}],
            "stop_reason": "tool_use" if first else "end_turn", "stop_sequence": None,
            "usage": {"input_tokens": 10, "output_tokens": 5}})
    return handle


@anthropic.beta_tool
def get_weather(city: str) -> str:
    """Get the current weather for a city."""
    return json.dumps({"city": city, "temp_c": 18, "conditions": "fog"})


def test_messages_tool_runner_links_both_ways_with_required_stamps():
    requests, cloud = [], Cloud()
    client = anthropic.Anthropic(api_key="test-key", max_retries=0,
                                 http_client=httpx.Client(transport=httpx.MockTransport(fake_messages(requests))))
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://cloud.test", "k", post=cloud, signer_public_key=ME.public_key),
                  stamp="required")
    with trace.get_tracer("app").start_as_current_span("weather_question"):
        final = client.beta.messages.tool_runner(
            model="claude-opus-5-5", max_tokens=500, messages=[{"role": "user", "content": "Weather in San Francisco?"}],
            tools=vernot_claude_tools([get_weather], trail)).until_done()
    assert final.content[0].text == "Fog, 18 C."

    (tool,) = spans("anthropic.custom_tool_use get_weather")
    call, result = trail.records
    a = tool.attributes
    assert a["gen_ai.tool.call.id"] == "toolu_01A"
    assert a["vernot.trail_id"] == trail.trail_id
    assert a["vernot.call_sha256"] == call["wire_sha256"] and a["vernot.result_sha256"] == result["wire_sha256"]
    assert a["vernot.receipt_id"] == f"{'c' * 64}/{call['stamp']['receipt']['attestation']['log_index']}"
    assert a["vernot.result_receipt_id"] == f"{'c' * 64}/{result['stamp']['receipt']['attestation']['log_index']}"
    tid, sid = format(tool.context.trace_id, "032x"), format(tool.context.span_id, "016x")
    for rec in (call, result):
        m = signed_meta(rec)
        assert (m["vernot.trace_id"], m["vernot.span_id"], m["vernot.tool_use_id"]) == (tid, sid, "toolu_01A")
    assert requests[1].headers["traceparent"].startswith(f"00-{tid}-")
    assert len(cloud.sent) == 2 and all(b[0] == 0xB1 and tid.encode() not in b for b in cloud.sent)  # blind
    assert not any(k.startswith("gen_ai.tool.call.arguments") for k in a)
    assert verify_trail(trail.records, PEERS).ok


def test_best_effort_receipts_arrive_as_child_spans():
    requests, cloud = [], Cloud(delay=0.05)  # Cloud answers after the tool span has ended
    client = anthropic.Anthropic(api_key="test-key", max_retries=0,
                                 http_client=httpx.Client(transport=httpx.MockTransport(fake_messages(requests))))
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://cloud.test", "k", post=cloud, signer_public_key=ME.public_key),
                  stop_check=False)  # so the receipt lands after the tool span
    client.beta.messages.tool_runner(model="claude-opus-5-5", max_tokens=500, messages=[{"role": "user", "content": "?"}],
                                     tools=vernot_claude_tools([get_weather], trail)).until_done()
    trail.flush()
    (tool,) = spans("anthropic.custom_tool_use get_weather")
    assert "vernot.receipt_id" not in tool.attributes
    receipts = spans("vernot.receipt")
    assert sorted(r.attributes["vernot.record"] for r in receipts) == ["call", "result"]
    for r in receipts:
        assert r.context.trace_id == tool.context.trace_id and r.parent.span_id == tool.context.span_id
        assert r.attributes["vernot.wire_sha256"] in {x["wire_sha256"] for x in trail.records}
        assert r.attributes["vernot.receipt_id"].startswith("c" * 64 + "/")
    trail.close()


def test_full_stamps_are_refused_unless_allowed():
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://s", "k", post=Cloud(), blind=False))
    with pytest.raises(ValueError, match="trace_ids_need_blind"):
        vernot_claude_tools([get_weather], trail)
    assert vernot_claude_tools([get_weather], trail, allow_trace_ids_to_cloud=True)
    trail.close()


def fake_session(log):
    """A Managed Agents session that asks for one custom tool, then ends."""
    streams = []

    def sse(events):
        text = "".join(f"event: message\ndata: {json.dumps(e)}\n\n" for e in events)
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=text.encode())

    def handle(req: httpx.Request) -> httpx.Response:
        log.append(req)
        p = req.url.path
        now = "2026-12-17T07:00:00Z"
        if p.endswith("/events/stream"):
            streams.append(1)
            if len(streams) == 1:
                return sse([
                    {"type": "agent.custom_tool_use", "id": "sevt_01", "name": "get_latest_version",
                     "input": {"package": "acme-billing"}, "processed_at": now},
                    {"type": "session.status_idle", "id": "sevt_02", "processed_at": now,
                     "stop_reason": {"type": "requires_action", "event_ids": ["sevt_01"]}}])
            return sse([{"type": "session.status_terminated", "id": "sevt_09", "processed_at": now}])
        if p.endswith("/events") and req.method == "POST":
            return httpx.Response(200, json={"data": []})
        if p.endswith("/events"):
            return httpx.Response(200, json={"data": [], "has_more": False, "first_id": None, "last_id": None})
        return httpx.Response(200, json={"id": "sesn_01", "type": "session", "status": "running"})
    return handle


@anthropic.beta_async_tool
async def get_latest_version(package: str) -> str:
    """Latest released version of a package."""
    return json.dumps({"package": package, "version": "4.2.0"})


async def test_session_tool_runner_signs_the_custom_tool_under_the_sdk_span():
    log, cloud = [], Cloud()
    client = anthropic.AsyncAnthropic(api_key="test-key", max_retries=0,
                                      http_client=httpx.AsyncClient(transport=httpx.MockTransport(fake_session(log))))
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://cloud.test", "k", post=cloud, signer_public_key=ME.public_key),
                  stamp="required")
    calls = []
    with trace.get_tracer("app").start_as_current_span("handle_ticket"):
        async for c in client.beta.sessions.events.tool_runner(
                "sesn_01", tools=vernot_claude_tools([get_latest_version], trail, session_id="sesn_01"), max_idle=0.2):
            calls.append(c)
    assert len(calls) == 1 and calls[0].posted
    (tool,) = spans("anthropic.custom_tool_use get_latest_version")
    assert tool.attributes["anthropic.session.id"] == "sesn_01"
    assert tool.attributes["vernot.call_sha256"] == trail.records[0]["wire_sha256"]
    assert tool.attributes["vernot.stamp_status"] == "stamped"
    m = signed_meta(trail.records[0])
    assert m["vernot.trace_id"] == format(tool.context.trace_id, "032x")
    assert m["vernot.span_id"] == format(tool.context.span_id, "016x")
    assert (m["vernot.tool_use_id"], m["vernot.claude_session_id"]) == ("sevt_01", "sesn_01")
    post = next(r for r in log if r.method == "POST")
    assert json.loads(post.content)["events"][0]["custom_tool_use_id"] == "sevt_01"
    assert post.headers["traceparent"].startswith(f"00-{format(tool.context.trace_id, '032x')}-")


def test_own_loop_custom_tool_use_event():
    cloud = Cloud()
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://cloud.test", "k", post=cloud, signer_public_key=ME.public_key),
                  stamp="required")
    event = {"type": "agent.custom_tool_use", "id": "sevt_01", "name": "get_latest_version", "input": {"package": "acme"}}
    with trace.get_tracer("app").start_as_current_span("handle_ticket") as root:
        out = run_claude_tool_use(trail, event, lambda a: {"package": a["package"], "version": "4.2.0"}, session_id="sesn_01")
    assert out == {"type": "user.custom_tool_result", "custom_tool_use_id": "sevt_01",
                   "content": [{"type": "text", "text": '{"package": "acme", "version": "4.2.0"}'}]}
    (span,) = spans("execute_tool get_latest_version")
    assert span.parent.span_id == root.get_span_context().span_id
    assert span.attributes["anthropic.session.id"] == "sesn_01" and span.attributes["vernot.stamp_status"] == "stamped"
    m = signed_meta(trail.records[0])
    assert m["vernot.span_id"] == format(span.context.span_id, "016x") and m["vernot.claude_session_id"] == "sesn_01"


async def test_own_loop_errors_and_tool_use_blocks():
    trail = Trail(Vernot(ME, PEERS))
    block = {"type": "tool_use", "id": "toolu_9", "name": "lookup", "input": {"q": "x"}}
    assert await arun_claude_tool_use(trail, block, lambda a: "found") == {"type": "tool_result", "tool_use_id": "toolu_9", "content": "found"}

    async def down(a):
        raise RuntimeError("down")
    assert await arun_claude_tool_use(trail, block, down) == {"type": "tool_result", "tool_use_id": "toolu_9",
                                                               "content": "RuntimeError: down", "is_error": True}
    assert any(s.status.status_code.name == "ERROR" for s in spans("execute_tool lookup"))
    out = run_claude_tool_use(trail, {"type": "agent.tool_use", "id": "t1", "name": "bash", "input": {}}, lambda a: "ok", api=None)
    assert out == {"type": "user.tool_result", "tool_use_id": "t1", "content": [{"type": "text", "text": "ok"}]}
    assert verify_trail(trail.records, PEERS).ok
