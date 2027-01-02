# SPDX-License-Identifier: Apache-2.0
"""x402 `request-receipt` extension (docs/spec/x402/extension-request-receipt.md), HTTP transport.
Port of src/vernot/x402RequestReceipt.ts: the same messages, so either side can be either language.

The client signs what it asks for, bound to one payment authorization. The server signs what it
delivered, bound to that request and the settlement. Both ride in the x402 `extensions` map as
the spec 6.3 JSON envelope.

    # server: offer it in PaymentRequired.extensions
    declared = declare_request_receipt(key_id=server.key_id, formats=["NQ2"], required=True)[EXT_KEY]
    # client: sign the request, bound to this payment
    msg = request_message(req, payment, fresh_id("req"))
    payment = attach_request(payment, declared, client_v.sign(msg, declared["info"]["keyId"]))
    # server: verify, then bind; after settling, sign the response
    r = server_v.verify(request_envelope(payment), any_sender=True); ok, request_id = bind_request(payment, req, r.msg, r.format)
    settlement = attach_response(settlement, server_v.sign(response_message(res, settlement, request_id, fresh_id("res")), r.key_id))
    # client: verify the response and bind it to what it asked and paid for
    r = client_v.verify(response_envelope(settlement), from_=server_key_id); bind_response(settlement, res, r.msg, request_id, r.key_id, [server_key_id])
"""
from __future__ import annotations

import base64
import hashlib
import json
from dataclasses import dataclass
from typing import Any, Mapping, Optional, Sequence

from .jcs import jcs
from .message import VernotJ, now_iso
from .verify import from_envelope

__all__ = [
    "EXT_KEY", "EXT_VERSION", "DECLARATION_SCHEMA", "HttpRequestFacts", "HttpResponseFacts", "declare_request_receipt",
    "request_content", "payment_binding", "request_message", "attach_request", "request_envelope", "echo_matches",
    "bind_request", "response_content", "response_message", "attach_response", "response_envelope", "bind_response",
    "to_header", "from_header",
]

EXT_KEY = "request-receipt"
EXT_VERSION = 1
FORMATS = ("NQ2", "NQ3", "BQE")

_HEX64 = "^[0-9a-f]{64}$"
_ENVELOPE_SCHEMA = {
    "type": "object",
    "properties": {
        "vernot": {"const": 1},
        "format": {"enum": list(FORMATS)},
        "key_id": {"type": "string", "pattern": _HEX64},
        "wire": {"type": "string", "pattern": "^[A-Za-z0-9_-]+$"},
    },
    "required": ["vernot", "format", "key_id", "wire"],
}
DECLARATION_SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {
        "version": {"const": 1},
        "keyId": {"type": "string", "pattern": _HEX64},
        "encKeyId": {"type": "string", "pattern": _HEX64},
        "formats": {"type": "array", "items": {"enum": list(FORMATS)}, "minItems": 1},
        "required": {"type": "boolean"},
        "log": {"type": "string", "pattern": "^[^\\s]+$"},
        "request": _ENVELOPE_SCHEMA,
    },
    "required": ["version", "keyId", "formats", "required"],
    "if": {"properties": {"formats": {"contains": {"const": "BQE"}}}},
    "then": {"required": ["encKeyId"]},
    "else": {"not": {"required": ["encKeyId"]}},
}


@dataclass
class HttpRequestFacts:
    """The HTTP request the payment is for, as the server will see it."""
    method: str
    url: str
    body: Optional[bytes] = None


@dataclass
class HttpResponseFacts:
    status: int
    body: Optional[bytes] = None


def _sha_hex(b: bytes | str) -> str:
    return hashlib.sha256(b.encode("utf-8") if isinstance(b, str) else b).hexdigest()


def _body_facts(body: Optional[bytes]) -> Optional[dict[str, Any]]:
    return {"sha256": _sha_hex(body), "size": len(body)} if body else None


# ─── Declaration (PaymentRequired.extensions) ───────────────────────────────


def declare_request_receipt(key_id: str, formats: Sequence[str], required: bool, enc_key_id: Optional[str] = None,
                            log: Optional[str] = None) -> dict[str, dict[str, Any]]:
    """The extensions entry a server puts in PaymentRequired. key_id signs responses; enc_key_id
    (the X-Wing key) is given exactly when BQE is offered."""
    if ("BQE" in formats) != (enc_key_id is not None):
        raise ValueError("invalid_message: encKeyId must be present exactly when BQE is declared")
    if enc_key_id is not None and enc_key_id == key_id:
        raise ValueError("invalid_message: encKeyId must be an X-Wing key, not the signing key")
    if any(f not in FORMATS for f in formats) or not formats:
        raise ValueError("invalid_message: formats must be NQ2, NQ3 or BQE")
    info: dict[str, Any] = {"version": EXT_VERSION, "keyId": key_id, "formats": list(formats), "required": bool(required)}
    if enc_key_id is not None:
        info["encKeyId"] = enc_key_id
    if log is not None:
        info["log"] = log
    return {EXT_KEY: {"info": info, "schema": DECLARATION_SCHEMA}}


# ─── Request (PaymentPayload.extensions) ────────────────────────────────────


def request_content(req: HttpRequestFacts) -> str:
    return jcs({"method": req.method.upper(), "url": req.url, "body": _body_facts(req.body)})


def payment_binding(payment: Mapping[str, Any]) -> dict[str, str]:
    """Signed metadata that ties the request to one payment authorization."""
    return {"x402_accepted": _sha_hex(jcs(payment["accepted"])), "x402_payload": _sha_hex(jcs(payment["payload"]))}


