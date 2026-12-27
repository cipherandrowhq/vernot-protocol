# SPDX-License-Identifier: Apache-2.0
"""VernotStrandsHooks on a real Strands Agent: a scripted model (no network, no Bedrock), real tools, the real
hook registry and tool executors, the real OpenTelemetry SDK, and a fake VERNOT Cloud."""
import json
import time

import pytest

pytest.importorskip("strands")
pytest.importorskip("opentelemetry.sdk.trace")

from opentelemetry import trace  # noqa: E402
from opentelemetry.sdk.trace import TracerProvider  # noqa: E402
from opentelemetry.sdk.trace.export import SimpleSpanProcessor  # noqa: E402
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter  # noqa: E402
from strands import Agent, tool  # noqa: E402
from strands.models.model import Model  # noqa: E402
from strands.tools.executors import ConcurrentToolExecutor, SequentialToolExecutor  # noqa: E402

from vernot import Stamper, Vernot  # noqa: E402
from vernot.strands import BLOCKED_TEXT, VernotStrandsHooks  # noqa: E402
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


class Scripted(Model):
    """Plays fixed turns in Bedrock Converse stream shape: a list of (toolUseId, name, input) or a final text."""

    def __init__(self, turns):
        self.turns, self.seen = list(turns), []

    def update_config(self, **kw):
        pass

    def get_config(self):
        return {}

    def structured_output(self, *a, **kw):
        raise NotImplementedError

    async def stream(self, messages, tool_specs=None, system_prompt=None, **kw):
        self.seen.append(messages[-1])
        turn = self.turns.pop(0)
        yield {"messageStart": {"role": "assistant"}}
        if isinstance(turn, str):
            yield {"contentBlockDelta": {"delta": {"text": turn}}}
            yield {"contentBlockStop": {}}
            yield {"messageStop": {"stopReason": "end_turn"}}
            return
        for uid, name, inp in turn:
            yield {"contentBlockStart": {"start": {"toolUse": {"toolUseId": uid, "name": name}}}}
            yield {"contentBlockDelta": {"delta": {"toolUse": {"input": json.dumps(inp)}}}}
            yield {"contentBlockStop": {}}
        yield {"messageStop": {"stopReason": "tool_use"}}


CALLS = []


@tool
def quote(lane: str, miles: float) -> dict:
    """Price a freight lane."""
    CALLS.append((lane, miles))
    return {"price": f"${2.15 * miles:.2f}"}


@tool
def broken(lane: str) -> str:
    """Always fails."""
    raise RuntimeError("rate table offline")


def one_quote():
    return Scripted([[("tooluse_1", "quote", {"lane": "CHI-DAL", "miles": 100})], "CHI-DAL is $215.00"])


def tool_results(model):
    return [b["toolResult"] for m in model.seen for b in m["content"] if "toolResult" in b]


@pytest.fixture(autouse=True)
def _calls():
    CALLS.clear()


def test_trail_from_a_real_run():
    hooks = VernotStrandsHooks(json_v())
    agent = Agent(model=one_quote(), tools=[quote], hooks=[hooks], callback_handler=None, name="rates")
    assert str(agent("quote CHI-DAL")).strip() == "CHI-DAL is $215.00"
    assert CALLS == [("CHI-DAL", 100)]
    assert_ok(hooks.trail.records)
    k = by_kind(hooks.trail.records)
    assert k["tool_call"] == [{"name": "quote", "arguments": {"lane": "CHI-DAL", "miles": 100}}]
    assert k["tool_result"] == [{"output": [{"text": '{"price": "$215.00"}'}], "isError": False}]
    assert k["agent_output"] == [{"output": "CHI-DAL is $215.00", "agent": "rates"}]


def test_required_stamps_link_both_ways_with_the_execute_tool_span():
    cloud = Cloud()
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://cloud.test", "k", post=cloud, signer_public_key=ME.public_key),
                  stamp="required")
    hooks = VernotStrandsHooks(trail=trail)
    with trace.get_tracer("app").start_as_current_span("rate_question"):
        Agent(model=one_quote(), tools=[quote], hooks=[hooks], callback_handler=None)("quote CHI-DAL")

    (span,) = spans("execute_tool quote")
    call, result, _out = trail.records
    a = span.attributes
    assert a["gen_ai.tool.call.id"] == "tooluse_1"
    assert a["vernot.trail_id"] == trail.trail_id
    assert a["vernot.call_sha256"] == call["wire_sha256"] and a["vernot.result_sha256"] == result["wire_sha256"]
    assert a["vernot.receipt_id"] == f"{'c' * 64}/{call['stamp']['receipt']['attestation']['log_index']}"
    assert a["vernot.result_receipt_id"] == f"{'c' * 64}/{result['stamp']['receipt']['attestation']['log_index']}"
    tid, sid = format(span.context.trace_id, "032x"), format(span.context.span_id, "016x")
    for rec in (call, result):
        m = signed_meta(rec)
        assert (m["vernot.trace_id"], m["vernot.span_id"], m["vernot.tool_use_id"]) == (tid, sid, "tooluse_1")
    assert len(cloud.sent) == 3 and all(b[0] == 0xB1 and tid.encode() not in b for b in cloud.sent)  # blind
    assert not any(k.startswith("vernot.") and "output" in k for k in a)
    assert verify_trail(trail.records, PEERS).ok


