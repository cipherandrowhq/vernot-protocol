# SPDX-License-Identifier: Apache-2.0
"""Signed acceptance (spec 12.12). Mirrors src/vernot/acceptance.ts.

The receiver of a message answers with a signed message of its own that binds the exact message
it accepted or rejected, by the SHA-256 of its wire. Stamp both and each company holds a record
neither one can change.

    reply = acceptance_message(env, verified.msg, verified.key_id, "accepted", type="deal_accept")
    env2 = vendor.sign(reply, to=sender_key_id)
    check_acceptance(verified_reply.msg, env, signer=sender_key_id, responder=partner_key_id, reply_signer=verified_reply.key_id)   # {"ok": True, "acceptance": {...}}
"""
from __future__ import annotations

import hashlib
import re
import time
from typing import Any, Callable, Optional

from .jcs import IJsonError, jcs, parse_ijson, utf16_len
from .message import iso_ms
from .sdk import fresh_id
from .trail import _wire_bytes

__all__ = ["ACCEPT_META_KEY", "acceptance_message", "check_acceptance", "parse_acceptance"]

ACCEPT_META_KEY = "vernot.accepts"
_HEX64 = re.compile(r"^[0-9a-f]{64}\Z")
_FIELDS = {"v", "wire_sha256", "signer", "message_id", "decision", "receipt"}


def parse_acceptance(v: Any) -> Optional[dict]:
    """The `vernot.accepts` value as a dict, or None when it is not well formed (JCS text only)."""
    if not isinstance(v, str):
        return None
    try:
        a = parse_ijson(v)
    except IJsonError:
        return None
    if not isinstance(a, dict) or any(k not in _FIELDS for k in a):
        return None
    if a.get("v") != 1 or isinstance(a.get("v"), bool):
        return None
    for k in ("wire_sha256", "signer"):
        if not isinstance(a.get(k), str) or not _HEX64.match(a[k]):
            return None
    if not isinstance(a.get("message_id"), str) or not 1 <= utf16_len(a["message_id"]) <= 128:
        return None
    if a.get("decision") not in ("accepted", "rejected"):
        return None
    if "receipt" in a and (not isinstance(a["receipt"], str) or not 1 <= utf16_len(a["receipt"]) <= 128):
        return None
    return a if jcs(a) == v else None


def acceptance_message(envelope: dict, msg: dict, key_id: str, decision: str, type: str = "agent_message",
                       content: Optional[str] = None, receipt: Optional[str] = None, id: Optional[str] = None,
                       now: Optional[Callable[[], int]] = None, metadata: Optional[dict] = None) -> dict:
    """The message to sign to accept or reject `msg` (verified, from `envelope`, signed by `key_id`)."""
    a: dict = {"v": 1, "wire_sha256": hashlib.sha256(_wire_bytes(envelope)).hexdigest(), "signer": key_id,
               "message_id": msg["id"], "decision": decision}
    if receipt is not None:
        a["receipt"] = receipt
    text = jcs(a)
    if parse_acceptance(text) is None:
        raise ValueError("acceptance_message: bad acceptance")
    return {"id": id or fresh_id("resp"), "type": type, "content": content if content is not None else f"{decision} {msg['id']}",
            "confidence": None, "metadata": {**(metadata or {}), "in_reply_to": msg["id"], ACCEPT_META_KEY: text},
            "timestamp": iso_ms(now() if now else int(time.time() * 1000)), "signature": ""}


def check_acceptance(reply: dict, original: dict, signer: Optional[str] = None, decision: Optional[str] = None,
                     responder: Optional[str] = None, reply_signer: Optional[str] = None) -> dict:
    """Whether a verified reply accepts (or rejects) exactly `original`. Verify both signatures first.

    Anyone who has seen the original can sign an acceptance of it, so to learn that a given party accepted,
    pass `responder` (that party's key) and `reply_signer` (the key verify() says signed the reply): they
    must be equal, and a responder with no reply_signer fails. Same as TS checkAcceptance.
    """
    a = parse_acceptance((reply.get("metadata") or {}).get(ACCEPT_META_KEY))
    if a is None:
        return {"ok": False, "reason": "acceptance_invalid"}
    try:
        wire = _wire_bytes(original)
    except Exception:
        return {"ok": False, "reason": "acceptance_mismatch", "detail": "unreadable original"}
    if a["wire_sha256"] != hashlib.sha256(wire).hexdigest():
        return {"ok": False, "reason": "acceptance_mismatch", "detail": "wire_sha256"}
    if signer is not None and a["signer"] != signer:
        return {"ok": False, "reason": "acceptance_mismatch", "detail": "signer"}
    if decision is not None and a["decision"] != decision:
        return {"ok": False, "reason": "acceptance_mismatch", "detail": "decision"}
    if responder is not None and reply_signer != responder:
        return {"ok": False, "reason": "acceptance_mismatch", "detail": "responder"}
    return {"ok": True, "acceptance": a}