def request_message(req: HttpRequestFacts, payment: Mapping[str, Any], vid: str, timestamp: Optional[str] = None) -> VernotJ:
    """The message a client signs (NQ2 to the declared keyId), then attach_request."""
    return {"id": vid, "type": "task_request", "content": request_content(req), "confidence": None,
            "metadata": payment_binding(payment), "timestamp": timestamp or now_iso(), "signature": ""}


def attach_request(payment: Mapping[str, Any], declared: Mapping[str, Any], envelope: Mapping[str, Any]) -> dict[str, Any]:
    """Echoes the server's declaration unchanged and appends the signed request (a spec 6.3 envelope)."""
    fmt = envelope.get("format")
    if fmt not in declared["info"]["formats"]:
        raise ValueError("format_not_allowed")
    if fmt == "BQE" and not declared["info"].get("encKeyId"):
        raise ValueError("invalid_message: BQE needs a declared encKeyId")
    from_envelope(envelope)  # refuses a malformed envelope before it is sent
    ext = {**(payment.get("extensions") or {}),
           EXT_KEY: {"info": {**declared["info"], "request": dict(envelope)}, "schema": declared["schema"]}}
    return {**payment, "extensions": ext}


def _info(holder: Mapping[str, Any]) -> Optional[Mapping[str, Any]]:
    """`extensions[EXT_KEY].info`, or None when any part of that path is missing or not an object."""
    x: Any = holder
    for k in ("extensions", EXT_KEY, "info"):
        x = x.get(k) if isinstance(x, Mapping) else None
    return x if isinstance(x, Mapping) else None


def request_envelope(payment: Mapping[str, Any]) -> Optional[dict[str, Any]]:
    req = (_info(payment) or {}).get("request")
    return req if isinstance(req, dict) else None


def echo_matches(payment: Mapping[str, Any], declared: Mapping[str, Any]) -> bool:
    """Server side: the client echoed the declaration unchanged and only appended `request`."""
    info = _info(payment)
    if info is None:
        return False
    rest = {k: v for k, v in info.items() if k != "request"}
    try:
        return jcs(rest) == jcs(declared["info"])
    except (ValueError, TypeError, RecursionError):  # not a value canonical JSON can hold
        return False


def bind_request(payment: Mapping[str, Any], req: HttpRequestFacts, verified: VernotJ, fmt: Optional[str]) -> tuple[bool, str]:
    """After the wire verified (addressed to this server): (True, request id) when it signs this HTTP
    request and this payment authorization, else (False, "binding_mismatch" | "invalid_message")."""
    info = _info(payment)
    formats = info.get("formats") if info else None
    if not isinstance(formats, list) or fmt not in formats:
        return False, "invalid_message"
    if verified.get("type") != "task_request" or verified.get("content") != request_content(req):
        return False, "binding_mismatch"
    try:
        want = payment_binding(payment)
    except (KeyError, ValueError, TypeError, RecursionError):  # missing, or something canonical JSON can't hold
        return False, "binding_mismatch"
    md = verified.get("metadata") or {}
    if md.get("x402_accepted") != want["x402_accepted"] or md.get("x402_payload") != want["x402_payload"]:
        return False, "binding_mismatch"
    return True, verified["id"]


# ─── Response (SettlementResponse.extensions) ───────────────────────────────


def response_content(res: HttpResponseFacts, settlement: Mapping[str, Any]) -> str:
    return jcs({"status": res.status, "body": _body_facts(res.body), "success": settlement["success"],
                "network": settlement["network"], "transaction": settlement["transaction"], "payer": settlement.get("payer")})


def response_message(res: HttpResponseFacts, settlement: Mapping[str, Any], request_id: str, vid: str,
                     timestamp: Optional[str] = None) -> VernotJ:
    """The message a server signs after the handler ran and the payment settled. Sign it NQ2 to the client's key."""
    return {"id": vid, "type": "task_result", "content": response_content(res, settlement), "confidence": None,
            "metadata": {"in_reply_to": request_id}, "timestamp": timestamp or now_iso(), "signature": ""}


def attach_response(settlement: Mapping[str, Any], envelope: Mapping[str, Any]) -> dict[str, Any]:
    from_envelope(envelope)
    return {**settlement, "extensions": {**(settlement.get("extensions") or {}), EXT_KEY: {"info": {"response": dict(envelope)}}}}


def response_envelope(settlement: Mapping[str, Any]) -> Optional[dict[str, Any]]:
    r = (_info(settlement) or {}).get("response")
    return r if isinstance(r, dict) else None


def bind_response(settlement: Mapping[str, Any], res: HttpResponseFacts, verified: VernotJ, request_id: str,
                  signer_key_id: str, expected_key_ids: Sequence[str]) -> bool:
    """After the wire verified: it answers our request with these bytes and this settlement, and it
    was signed by the server we paid (expected_key_ids is normally [declared keyId])."""
    return (bool(signer_key_id) and signer_key_id in expected_key_ids
            and verified.get("type") == "task_result"
            and (verified.get("metadata") or {}).get("in_reply_to") == request_id
            and verified.get("content") == response_content(res, settlement))


# ─── Headers ────────────────────────────────────────────────────────────────


def to_header(o: Any) -> str:
    """x402 HTTP carries these objects base64-encoded in a header."""
    return base64.b64encode(json.dumps(o, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).decode("ascii")


def from_header(h: str) -> Any:
    return json.loads(base64.b64decode(h, validate=True).decode("utf-8"))
