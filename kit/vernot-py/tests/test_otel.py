# SPDX-License-Identifier: Apache-2.0
"""OpenTelemetry link: trace ids in signed metadata, blind stamps keep them local, vernot.* on the span."""
import base64
import json
import sys

import pytest

from vernot import Vernot, create_identity, new_message, public_record
from vernot.otel import (emit_approval_hold_span, parse_traceparent, read_trace_context, record_stamp_on_span,
                         stamp_traced, trace_metadata)
from vernot.stamp import StampOutcome, Stamper

TRACE, SPAN = "4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7"
TP = f"00-{TRACE}-{SPAN}-01"
RECEIPT = {"attestation": {"log_id": "c" * 64, "log_index": 42, "message_sha256": "d" * 64}, "signature": "x"}


class FakeSpan:
    def __init__(self):
        self.attrs = {}

    def set_attribute(self, k, v):
        self.attrs[k] = v


def cloud(sent):
    def post(url, headers, body, timeout):
        sent.append(body)
        return 200, json.dumps({"stamped": True, "receipt": RECEIPT}).encode()
    return post


def test_parse_traceparent_valid_and_malformed():
    assert parse_traceparent(TP) == {"trace_id": TRACE, "span_id": SPAN, "trace_flags": 1, "sampled": True}
    assert parse_traceparent(f"00-{TRACE}-{SPAN}-00")["sampled"] is False
    for bad in ["", "garbage", f"00-{TRACE}-{SPAN}", f"00-{TRACE.upper()}-{SPAN}-01", f"ff-{TRACE}-{SPAN}-01",
                f"00-{'0' * 32}-{SPAN}-01", f"00-{TRACE}-{'0' * 16}-01", f"00-{TRACE}-{SPAN}-01-extra", 42, None]:
        assert parse_traceparent(bad) is None, bad
    assert parse_traceparent(f"01-{TRACE}-{SPAN}-01-more")["trace_id"] == TRACE


def test_without_opentelemetry_installed(monkeypatch):
    monkeypatch.setitem(sys.modules, "opentelemetry", None)  # import fails as if not installed
    t = read_trace_context(env={"TRACEPARENT": TP})
    assert (t.trace_id, t.span_id, t.source) == (TRACE, SPAN, "env")
    assert read_trace_context(traceparent="bad", env={"TRACEPARENT": "00-nope"}) is None
    assert read_trace_context(traceparent=TP, env={})
    assert record_stamp_on_span(StampOutcome("stamped", receipt=RECEIPT))["vernot.receipt_id"] == f"{'c' * 64}/42"
    emit_approval_hold_span(TP, {"vernot.approval_id": "a"})  # silent
    assert trace_metadata(None) == {}


def test_active_span_wins_when_otel_is_installed():
    trace = pytest.importorskip("opentelemetry.trace")

    class Recording(trace.NonRecordingSpan):
        def __init__(self, ctx):
            super().__init__(ctx)
            self.attrs = {}

        def set_attribute(self, k, v):
            self.attrs[k] = v

        def is_recording(self):
            return True

    sc = trace.SpanContext(int("a" * 32, 16), int("b" * 16, 16), is_remote=False, trace_flags=trace.TraceFlags(1))
    span = Recording(sc)
    with trace.use_span(span):
        t = read_trace_context(env={"TRACEPARENT": TP})
        record_stamp_on_span(StampOutcome("stamped", receipt=RECEIPT), decision="blocked")
    assert (t.trace_id, t.span_id, t.source, t.sampled) == ("a" * 32, "b" * 16, "otel", True)
    assert span.attrs["vernot.policy_decision"] == "blocked" and span.attrs["vernot.stamp_hash"] == "d" * 64
    assert read_trace_context(env={"TRACEPARENT": TP}).source == "env"  # no active span outside


def _signed():
    me, them = create_identity(), create_identity()
    peers = [public_record(me), public_record(them)]
    trace = read_trace_context(env={"TRACEPARENT": TP}, api=None)
    env = Vernot(me, peers).sign(new_message("tool_call", "refund 40", metadata=trace_metadata(trace)), them.key_id)
    return me, them, peers, trace, env


