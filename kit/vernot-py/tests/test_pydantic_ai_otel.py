# SPDX-License-Identifier: Apache-2.0
"""VernotCapability with PydanticAI's OpenTelemetry spans: a real PydanticAI agent (TestModel and FunctionModel, no
network, no API spend) instrumented with the real OpenTelemetry SDK, and a mocked VERNOT Cloud."""
import json
import time

import pytest

pytest.importorskip("pydantic_ai")
pytest.importorskip("opentelemetry.sdk.trace")

from opentelemetry import trace  # noqa: E402
from opentelemetry.sdk.trace import TracerProvider  # noqa: E402
from opentelemetry.sdk.trace.export import SimpleSpanProcessor  # noqa: E402
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter  # noqa: E402
from pydantic_ai import Agent  # noqa: E402
from pydantic_ai.capabilities.instrumentation import Instrumentation  # noqa: E402
from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart, ToolReturnPart, RetryPromptPart  # noqa: E402
from pydantic_ai.models.function import FunctionModel  # noqa: E402
from pydantic_ai.models.instrumented import InstrumentationSettings  # noqa: E402
from pydantic_ai.models.test import TestModel  # noqa: E402

from vernot import Stamper, Vernot, create_identity, public_record  # noqa: E402
from vernot.pydantic_ai import VernotCapability  # noqa: E402
from vernot.trail import Trail, _decode, verify_trail  # noqa: E402

EXPORTER = InMemorySpanExporter()
if not isinstance(trace.get_tracer_provider(), TracerProvider):
    _p = TracerProvider()
    _p.add_span_processor(SimpleSpanProcessor(EXPORTER))
    trace.set_tracer_provider(_p)
else:
    trace.get_tracer_provider().add_span_processor(SimpleSpanProcessor(EXPORTER))
PROVIDER = trace.get_tracer_provider()

ME = create_identity()
PEERS = [public_record(ME)]


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    monkeypatch.delenv("TRACEPARENT", raising=False)
    EXPORTER.clear()


def spans(name=None):
    return [s for s in EXPORTER.get_finished_spans() if name is None or s.name == name]


def signed(rec):
    m = _decode(rec, Vernot(ME, PEERS))
    assert m is not None, "signature does not verify"
    return m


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


def stamper(cloud, **kw):
    return Stamper("https://cloud.test", "k", post=cloud, signer_public_key=ME.public_key, **kw)


def instrumented(cap, model=None, *, fail=False):
    a = Agent(model or TestModel(call_tools=["quote"]), retries=0, capabilities=[
        Instrumentation(settings=InstrumentationSettings(tracer_provider=PROVIDER)), cap])

    @a.tool_plain
    def quote(lane: str) -> str:
        if fail:
            raise ValueError("no rate")
        return f"{lane}: $215"

    return a


def vmeta(rec):
    """The signed vernot.* link metadata of a record (without the trail's own chain entry)."""
    return {k: v for k, v in signed(rec)["metadata"].items() if k != "vernot_trail"}


def ids(span):
    return format(span.context.trace_id, "032x"), format(span.context.span_id, "016x")


async def test_required_stamps_link_the_execute_tool_span_both_ways():
    cloud = Cloud()
    cap = VernotCapability(trail=Trail(Vernot(ME, PEERS), stamper=stamper(cloud), stamp="required"))
    with trace.get_tracer("app").start_as_current_span("question"):
        await instrumented(cap).run("Quote Chicago to Dallas")
    (tool,) = spans("execute_tool quote")
    call, result = cap.trail.records
    a = tool.attributes
    assert a["vernot.trail_id"] == cap.trail.trail_id
    assert a["vernot.call_sha256"] == call["wire_sha256"] and a["vernot.result_sha256"] == result["wire_sha256"]
    assert a["vernot.stamp_status"] == "stamped" and a["vernot.result_stamp_status"] == "stamped"
    assert a["vernot.receipt_id"] == f"{'c' * 64}/{call['stamp']['receipt']['attestation']['log_index']}"
    assert a["vernot.result_receipt_id"] == f"{'c' * 64}/{result['stamp']['receipt']['attestation']['log_index']}"
    tid, sid = ids(tool)
    for rec in (call, result):
        m = signed(rec)["metadata"]
        assert (m["vernot.trace_id"], m["vernot.span_id"]) == (tid, sid)
        assert m["vernot.tool_call_id"] == a["gen_ai.tool.call.id"]
    assert len(cloud.sent) == 2 and all(b[0] == 0xB1 and tid.encode() not in b for b in cloud.sent)  # blind
    assert verify_trail(cap.trail.records, PEERS).ok