def test_best_effort_receipts_arrive_as_child_spans():
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://cloud.test", "k", post=Cloud(delay=0.05),
                                                     signer_public_key=ME.public_key),
                  stop_check=False)  # so the receipt lands after the tool span
    hooks = VernotStrandsHooks(trail=trail, record_output=False)
    Agent(model=one_quote(), tools=[quote], hooks=[hooks], callback_handler=None)("quote")
    trail.flush()
    (span,) = spans("execute_tool quote")
    assert "vernot.receipt_id" not in span.attributes
    receipts = spans("vernot.receipt")
    assert sorted(r.attributes["vernot.record"] for r in receipts) == ["call", "result"]
    for r in receipts:
        assert r.context.trace_id == span.context.trace_id and r.parent.span_id == span.context.span_id
        assert r.attributes["vernot.receipt_id"].startswith("c" * 64 + "/")
    trail.close()


def test_required_stamp_failure_keeps_the_tool_from_running():
    hooks = VernotStrandsHooks(trail=Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"),
                               record_output=False)
    model = one_quote()
    Agent(model=model, tools=[quote], hooks=[hooks], callback_handler=None)("quote CHI-DAL")
    assert CALLS == []
    (res,) = tool_results(model)
    assert res["status"] == "error" and res["content"] == [{"text": BLOCKED_TEXT}]
    assert hooks.blocked and "stamp_failed" in hooks.blocked[0]
    assert spans("execute_tool quote")[0].attributes["vernot.stamp_status"] == "failed"


def test_a_failing_tool_is_signed_as_an_error():
    hooks = VernotStrandsHooks(json_v(), record_output=False)
    model = Scripted([[("tooluse_9", "broken", {"lane": "CHI-DAL"})], "no quote"])
    Agent(model=model, tools=[broken], hooks=[hooks], callback_handler=None)("quote")
    assert_ok(hooks.trail.records)
    (res,) = by_kind(hooks.trail.records)["tool_result"]
    assert res["isError"] is True and "rate table offline" in json.dumps(res["output"])


@pytest.mark.parametrize("executor", [ConcurrentToolExecutor, SequentialToolExecutor])
def test_two_tool_calls_in_one_turn_pair_by_tool_use_id(executor):
    hooks = VernotStrandsHooks(json_v(), record_output=False)
    model = Scripted([[("tu_a", "quote", {"lane": "CHI-DAL", "miles": 100}),
                       ("tu_b", "quote", {"lane": "LAX-PHX", "miles": 370})], "done"])
    Agent(model=model, tools=[quote], hooks=[hooks], callback_handler=None, tool_executor=executor())("q")
    assert sorted(CALLS) == [("CHI-DAL", 100), ("LAX-PHX", 370)]
    assert_ok(hooks.trail.records)
    by_id = {}
    for r in hooks.trail.records:
        m = _decode(r, json_v())
        by_id.setdefault(m["metadata"]["vernot.tool_use_id"], []).append(r["kind"])
    assert by_id == {"tu_a": ["tool_call", "tool_result"], "tu_b": ["tool_call", "tool_result"]}
    span_ids = {format(s.context.span_id, "016x") for s in spans("execute_tool quote")}
    signed = {_decode(r, json_v())["metadata"]["vernot.span_id"] for r in hooks.trail.records}
    assert len(span_ids) == 2 and signed == span_ids


def test_full_stamps_are_refused_unless_allowed():
    trail = Trail(Vernot(ME, PEERS), stamper=Stamper("https://s", "k", post=Cloud(), blind=False))
    with pytest.raises(ValueError, match="trace_ids_need_blind"):
        VernotStrandsHooks(trail=trail)
    assert VernotStrandsHooks(trail=trail, allow_trace_ids_to_cloud=True)
    trail.close()