def test_ids_are_signed_blind_request_omits_them_and_span_is_tagged():
    me, them, peers, trace, env = _signed()
    r = Vernot(them, peers).verify(env, me.key_id)
    assert r.verified and r.msg["metadata"]["vernot.trace_id"] == TRACE and r.msg["metadata"]["vernot.span_id"] == SPAN
    sent = []
    st = Stamper("https://cloud.test", "k", post=cloud(sent), signer_public_key=me.public_key)
    span = FakeSpan()
    out = stamp_traced(st, env, trace=trace, span=span, decision="allowed", verify_url="https://vernot.dev/r/#a.b")
    assert out.status == "stamped" and sent[0][0] == 0xB1
    assert TRACE.encode() not in sent[0] and SPAN.encode() not in sent[0]
    assert span.attrs == {"vernot.stamp_status": "stamped", "vernot.receipt_id": f"{'c' * 64}/42", "vernot.stamp_hash": "d" * 64,
                          "vernot.policy_decision": "allowed", "vernot.verify_url": "https://vernot.dev/r/#a.b"}


def test_full_stamp_of_traced_message_needs_opt_in():
    me, _, _, trace, env = _signed()
    sent = []
    st = Stamper("https://cloud.test", "k", post=cloud(sent), blind=False)
    with pytest.raises(ValueError, match="trace_ids_need_blind"):
        stamp_traced(st, env, trace=trace, api=None)
    assert sent == []
    assert stamp_traced(st, env, trace=trace, api=None, allow_trace_ids_to_cloud=True).status == "stamped"
    with pytest.raises(ValueError, match="trace_ids_need_blind"):
        stamp_traced(st, env, trace=None, api=None)  # the message itself carries the ids


def test_full_stamp_refuses_a_message_that_carries_ids_without_trace_arg():
    me, them, peers, trace, env = _signed()
    sent = []
    st = Stamper("https://cloud.test", "k", post=cloud(sent), blind=False)
    wire = base64.urlsafe_b64decode(env["wire"] + "=" * (-len(env["wire"]) % 4))
    for signed in (env, env["wire"], wire):
        with pytest.raises(ValueError, match="trace_ids_need_blind"):
            stamp_traced(st, signed, api=None)
    sj = Vernot(me, peers, format="json").sign(new_message("tool_call", "x", metadata={"vernot.span_id": SPAN}), them.key_id)
    with pytest.raises(ValueError, match="trace_ids_need_blind"):
        stamp_traced(st, sj, api=None)
    from vernot.batch_stream import Signer, sign_batch
    meta = trace_metadata(trace)
    nb = sign_batch([(new_message("agent_output", "a", metadata=meta), them.key_id),
                     (new_message("agent_output", "b", metadata=meta), them.key_id)], Signer("ML-DSA-44", me.secret_key, me.public_key))
    hi = create_identity(alg="ML-DSA-65")
    nq5 = Vernot(hi, peers + [public_record(hi)]).sign(new_message("tool_call", "x", metadata=meta), them.key_id)
    for signed in (nb[1], nq5):
        with pytest.raises(ValueError, match="trace_ids_need_blind"):
            stamp_traced(st, signed, api=None)
    assert sent == []
    plain = Vernot(me, peers).sign(new_message("tool_call", "refund 40"), them.key_id)
    assert stamp_traced(st, plain, api=None).status == "stamped"
    assert stamp_traced(st, env, api=None, allow_trace_ids_to_cloud=True).status == "stamped"


def test_pending_stamp_has_no_receipt_attributes():
    span = FakeSpan()
    attrs = record_stamp_on_span(StampOutcome("pending", id="x", reason="network"), span=span, decision="held")
    assert attrs == span.attrs == {"vernot.stamp_status": "pending", "vernot.policy_decision": "held"}


def test_hold_span_under_traceparent():
    trace = pytest.importorskip("opentelemetry.trace")
    started = []

    class Tracer:
        def start_span(self, name, context=None, attributes=None):
            parent = trace.get_current_span(context).get_span_context()
            started.append((name, parent, attributes))
            return trace.NonRecordingSpan(parent)

    class Api:
        def __getattr__(self, k):
            return getattr(trace, k)

        def get_tracer(self, name):
            return Tracer()

    emit_approval_hold_span(TP, {"vernot.approval_id": "apv_1"}, api=Api())
    name, parent, attrs = started[0]
    assert name == "vernot.approval_hold" and format(parent.trace_id, "032x") == TRACE and format(parent.span_id, "016x") == SPAN
    assert parent.is_remote and attrs == {"vernot.policy_decision": "held", "vernot.approval_id": "apv_1"}
    emit_approval_hold_span("bad", {}, api=Api())
    assert not started[1][1].is_valid  # no parent: a root context
    emit_approval_hold_span(TP, {})  # real API, no provider: no-op, no error
