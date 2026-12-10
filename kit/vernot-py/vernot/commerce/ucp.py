# SPDX-License-Identifier: Apache-2.0
"""UCP (Universal Commerce Protocol) binding, as the vendor capability `dev.vernot.commerce.evidence` extending
`dev.ucp.shopping.checkout`. Mirrors src/vernot/commerce/ucp.ts.

What it adds to a checkout response, beside AP2's `ap2.merchant_authorization` (ES256 detached JWS over JCS of
the checkout without `ap2`):
  vernot.cosignature  a VERNOT SJ1 signature (ML-DSA-44, or ML-DSA-44 + Ed25519) over the checkout without `ap2`
                      and `vernot`.
  vernot.receipt      optional: where the evidence record for this checkout is logged.
The merchant cosigns first, then signs merchant_authorization, so the ES256 signature covers the cosignature too.
"""
from __future__ import annotations

import json
import time
from typing import Any, Optional

from ..jcs import jcs
from ..message import iso_ms
from ..verify import BROADCAST, KeyResolver, VerifyOptions, verify_envelope
from .evidence import EVIDENCE_TYPE, VERNOT_DOMAIN, _NoWindow, id_ref, reverse_domain
from .jose import JoseSigner, b64url, hash_ascii, parse_compact_jws, sha256b64, sign_compact_jws, verify_jws

__all__ = ["UCP_CAPABILITY", "UCP_EXTENDS", "UCP_COSIGN_CTX", "UCP_AP2_ALGS", "ucp_capability", "merchant_payload", "cosign_payload",
           "ucp_checkout_jwt", "verify_merchant_authorization", "sign_checkout", "verify_cosignature", "verify_checkout",
           "checkout_evidence"]

UCP_CAPABILITY = f"{reverse_domain()}.commerce.evidence"
UCP_EXTENDS = "dev.ucp.shopping.checkout"
UCP_COSIGN_CTX = "vernot-ucp-checkout/1"
UCP_AP2_ALGS = ("ES256", "ES384", "ES512")


def ucp_capability(version: str, log: Optional[str] = None, algs: Optional[list[str]] = None) -> dict:
    """Capability entry for `/.well-known/ucp`."""
    config: dict[str, Any] = {"cosign_algs": algs or ["ML-DSA-44", "MLDSA44-Ed25519"]}
    if log:
        config["log"] = log
    return {UCP_CAPABILITY: [{"version": version, "spec": f"https://{VERNOT_DOMAIN}/ucp/commerce-evidence",
                              "schema": f"https://{VERNOT_DOMAIN}/ucp/schemas/commerce_evidence.json", "extends": UCP_EXTENDS,
                              "config": config}]}


def _without(o: dict, *keys: str) -> dict:
    return {k: v for k, v in o.items() if k not in keys}


def merchant_payload(checkout: dict) -> bytes:
    """Exactly what ap2.merchant_authorization signs (UCP AP2 Mandates extension, "Signature Computation")."""
    return jcs(_without(checkout, "ap2")).encode("utf-8")


def cosign_payload(checkout: dict) -> str:
    """What the VERNOT cosignature covers: the checkout without `ap2` and without `vernot` itself."""
    return jcs(_without(checkout, "ap2", "vernot"))


def ucp_checkout_jwt(checkout: dict) -> str:
    """The Checkout JWT for AP2's `checkout_jwt`: the detached merchant_authorization with its payload put back."""
    ma = (checkout.get("ap2") or {}).get("merchant_authorization")
    if not isinstance(ma, str):
        raise ValueError("invalid_message: no merchant_authorization")
    parts = ma.split(".")
    if len(parts) != 3 or parts[1] != "" or not parts[0] or not parts[2]:
        raise ValueError("invalid_message: merchant_authorization is not detached")
    return f"{parts[0]}.{b64url(merchant_payload(checkout))}.{parts[2]}"


def verify_merchant_authorization(checkout: dict, keys: list[dict], allowed: Any = UCP_AP2_ALGS) -> dict:
    """Verifies ap2.merchant_authorization against the business profile's `keys[]`."""
    ma = (checkout.get("ap2") or {}).get("merchant_authorization")
    if not isinstance(ma, str):
        return {"ok": False, "reason": "invalid_message"}
    try:
        jws = parse_compact_jws(ma, merchant_payload(checkout))
    except Exception:  # noqa: BLE001
        return {"ok": False, "reason": "invalid_message"}
    if ".." not in ma:
        return {"ok": False, "reason": "invalid_message"}
    return verify_jws(jws, list(allowed), lambda h: next((k for k in keys if isinstance(h.get("kid"), str) and k.get("kid") == h["kid"]), None))


