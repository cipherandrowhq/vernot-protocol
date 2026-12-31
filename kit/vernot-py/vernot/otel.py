# SPDX-License-Identifier: Apache-2.0
"""Link VERNOT receipts with OpenTelemetry traces. Optional: nothing here needs opentelemetry installed.

    from vernot.otel import read_trace_context, trace_metadata, stamp_traced

    trace = read_trace_context()                              # active span, else TRACEPARENT
    msg = new_message("tool_call", body, metadata=trace_metadata(trace))
    env = v.sign(msg, peer)
    stamp_traced(stamper, env, trace=trace, signer_public_key=me.public_key, decision="allowed")

The trace and span ids go inside the signed metadata, so an auditor can map a receipt to engineering logs.
Blind stamps (the default) send VERNOT Cloud only mu and the signature, so the ids stay local.
stamp_traced refuses a full (blind=False) stamp of a message that carries them unless
allow_trace_ids_to_cloud=True. After stamping it sets vernot.* attributes on the active span.

Sources, in order: the active OTel span (when opentelemetry-api is installed and a span is recording),
an explicit traceparent (an incoming header), then the TRACEPARENT environment variable. Claude Code sets
TRACEPARENT for Bash and PowerShell commands when its tracing is on, and the Agent SDK passes it to the
CLI it starts (code.claude.com/docs/en/agent-sdk/observability).
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import Any, Mapping, Optional

from .stamp import StampOutcome, Stamper

__all__ = ["TRACE_ID_META_KEY", "SPAN_ID_META_KEY", "TraceContext", "parse_traceparent", "read_trace_context",
           "trace_metadata", "receipt_facts", "record_stamp_on_span", "stamp_traced", "emit_approval_hold_span"]

TRACE_ID_META_KEY = "vernot.trace_id"
SPAN_ID_META_KEY = "vernot.span_id"

_TP = re.compile(r"^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$")
_Z32, _Z16 = "0" * 32, "0" * 16


@dataclass(frozen=True)
class TraceContext:
    trace_id: str  # 32 lowercase hex
    span_id: str   # 16 lowercase hex: the span active when the message was made
    sampled: bool
    source: str    # otel | traceparent | env


def parse_traceparent(value: Any) -> Optional[dict]:
    """Parses a W3C traceparent (www.w3.org/TR/trace-context). None when it is missing or malformed."""
    if not isinstance(value, str) or len(value) > 512:
        return None
    m = _TP.match(value.strip())
    if not m:
        return None
    version, trace_id, span_id, flags, rest = m.groups()
    if version == "ff" or (version == "00" and rest is not None):
        return None
    if trace_id == _Z32 or span_id == _Z16:
        return None
    f = int(flags, 16)
    return {"trace_id": trace_id, "span_id": span_id, "trace_flags": f, "sampled": bool(f & 1)}


def _otel_trace() -> Any:
    """opentelemetry.trace when installed, else None."""
    try:
        from opentelemetry import trace  # type: ignore[import-not-found]
        return trace
    except Exception:
        return None


def _active_span(api: Any) -> Any:
    try:
        span = api.get_current_span() if api is not None else None
        ctx = span.get_span_context() if span is not None else None
        return span if ctx is not None and ctx.is_valid else None
    except Exception:
        return None


_UNSET: Any = object()


def read_trace_context(traceparent: Optional[str] = None, env: Optional[Mapping[str, str]] = None,
                       api: Any = _UNSET) -> Optional[TraceContext]:
    """The trace to link a message to, or None. traceparent: an incoming header value; env replaces
    os.environ; api=None skips OTel (default: opentelemetry.trace when installed)."""
    api = _otel_trace() if api is _UNSET else api
    span = _active_span(api)
    if span is not None:
        c = span.get_span_context()
        return TraceContext(format(c.trace_id, "032x"), format(c.span_id, "016x"), bool(int(c.trace_flags) & 1), "otel")
    h = parse_traceparent(traceparent)
    if h:
        return TraceContext(h["trace_id"], h["span_id"], h["sampled"], "traceparent")
    e = parse_traceparent((os.environ if env is None else env).get("TRACEPARENT"))
    if e:
        return TraceContext(e["trace_id"], e["span_id"], e["sampled"], "env")
    return None


def trace_metadata(t: Optional[TraceContext]) -> dict[str, str]:
    """Signed metadata entries for a trace, or {} for None."""
    return {TRACE_ID_META_KEY: t.trace_id, SPAN_ID_META_KEY: t.span_id} if t else {}


def receipt_facts(receipt: Any) -> dict[str, str]:
    """{"receipt_id": "<log_id>/<log_index>", "stamp_hash": message_sha256} from a receipt, where present."""
    a = receipt.get("attestation") if isinstance(receipt, dict) else None
    out: dict[str, str] = {}
    if isinstance(a, dict):
        if isinstance(a.get("log_id"), str) and isinstance(a.get("log_index"), int) and not isinstance(a.get("log_index"), bool):
            out["receipt_id"] = f"{a['log_id']}/{a['log_index']}"
        if isinstance(a.get("message_sha256"), str):
            out["stamp_hash"] = a["message_sha256"]
    return out


def record_stamp_on_span(outcome: StampOutcome, *, span: Any = None, api: Any = _UNSET,
                         decision: Optional[str] = None, verify_url: Optional[str] = None) -> dict[str, str]:
    """Sets vernot.* attributes for a stamp on the active span (or span) and returns them.
    vernot.receipt_id and vernot.stamp_hash only when a receipt came back; vernot.policy_decision
    (allowed, held, blocked) and vernot.verify_url only when given."""
    attrs = {"vernot.stamp_status": outcome.status}
    if outcome.status == "stamped":
        f = receipt_facts(outcome.receipt)
        if "receipt_id" in f:
            attrs["vernot.receipt_id"] = f["receipt_id"]
        if "stamp_hash" in f:
            attrs["vernot.stamp_hash"] = f["stamp_hash"]
    if decision:
        attrs["vernot.policy_decision"] = decision
    if verify_url:
        attrs["vernot.verify_url"] = verify_url
    if span is None:
        span = _active_span(_otel_trace() if api is _UNSET else api)
    if span is not None:
        try:
            for k, v in attrs.items():
                span.set_attribute(k, v)
        except Exception:
            pass  # never break the caller
    return attrs


def _signed_metadata(signed: Any) -> Optional[dict]:
    """The signed metadata of an SJ1 envelope or an NQ/NB wire (bytes, base64url or envelope), else None."""
    from .batch_stream import BYTE_ALG, HDR, NB, SIG_SIZE as NB_SIG_SIZE
    from .n import decode_body
    from .stamp import _wire_bytes
    from .verify import FORMAT_NAME, SIG_SIZE, is_sj
    if is_sj(signed):
        m = signed.get("message")
        return m.get("metadata") if isinstance(m, dict) else None
    try:
        w = _wire_bytes(signed)
    except TypeError:
        return None
    try:
        if w and w[0] == NB and len(w) >= HDR and w[1] in BYTE_ALG:
            return decode_body(bytes([NB]) + w[HDR + 32 * w[2] + NB_SIG_SIZE[BYTE_ALG[w[1]]]:])["metadata"]
        if w and FORMAT_NAME.get(w[0], "BQE") != "BQE":
            end = len(w) - SIG_SIZE[w[0]] - (32 if FORMAT_NAME[w[0]] == "NQ" else 64)
            return decode_body(w, end)["metadata"]
    except Exception:
        return None
    return None


def _carries_trace_ids(signed: Any) -> bool:
    m = _signed_metadata(signed)
    return isinstance(m, dict) and (TRACE_ID_META_KEY in m or SPAN_ID_META_KEY in m)


def stamp_traced(stamper: Stamper, signed: Any, *, trace: Optional[TraceContext] = None, blind: Optional[bool] = None,
                 signer_public_key: Optional[bytes] = None, allow_trace_ids_to_cloud: bool = False,
                 decision: Optional[str] = None, verify_url: Optional[str] = None, span: Any = None,
                 api: Any = _UNSET) -> StampOutcome:
    """Stamps a signed message, then records the receipt on the span. See the module docstring."""
    b = stamper.blind if blind is None else blind
    if not b and not allow_trace_ids_to_cloud and (trace is not None or _carries_trace_ids(signed)):
        raise ValueError("trace_ids_need_blind: a full stamp would send the trace and span ids to VERNOT Cloud; "
                         "stamp blind or pass allow_trace_ids_to_cloud=True")
    # Nothing adds a receipt to a span that has ended, so it is asked for even right after a call that got no answer.
    now = {"even_if_down": True} if isinstance(stamper, Stamper) else {}
    out = stamper.stamp(signed, blind=b, signer_public_key=signer_public_key, **now)
    record_stamp_on_span(out, span=span, api=api, decision=decision, verify_url=verify_url)
    return out


def emit_approval_hold_span(traceparent: Optional[str], attrs: Mapping[str, Any], api: Any = _UNSET) -> None:
    """A finished child span vernot.approval_hold under traceparent (else the current context), when a call is held.
    Does nothing without OTel or a tracer provider. Never raises."""
    try:
        api = _otel_trace() if api is _UNSET else api
        if api is None:
            return
        p = parse_traceparent(traceparent)
        ctx = None
        if p:
            sc = api.SpanContext(int(p["trace_id"], 16), int(p["span_id"], 16), is_remote=True,
                                 trace_flags=api.TraceFlags(p["trace_flags"]))
            ctx = api.set_span_in_context(api.NonRecordingSpan(sc))
        span = api.get_tracer("vernot").start_span("vernot.approval_hold", context=ctx,
                                                   attributes={"vernot.policy_decision": "held", **dict(attrs)})
        span.end()
    except Exception:
        pass
