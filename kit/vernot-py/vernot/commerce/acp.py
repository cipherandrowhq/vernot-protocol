# SPDX-License-Identifier: Apache-2.0
"""ACP (Agentic Commerce Protocol) binding. Mirrors src/vernot/commerce/acp.ts.

ACP signs requests with a detached `Signature` header "over canonical JSON" plus a `Timestamp`, algorithm
advertised out of band (Ed25519, ES256). This binding verifies the header under a stated reading (JCS,
RFC 8785, of the request body) and records the request as commerce evidence.
"""
from __future__ import annotations

import time
from typing import Any, Callable, Optional, Union

from ..jcs import jcs
from ..message import parse_ts
from .evidence import VERNOT_DOMAIN, id_ref, reverse_domain
from .jose import QUANTUM_VULNERABLE, from_b64url, jwk_thumbprint, sha256b64, verify_jose

__all__ = ["ACP_EXTENSION", "verify_acp_request", "acp_evidence"]

ACP_EXTENSION = {"name": f"{reverse_domain()}.commerce.evidence", "extends": ["$.CheckoutSession.vernot"],
                 "schema": f"https://{VERNOT_DOMAIN}/acp/schemas/commerce_evidence.json",
                 "spec": f"https://{VERNOT_DOMAIN}/acp/commerce-evidence"}

SigningInput = Union[str, Callable[[Any, Optional[str]], bytes]]


def _header(h: dict, name: str) -> Optional[str]:
    for k, v in h.items():
        if k.lower() == name.lower():
            return v
    return None


def _parse_time_ms(ts: str) -> Optional[float]:
    try:
        return float(parse_ts(ts))
    except Exception:  # noqa: BLE001
        pass
    from datetime import datetime
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp() * 1000
    except ValueError:
        return None


def verify_acp_request(headers: dict, body: Any, key: dict, alg: str, allowed: Any, signing_input: SigningInput = "jcs",
                       max_skew: int = 300, require_timestamp: bool = True, now_ms: Optional[int] = None) -> dict:
    """Verifies ACP's Signature header with the client's key under the merchant's algorithm policy. Returns
    {"ok": True, "alg", "jkt", "quantum_safe", "timestamp"} or {"ok": False, "reason"}."""
    sig = _header(headers, "Signature")
    if not sig:
        return {"ok": False, "reason": "signature_missing"}
    ts = _header(headers, "Timestamp")
    if require_timestamp:
        if not ts:
            return {"ok": False, "reason": "timestamp_missing"}
        t = _parse_time_ms(ts)
        if t is None:
            return {"ok": False, "reason": "invalid_message"}
        if abs((now_ms if now_ms is not None else time.time() * 1000) - t) > max_skew * 1000:
            return {"ok": False, "reason": "stale"}
    if alg not in allowed:
        return {"ok": False, "reason": "alg_not_allowed"}
    try:
        data = jcs(body).encode("utf-8") if signing_input == "jcs" else signing_input(body, ts)  # type: ignore[operator]
        s = from_b64url(sig)
    except Exception:  # noqa: BLE001
        return {"ok": False, "reason": "invalid_message"}
    if not verify_jose(alg, key, data, s):
        return {"ok": False, "reason": "bad_signature"}
    return {"ok": True, "alg": alg, "jkt": jwk_thumbprint(key), "quantum_safe": alg not in QUANTUM_VULNERABLE, "timestamp": ts}


def acp_evidence(artifact: str, merchant: str, api_version: str, body: Any, verdict: Optional[dict] = None,
                 session_id: Optional[str] = None, token_id: Optional[str] = None, outcome: Optional[str] = None,
                 role: Optional[str] = None) -> dict:
    """Evidence for a verified ACP request or response (`artifact`: checkout_create, checkout_update,
    checkout_complete, delegate_payment, delegate_payment_response)."""
    b = body if isinstance(body, dict) else {}
    allowance = b.get("allowance") if isinstance(b.get("allowance"), dict) else {}
    session = session_id or (allowance.get("checkout_session_id") if isinstance(allowance.get("checkout_session_id"), str) else None)
    pd = b.get("payment_data") if isinstance(b.get("payment_data"), dict) else {}
    token = token_id
    if token is None and artifact == "delegate_payment_response" and isinstance(b.get("id"), str):
        token = b["id"]
    if token is None and artifact == "checkout_complete":
        # 2026-04-17 carries the token in instrument.credential; older releases had it directly on payment_data.
        instrument = pd.get("instrument") if isinstance(pd.get("instrument"), dict) else {}
        credential = instrument.get("credential") if isinstance(instrument.get("credential"), dict) else {}
        paid = credential.get("token") if credential.get("token") is not None else pd.get("token")
        token = paid if isinstance(paid, str) else None
    links = {}
    if session:
        links["session_ref"] = id_ref(f"acp:{merchant}:checkout_session", session)
    if token:
        links["payment_ref"] = id_ref(f"acp:{merchant}:payment_token", token)
    sigs = [{"role": role or "agent", "alg": verdict["alg"], "jkt": verdict["jkt"], "kid": None, "result": "pass",
             "quantum_safe": verdict["quantum_safe"]}] if verdict else []
    return {"v": 1, "protocol": "acp", "protocol_version": api_version, "artifact": artifact,
            "digest": sha256b64(jcs(body if body is not None else {})), "signatures": sigs, "links": links, "outcome": outcome}
