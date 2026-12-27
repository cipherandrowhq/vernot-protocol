# SPDX-License-Identifier: Apache-2.0
"""VERNOT with the Google Gen AI SDK (google-genai): the real SDK over a mocked HTTP API (no network, no API
spend), the real OpenTelemetry SDK, and a mocked VERNOT Cloud."""
import json
import time

import pytest

genai = pytest.importorskip("google.genai")
httpx = pytest.importorskip("httpx2")  # the SDK takes an httpx2 client
otel_sdk = pytest.importorskip("opentelemetry.sdk.trace")

from google.genai import types  # noqa: E402
from opentelemetry import trace  # noqa: E402
from opentelemetry.sdk.trace import TracerProvider  # noqa: E402
from opentelemetry.sdk.trace.export import SimpleSpanProcessor  # noqa: E402
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter  # noqa: E402

from vernot import Stamper, Vernot, create_identity, public_record  # noqa: E402
from vernot.gemini import arun_gemini_function_calls, run_gemini_function_calls, vernot_gemini_tools  # noqa: E402
from vernot.message import VernotError  # noqa: E402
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
MODEL = "gemini-3.8-flash"


@pytest.fixture(autouse=True)
def _reset():
    EXPORTER.clear()


def spans(name=None):
    return [s for s in EXPORTER.get_finished_spans() if name is None or s.name == name]


def signed_meta(rec):
    m = _decode(rec, Vernot(ME, PEERS))
    assert m is not None, "signature does not verify"
    return m["metadata"]


def ids(span):
    return format(span.context.trace_id, "032x"), format(span.context.span_id, "016x")


class Cloud:
    def __init__(self, delay=0.0, fail=False):
        self.sent, self.n, self.delay, self.fail = [], 0, delay, fail

    def __call__(self, url, headers, body, timeout):
        if url.endswith("/api/vernot/agent/stopped"):  # the question before a call, not a stamp
            return 404, b"{}"
        self.sent.append(body)
        time.sleep(self.delay)
        if self.fail:
            return 503, b"{}"
        self.n += 1
        receipt = {"attestation": {"log_id": "c" * 64, "log_index": self.n, "message_sha256": "d" * 64}, "signature": "x"}
        return 200, json.dumps({"stamped": True, "receipt": receipt}).encode()


def stamper(cloud):
    return Stamper("https://cloud.test", "k", post=cloud, signer_public_key=ME.public_key)


def fake_gemini(requests, calls=({"name": "get_weather", "args": {"city": "Paris"}},)):
    """A Gemini API that asks for `calls` once, then answers in text."""
    def handle(req):
        requests.append(json.loads(req.content))
        first = len(requests) == 1
        parts = [{"functionCall": c} for c in calls] if first else [{"text": "Rain, 9 C."}]
        return httpx.Response(200, json={
            "candidates": [{"content": {"role": "model", "parts": parts}, "finishReason": "STOP", "index": 0}],
            "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 5, "totalTokenCount": 15},
            "modelVersion": MODEL})
    return handle


def client(requests, **kw):
    return genai.Client(api_key="test-key", http_options=types.HttpOptions(
        httpx_client=httpx.Client(transport=httpx.MockTransport(fake_gemini(requests, **kw)))))


def aclient(requests, **kw):
    return genai.Client(api_key="test-key", http_options=types.HttpOptions(
        httpx_async_client=httpx.AsyncClient(transport=httpx.MockTransport(fake_gemini(requests, **kw))))).aio


RAN = []


def get_weather(city: str, unit: str = "C") -> dict:
    """Current weather for a city.

    Args:
      city: The city name.
      unit: C or F.
    """
    RAN.append(city)
    return {"city": city, "temp": 9, "unit": unit, "conditions": "rain"}