def _cosign_message(checkout: dict, timestamp: str) -> dict:
    cid = checkout.get("id") if isinstance(checkout.get("id"), str) else ""
    return {"id": f"ucp_{sha256b64(f'{cid}|{timestamp}')[:32]}", "type": EVIDENCE_TYPE,
            "content": jcs({"ctx": UCP_COSIGN_CTX, "checkout_sha256": sha256b64(cosign_payload(checkout))}),
            "confidence": None, "metadata": {"vernot_ext": UCP_CAPABILITY}, "timestamp": timestamp, "signature": ""}


def sign_checkout(checkout: dict, merchant: JoseSigner, vernot: Any, receipt: Optional[str] = None, timestamp: Optional[str] = None) -> dict:
    """Business side: cosign with VERNOT (`vernot`: a Vernot instance with format="json"), then sign
    merchant_authorization with the existing ES256 key. Returns a new checkout; the input is not changed."""
    if getattr(vernot, "format", "json") != "json":
        raise ValueError("sign_checkout: the cosignature is SJ1, so pass Vernot(..., format=\"json\")")
    base = _without(checkout, "ap2", "vernot")
    cosignature = vernot.sign(_cosign_message(base, timestamp or iso_ms(int(time.time() * 1000))), BROADCAST)
    with_v = {**base, "vernot": {"version": 1, "cosignature": cosignature, **({"receipt": receipt} if receipt else {})}}
    ma = sign_compact_jws(merchant, {}, merchant_payload(with_v), detached=True)
    return {**with_v, "ap2": {**(checkout.get("ap2") or {}), "merchant_authorization": ma}}


def verify_cosignature(checkout: dict, resolver: KeyResolver) -> dict:
    """Platform side: checks vernot.cosignature over this checkout. Archive mode: a checkout may be fetched again."""
    env = (checkout.get("vernot") or {}).get("cosignature")
    if not env:
        return {"ok": False, "reason": "cosignature_missing"}
    if not isinstance(env, dict) or env.get("format") != "SJ1":
        return {"ok": False, "reason": "invalid_message"}
    r = verify_envelope(env, VerifyOptions(resolver, _NoWindow(), [], accept_broadcast=True))
    if not r.verified:
        return {"ok": False, "reason": r.reject_reason or "bad_signature"}
    try:
        c = json.loads(r.msg["content"])
    except ValueError:
        return {"ok": False, "reason": "invalid_message"}
    if not isinstance(c, dict) or c.get("ctx") != UCP_COSIGN_CTX or r.msg["metadata"].get("vernot_ext") != UCP_CAPABILITY:
        return {"ok": False, "reason": "wrong_context"}
    if c.get("checkout_sha256") != sha256b64(cosign_payload(checkout)):
        return {"ok": False, "reason": "checkout_mismatch"}
    return {"ok": True, "alg": env.get("alg"), "key_id": r.key_id}


def verify_checkout(checkout: dict, keys: list[dict], resolver: KeyResolver, negotiated: bool, allowed: Any = UCP_AP2_ALGS) -> dict:
    """Both checks. Once negotiated, a checkout without a valid cosignature is refused, so stripping it cannot
    downgrade the session to ES256 alone."""
    merchant = verify_merchant_authorization(checkout, keys, allowed)
    cosign = verify_cosignature(checkout, resolver) if checkout.get("vernot") else {"ok": False, "reason": "cosignature_missing"}
    ok = merchant["ok"] and (cosign["ok"] or (not negotiated and not checkout.get("vernot")))
    return {"ok": ok, "merchant": merchant, "cosign": cosign}


def checkout_evidence(checkout: dict, merchant_origin: str, ucp_version: str, merchant: dict, cosign: dict) -> dict:
    """Evidence record for a checkout the platform verified. Links to AP2 by checkout_hash."""
    sigs = [{"role": "merchant", "alg": merchant["alg"], "jkt": merchant["thumbprint"], "kid": merchant["kid"], "result": "pass",
             "quantum_safe": merchant["quantum_safe"]}]
    if cosign.get("ok"):
        sigs.append({"role": "merchant", "alg": cosign["alg"], "jkt": f"vernot:{cosign['key_id']}", "kid": cosign["key_id"],
                     "result": "pass", "quantum_safe": True})
    cid = checkout.get("id") if isinstance(checkout.get("id"), str) else None
    links = {"checkout_hash": hash_ascii(ucp_checkout_jwt(checkout))}
    if cid:
        links["checkout_ref"] = id_ref(f"ucp:{merchant_origin}:checkout", cid)
    return {"v": 1, "protocol": "ucp", "protocol_version": ucp_version, "artifact": "checkout", "digest": sha256b64(jcs(checkout)),
            "signatures": sigs, "links": links, "outcome": checkout.get("status") if isinstance(checkout.get("status"), str) else None}
