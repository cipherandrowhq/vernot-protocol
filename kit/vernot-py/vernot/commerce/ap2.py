# SPDX-License-Identifier: Apache-2.0
"""AP2 (Agent Payments Protocol v0.2) binding. Mirrors src/vernot/commerce/ap2.ts.

Takes the artifacts AP2 already defines (Checkout and Payment Mandate presentations, the merchant-signed
Checkout JWT, Checkout and Payment Receipts), verifies their signatures with whatever algorithm they use, and
turns each into a commerce evidence record. EvidenceIndex covers AP2's open-mandate double-spend check.
"""
from __future__ import annotations

from typing import Any, Callable, Optional

from .evidence import id_ref
from .jose import hash_ascii, parse_compact_jws, sha256b64, verify_jws
from .sdjwt import hop_objects, sd_hash, split_chain, verify_chain

__all__ = ["AP2_VERSION", "VCT", "AP2_DEFAULT_ALGS", "closed_mandate_refs", "mandate_evidence", "receipt_evidence"]

AP2_VERSION = "0.2"
VCT = {"checkout": "mandate.checkout.1", "checkoutOpen": "mandate.checkout.open.1",
       "payment": "mandate.payment.1", "paymentOpen": "mandate.payment.open.1"}
AP2_DEFAULT_ALGS = ("ES256", "ES384", "ES512")


def _find_vct(hops: list, vct: str) -> Optional[tuple[int, dict]]:
    for i in range(len(hops) - 1, -1, -1):
        for o in hop_objects(hops[i].claims):
            if o.get("vct") == vct:
                return i, o
    return None


def closed_mandate_refs(presentation: str) -> dict:
    """The two ways AP2 v0.2 names a closed mandate in a receipt `reference`: the SDK form (SHA-256 of the closed
    mandate's issuer JWT) and the spec form (computed like sd_hash). A verifier accepts either."""
    leaf = split_chain(presentation)[-1]
    return {"sdk": hash_ascii(leaf.issuer_jwt), "spec": sd_hash(leaf)}


def _sig(role: str, v: dict) -> dict:
    return {"role": role, "alg": v["alg"], "jkt": v["thumbprint"], "kid": v["kid"], "result": "pass", "quantum_safe": v["quantum_safe"]}


def mandate_evidence(presentation: str, kind: str, allowed_algs: Any, root_key: Callable[[dict, dict], Optional[dict]],
                     merchant_key: Optional[Callable[[dict], Optional[dict]]] = None, now: Optional[float] = None,
                     clock_skew: int = 60) -> dict:
    """Verifies a Checkout or Payment Mandate presentation (`kind` "checkout" or "payment") and describes it as
    evidence. Returns {"ok": True, "evidence", "closed", "open"} or {"ok": False, "reason", "hop"?}."""
    chain = verify_chain(presentation, list(allowed_algs), root_key, now, clock_skew)
    if not chain["ok"]:
        return {"ok": False, "reason": chain["reason"], "hop": chain["hop"]}
    hops = chain["hops"]
    closed = _find_vct(hops, VCT["checkout"] if kind == "checkout" else VCT["payment"])
    if not closed or closed[0] != len(hops) - 1:
        return {"ok": False, "reason": "closed_mandate_missing"}
    opn = _find_vct(hops, VCT["checkoutOpen"] if kind == "checkout" else VCT["paymentOpen"])
    if len(hops) > 1 and not opn:
        return {"ok": False, "reason": "open_mandate_missing"}
    sd_alg = hops[closed[0]].token.payload.get("_sd_alg")
    signatures = [_sig("user" if i == 0 else "agent", h.sig) for i, h in enumerate(hops)]
    item = closed[1]
    if kind == "checkout":
        jwt, h = item.get("checkout_jwt"), item.get("checkout_hash")
        if not isinstance(jwt, str) or not isinstance(h, str):
            return {"ok": False, "reason": "checkout_jwt_missing"}
        if hash_ascii(jwt, sd_alg) != h:
            return {"ok": False, "reason": "checkout_hash_mismatch"}
        if merchant_key is not None:
            try:
                v = verify_jws(parse_compact_jws(jwt), list(allowed_algs), merchant_key)
            except ValueError:
                v = {"ok": False, "reason": "invalid_message"}
            if not v["ok"]:
                return {"ok": False, "reason": f"merchant_{v['reason']}"}
            signatures.append(_sig("merchant", v))
        checkout_hash = h
    else:
        t = item.get("transaction_id")
        if not isinstance(t, str):
            return {"ok": False, "reason": "transaction_id_missing"}
        checkout_hash = t
    refs = closed_mandate_refs(presentation)
    links = {"checkout_hash": checkout_hash}
    if kind == "payment":
        links["transaction_id"] = checkout_hash
    links["closed_mandate"] = refs["sdk"]
    if opn:
        links["open_mandate"] = hops[0].issuer_jwt_hash
    evidence = {"v": 1, "protocol": "ap2", "protocol_version": AP2_VERSION, "artifact": f"{kind}_mandate",
                "digest": sha256b64(presentation), "signatures": signatures, "links": links, "outcome": None}
    return {"ok": True, "evidence": evidence, "closed": item, "open": opn[1] if opn else None}


def receipt_evidence(receipt_jwt: str, kind: str, allowed_algs: Any, issuer_key: Callable[[dict], Optional[dict]],
                     presentation: Optional[str] = None) -> dict:
    """Verifies a Checkout or Payment Receipt JWT (signed by the merchant or processor) and describes it.
    Returns {"ok": True, "evidence", "claims", "reference_form"} or {"ok": False, "reason"}."""
    try:
        jws = parse_compact_jws(receipt_jwt)
    except Exception:  # noqa: BLE001
        return {"ok": False, "reason": "invalid_message"}
    v = verify_jws(jws, list(allowed_algs), issuer_key)
    if not v["ok"]:
        return {"ok": False, "reason": v["reason"]}
    c = jws.payload or {}
    status = c.get("status") if isinstance(c.get("status"), str) else c.get("result") if isinstance(c.get("result"), str) else None
    if not status or not isinstance(c.get("reference"), str) or not isinstance(c.get("iss"), str):
        return {"ok": False, "reason": "invalid_message"}
    outcome = status.lower()
    if outcome not in ("success", "error"):
        return {"ok": False, "reason": "invalid_message"}
    reference, form = c["reference"], "unchecked"
    if presentation:
        refs = closed_mandate_refs(presentation)
        if reference == refs["sdk"]:
            form = "sdk"
        elif reference == refs["spec"]:
            form, reference = "spec", refs["sdk"]
        else:
            return {"ok": False, "reason": "reference_mismatch"}
    iss = c["iss"]
    links = {"receipt_reference": reference}
    if presentation and form != "unchecked":
        links["closed_mandate"] = reference
    if isinstance(c.get("order_id"), str):
        links["order_ref"] = id_ref(f"ap2:{iss}:order", c["order_id"])
    if isinstance(c.get("payment_id"), str):
        links["payment_ref"] = id_ref(f"ap2:{iss}:payment", c["payment_id"])
    evidence = {"v": 1, "protocol": "ap2", "protocol_version": AP2_VERSION, "artifact": f"{kind}_receipt",
                "digest": sha256b64(receipt_jwt),
                "signatures": [{"role": "merchant" if kind == "checkout" else "processor", "alg": v["alg"], "jkt": v["thumbprint"],
                                "kid": v["kid"], "result": "pass", "quantum_safe": v["quantum_safe"]}],
                "links": links, "outcome": outcome}
    return {"ok": True, "evidence": evidence, "claims": c, "reference_form": form}