def test_automatic_function_calling_signs_call_and_result_with_required_stamps():
    RAN.clear()
    requests, cloud = [], Cloud()
    trail = Trail(Vernot(ME, PEERS), stamper=stamper(cloud), stamp="required")
    with trace.get_tracer("app").start_as_current_span("weather_question") as root:
        resp = client(requests).models.generate_content(
            model=MODEL, contents="Weather in Paris?",
            config=types.GenerateContentConfig(tools=vernot_gemini_tools([get_weather], trail)))
    assert resp.text == "Rain, 9 C."
    assert RAN == ["Paris"]

    # The SDK built the same declaration it builds for the bare function.
    plain = []
    client(plain).models.generate_content(model=MODEL, contents="Weather in Paris?",
                                          config=types.GenerateContentConfig(tools=[get_weather]))
    assert requests[0]["tools"] == plain[0]["tools"]
    assert requests[0]["tools"][0]["functionDeclarations"][0]["name"] == "get_weather"

    # The function response the SDK sent back is the tool's return value.
    sent = requests[1]["contents"][-1]["parts"][0]["functionResponse"]
    assert sent["name"] == "get_weather"
    assert sent["response"] == {"result": {"city": "Paris", "temp": 9, "unit": "C", "conditions": "rain"}}

    call, result = trail.records
    assert (call["kind"], result["kind"]) == ("tool_call", "tool_result")
    (tool,) = spans("execute_tool get_weather")
    assert tool.parent.span_id == root.get_span_context().span_id
    a = tool.attributes
    assert a["gen_ai.tool.name"] == "get_weather" and a["vernot.trail_id"] == trail.trail_id
    assert a["vernot.call_sha256"] == call["wire_sha256"] and a["vernot.result_sha256"] == result["wire_sha256"]
    assert a["vernot.receipt_id"] == f"{'c' * 64}/1" and a["vernot.result_receipt_id"] == f"{'c' * 64}/2"
    tid, sid = ids(tool)
    for rec in (call, result):
        m = signed_meta(rec)
        assert (m["vernot.trace_id"], m["vernot.span_id"]) == (tid, sid)
    assert signed_meta(result)["in_reply_to"] == _decode(call, Vernot(ME, PEERS))["id"]
    assert len(cloud.sent) == 2 and all(b[0] == 0xB1 and tid.encode() not in b for b in cloud.sent)  # blind
    assert not any("Paris" in str(v) for v in a.values())  # no arguments on the span
    rep = verify_trail(trail.records, PEERS)
    assert rep.ok, rep.problems


def test_tool_error_is_signed_and_the_sdk_tells_the_model():
    requests = []
    trail = Trail(Vernot(ME, PEERS))

    def get_weather(city: str) -> str:
        """Current weather for a city."""
        raise RuntimeError("station offline")

    client(requests).models.generate_content(model=MODEL, contents="?",
                                             config=types.GenerateContentConfig(tools=vernot_gemini_tools([get_weather], trail)))
    assert "station offline" in requests[1]["contents"][-1]["parts"][0]["functionResponse"]["response"]["error"]
    res = trail.records[1]
    m = _decode(res, Vernot(ME, PEERS))
    body = json.loads(m["content"]) if isinstance(m["content"], str) else m["content"]
    assert body["isError"] is True and body["output"] == "RuntimeError: station offline"
    assert spans("execute_tool get_weather")[0].status.status_code.name == "ERROR"
    assert verify_trail(trail.records, PEERS).ok


def test_required_stamp_failure_stops_the_tool():
    RAN.clear()
    requests = []
    trail = Trail(Vernot(ME, PEERS), stamper=stamper(Cloud(fail=True)), stamp="required")
    client(requests).models.generate_content(model=MODEL, contents="?",
                                             config=types.GenerateContentConfig(tools=vernot_gemini_tools([get_weather], trail)))
    assert RAN == []  # the tool never ran
    assert "stamp_failed" in requests[1]["contents"][-1]["parts"][0]["functionResponse"]["response"]["error"]