async def test_best_effort_receipts_arrive_as_child_spans():
    cloud = Cloud(delay=0.05)
    cap = VernotCapability(trail=Trail(Vernot(ME, PEERS), stamper=stamper(cloud), stop_check=False))  # so the receipt lands after the tool span
    await instrumented(cap).run("go")
    cap.trail.flush()
    (tool,) = spans("execute_tool quote")
    assert "vernot.receipt_id" not in tool.attributes
    receipts = spans("vernot.receipt")
    assert sorted(r.attributes["vernot.record"] for r in receipts) == ["call", "result"]
    for r in receipts:
        assert r.context.trace_id == tool.context.trace_id and r.parent.span_id == tool.context.span_id
        assert r.attributes["vernot.wire_sha256"] in {x["wire_sha256"] for x in cap.trail.records}
    cap.trail.close()


def scripted(calls):
    """A FunctionModel that calls quote with tool call id call_42, then answers with what it got back."""
    def fn(messages, info):
        calls.append(messages)
        if len(calls) == 1:
            return ModelResponse(parts=[ToolCallPart("quote", {"lane": "CHI-DAL"}, tool_call_id="call_42")])
        return ModelResponse(parts=[TextPart("done")])
    return FunctionModel(fn)


async def test_function_model_tool_call_id_and_a_failing_tool():
    calls: list = []
    cap = VernotCapability(Vernot(ME, PEERS))
    with pytest.raises(ValueError, match="no rate"):
        await instrumented(cap, scripted(calls), fail=True).run("go")
    (tool,) = spans("execute_tool quote")
    assert tool.attributes["gen_ai.tool.call.id"] == "call_42"
    call, result = cap.trail.records
    assert json.loads(signed(result)["content"]) == {"output": "ValueError: no rate", "isError": True}
    tid, sid = ids(tool)
    assert vmeta(call) == {"vernot.trace_id": tid, "vernot.span_id": sid, "vernot.tool_call_id": "call_42"}
    assert tool.attributes["vernot.result_sha256"] == result["wire_sha256"]


async def test_function_model_success_returns_the_tool_output_to_the_model():
    calls: list = []
    cap = VernotCapability(Vernot(ME, PEERS))
    out = await instrumented(cap, scripted(calls)).run("go")
    assert out.output == "done"
    returned = [p for m in calls[1] for p in getattr(m, "parts", []) if isinstance(p, ToolReturnPart)]
    assert returned[0].content == "CHI-DAL: $215" and returned[0].tool_call_id == "call_42"
    assert json.loads(signed(cap.trail.records[1])["content"])["output"] == "CHI-DAL: $215"
    assert not [p for m in calls[1] for p in getattr(m, "parts", []) if isinstance(p, RetryPromptPart)]


async def test_full_stamps_keep_trace_ids_out_unless_allowed():
    for allow, has_ids in ((False, False), (True, True)):
        EXPORTER.clear()
        cap = VernotCapability(trail=Trail(Vernot(ME, PEERS), stamper=stamper(Cloud(), blind=False), stamp="required"),
                               allow_trace_ids_to_cloud=allow)
        await instrumented(cap).run("go")
        m = signed(cap.trail.records[0])["metadata"]
        assert ("vernot.trace_id" in m) is has_ids
        assert m["vernot.tool_call_id"]
        assert spans("execute_tool quote")[0].attributes["vernot.receipt_id"]


async def test_without_instrumentation_records_carry_the_tool_call_id_only():
    cap = VernotCapability(Vernot(ME, PEERS))
    a = Agent(scripted([]), capabilities=[cap])

    @a.tool_plain
    def quote(lane: str) -> str:
        return "x"

    await a.run("go")
    assert spans() == []
    assert vmeta(cap.trail.records[0]) == {"vernot.tool_call_id": "call_42"}


async def test_traceparent_env_is_used_when_no_span(monkeypatch):
    monkeypatch.setenv("TRACEPARENT", "00-" + "a" * 32 + "-" + "b" * 16 + "-01")
    cap = VernotCapability(Vernot(ME, PEERS))
    a = Agent(scripted([]), capabilities=[cap])

    @a.tool_plain
    def quote(lane: str) -> str:
        return "x"

    await a.run("go")
    assert signed(cap.trail.records[0])["metadata"]["vernot.trace_id"] == "a" * 32


async def test_api_none_turns_the_span_link_off():
    cap = VernotCapability(Vernot(ME, PEERS), api=None)
    await instrumented(cap, scripted([])).run("go")
    (tool,) = spans("execute_tool quote")
    assert not any(k.startswith("vernot.") for k in tool.attributes)
    assert vmeta(cap.trail.records[0]) == {"vernot.tool_call_id": "call_42"}


async def test_agent_instrument_setting_links_the_same_way():
    cap = VernotCapability(Vernot(ME, PEERS))
    a = Agent(scripted([]), capabilities=[cap])
    a.instrument = InstrumentationSettings(tracer_provider=PROVIDER)

    @a.tool_plain
    def quote(lane: str) -> str:
        return "x"

    await a.run("go")
    (tool,) = spans("execute_tool quote")
    tid, sid = ids(tool)
    assert vmeta(cap.trail.records[0]) == {"vernot.trace_id": tid, "vernot.span_id": sid, "vernot.tool_call_id": "call_42"}
    assert tool.attributes["vernot.call_sha256"] == cap.trail.records[0]["wire_sha256"]