async def test_async_client_runs_sync_and_async_tools_under_the_current_span():
    RAN.clear()
    requests, cloud = [], Cloud(delay=0.05)  # best effort: receipts land after the tool span ends
    trail = Trail(Vernot(ME, PEERS), stamper=stamper(cloud), stop_check=False)  # so the receipt lands after the tool span

    async def get_time(zone: str) -> str:
        """Local time in a zone."""
        return "10:00"

    calls = ({"name": "get_weather", "args": {"city": "Oslo"}}, {"name": "get_time", "args": {"zone": "CET"}})
    with trace.get_tracer("app").start_as_current_span("trip") as root:
        resp = await aclient(requests, calls=calls).models.generate_content(
            model=MODEL, contents="?", config=types.GenerateContentConfig(tools=vernot_gemini_tools([get_weather, get_time], trail)))
    assert resp.text == "Rain, 9 C." and RAN == ["Oslo"]
    trail.flush()
    assert [r["kind"] for r in trail.records] == ["tool_call", "tool_result"] * 2
    w, t = spans("execute_tool get_weather")[0], spans("execute_tool get_time")[0]
    for s in (w, t):
        assert s.parent.span_id == root.get_span_context().span_id  # sync tool ran in a thread, context kept
    assert signed_meta(trail.records[0])["vernot.span_id"] == ids(w)[1]
    assert signed_meta(trail.records[2])["vernot.span_id"] == ids(t)[1]
    receipts = spans("vernot.receipt")
    assert len(receipts) == 4
    assert {r.parent.span_id for r in receipts} == {w.context.span_id, t.context.span_id}
    parts = requests[1]["contents"][-1]["parts"]
    assert [p["functionResponse"]["response"]["result"] for p in parts][1] == "10:00"
    assert verify_trail(trail.records, PEERS).ok
    trail.close()


def test_full_stamps_are_refused_unless_allowed():
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://s", "k", post=Cloud(), blind=False))
    with pytest.raises(ValueError, match="trace_ids_need_blind"):
        vernot_gemini_tools([get_weather], trail)
    assert vernot_gemini_tools([get_weather], trail, allow_trace_ids_to_cloud=True)
    trail.close()


def test_other_tools_pass_through():
    trail = Trail(Vernot(ME, PEERS))
    search = types.Tool(google_search=types.GoogleSearch())
    out = vernot_gemini_tools([search, get_weather], trail)
    assert out[0] is search and out[1] is not get_weather and out[1].__wrapped__ is get_weather


def test_own_loop_keys_by_function_call_id():
    requests = []
    trail = Trail(Vernot(ME, PEERS), stamper=stamper(Cloud()), stamp="required")
    cfg = types.GenerateContentConfig(tools=[get_weather], automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True))
    c = client(requests, calls=({"id": "fc_1", "name": "get_weather", "args": {"city": "Rome"}},
                                {"id": "fc_2", "name": "book_flight", "args": {"to": "Rome"}}))
    with trace.get_tracer("app").start_as_current_span("loop") as root:
        resp = c.models.generate_content(model=MODEL, contents="?", config=cfg)
        parts = run_gemini_function_calls(resp, {"get_weather": get_weather}, trail)
        final = c.models.generate_content(model=MODEL, contents=[
            types.Content(role="user", parts=[types.Part(text="?")]), resp.candidates[0].content,
            types.Content(role="user", parts=parts)], config=cfg)
    assert final.text == "Rain, 9 C."
    sent = [p["functionResponse"] for p in requests[1]["contents"][-1]["parts"]]
    assert sent[0] == {"id": "fc_1", "name": "get_weather",
                       "response": {"result": {"city": "Rome", "temp": 9, "unit": "C", "conditions": "rain"}}}
    assert sent[1]["id"] == "fc_2" and "no handler for function book_flight" in sent[1]["response"]["error"]
    (span,) = spans("execute_tool get_weather")
    assert span.attributes["gen_ai.tool.call.id"] == "fc_1" and span.parent.span_id == root.get_span_context().span_id
    assert span.attributes["vernot.stamp_status"] == "stamped"
    m = signed_meta(trail.records[0])
    assert (m["vernot.gemini_call_id"], m["vernot.span_id"]) == ("fc_1", ids(span)[1])
    assert len(trail.records) == 4 and verify_trail(trail.records, PEERS).ok


def test_own_loop_raises_a_failed_required_stamp():
    RAN.clear()
    trail = Trail(Vernot(ME, PEERS), stamper=stamper(Cloud(fail=True)), stamp="required")
    with pytest.raises(VernotError, match="stamp_failed"):
        run_gemini_function_calls([types.FunctionCall(name="get_weather", args={"city": "Rome"})], [get_weather], trail)
    assert RAN == []


async def test_async_own_loop_without_otel(monkeypatch):
    monkeypatch.delenv("TRACEPARENT", raising=False)
    trail = Trail(Vernot(ME, PEERS))

    async def lookup(q: str) -> str:
        return f"found {q}"
    parts = await arun_gemini_function_calls([{"name": "lookup", "args": {"q": "x"}}], [lookup], trail, api=None)
    assert parts[0].function_response.response == {"result": "found x"}
    assert "vernot.trace_id" not in signed_meta(trail.records[0])
    assert verify_trail(trail.records, PEERS).ok


def test_with_google_genai_instrumentation_uses_its_tool_span():
    inst_mod = pytest.importorskip("opentelemetry.instrumentation.google_genai")
    inst = inst_mod.GoogleGenAiSdkInstrumentor()
    inst.instrument(tracer_provider=trace.get_tracer_provider())
    try:
        requests = []
        trail = Trail(Vernot(ME, PEERS), stamper=stamper(Cloud()), stamp="required")
        with trace.get_tracer("app").start_as_current_span("weather_question"):
            client(requests).models.generate_content(
                model=MODEL, contents="?",
                config=types.GenerateContentConfig(tools=vernot_gemini_tools([get_weather], trail)))
    finally:
        inst.uninstrument()
    (tool,) = spans("execute_tool get_weather")  # the instrumentation's span, no second one from VERNOT
    assert tool.instrumentation_scope.name != "vernot"
    assert tool.attributes["vernot.call_sha256"] == trail.records[0]["wire_sha256"]
    assert tool.attributes["vernot.result_receipt_id"].startswith("c" * 64 + "/")
    m = signed_meta(trail.records[0])
    assert (m["vernot.trace_id"], m["vernot.span_id"]) == ids(tool)
    assert spans("generate_content " + MODEL)


def test_span_false_signs_the_current_span(monkeypatch):
    trail = Trail(Vernot(ME, PEERS))
    with trace.get_tracer("app").start_as_current_span("job") as root:
        client([]).models.generate_content(
            model=MODEL, contents="?",
            config=types.GenerateContentConfig(tools=vernot_gemini_tools([get_weather], trail, span=False)))
    assert not spans("execute_tool get_weather")
    m = signed_meta(trail.records[0])
    assert (m["vernot.trace_id"], m["vernot.span_id"]) == ids(root)
    assert "vernot.call_sha256" not in spans("job")[0].attributes


def test_pydantic_parameters_are_signed_as_json():
    from pydantic import BaseModel

    class Place(BaseModel):
        city: str

    def forecast(place: Place, days: int = 1) -> str:
        """Forecast for a place."""
        return f"{place.city} x{days}"

    requests = []
    trail = Trail(Vernot(ME, PEERS))
    c = client(requests, calls=({"name": "forecast", "args": {"place": {"city": "Lima"}, "days": 2}},))
    c.models.generate_content(model=MODEL, contents="?",
                              config=types.GenerateContentConfig(tools=vernot_gemini_tools([forecast], trail)))
    assert requests[1]["contents"][-1]["parts"][0]["functionResponse"]["response"] == {"result": "Lima x2"}
    body = json.loads(_decode(trail.records[0], Vernot(ME, PEERS))["content"])
    assert body == {"name": "forecast", "arguments": {"place": {"city": "Lima"}, "days": 2}}
