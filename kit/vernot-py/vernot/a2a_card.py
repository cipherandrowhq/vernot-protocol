# SPDX-License-Identifier: Apache-2.0
"""ML-DSA-44 signatures on A2A Agent Cards (spec 12.5). Mirrors src/vernot/a2aCard.ts.

A2A 1.0 signs a card with JWS over the JCS form of the card without `signatures`. This adds
one with alg "ML-DSA-44" (draft-ietf-cose-dilithium, empty context) and kid = the VERNOT key_id.
"""
from __future__ import annotations

import time
from typing import Any, Callable, Optional

from . import mldsa44
from .jcs import jcs, parse_ijson
from .verify import ML_DSA_44, UNAVAILABLE, KeyResolver, _key_status, b64url, from_b64url, resolve_key

__all__ = ["CARD_JWS_ALG", "card_payload", "sign_agent_card", "verify_agent_card"]

CARD_JWS_ALG = "ML-DSA-44"
_RANK = {"signature_required": 0, "key_unknown": 1, "wrong_signer": 2, "key_expired": 3, "key_revoked": 4, "bad_signature": 5, "unavailable": 6}


def card_payload(card: dict[str, Any]) -> str:
    return jcs({k: v for k, v in card.items() if k != "signatures"})


def _input(protected_b64: str, card: dict[str, Any]) -> bytes:
    return f"{protected_b64}.{b64url(card_payload(card).encode('utf-8'))}".encode("ascii")


def sign_agent_card(card: dict[str, Any], identity, jku: Optional[str] = None) -> dict[str, Any]:
    """Adds an ML-DSA-44 signature beside any the card has. Composite identities can't sign cards yet."""
    if identity.alg != ML_DSA_44:
        raise TypeError("sign_agent_card: needs an ML-DSA-44 identity (no JOSE name for the composite key yet)")
    header = {"alg": CARD_JWS_ALG, "typ": "JOSE", "kid": identity.key_id, **({"jku": jku} if jku else {})}
    protected = b64url(jcs(header).encode("utf-8"))
    sig = mldsa44.sign(_input(protected, card), identity.secret_key)
    return {**card, "signatures": [*(card.get("signatures") or []), {"protected": protected, "signature": b64url(sig)}]}


def verify_agent_card(card: dict[str, Any], resolver: KeyResolver, key_ids: Optional[list[str]] = None,
                      agent_id: Optional[str] = None, owner: Optional[str] = None,
                      now: Optional[Callable[[], int]] = None) -> dict[str, Any]:
    """{"ok": True, "key_id", "agent_id", "owner"} for the first good ML-DSA-44 signature by a known active key
    that matches every expectation given (key_ids, agent_id, owner; at least one is required),
    else {"ok": False, "reason"}."""
    if key_ids is None and agent_id is None and owner is None:
        raise TypeError("verify_agent_card: say which signer you expect (key_ids, agent_id or owner)")
    now_ms = now() if now else int(time.time() * 1000)
    worst = "signature_required"

    def note(r: str) -> None:
        nonlocal worst
        if _RANK[r] > _RANK[worst]:
            worst = r

    sigs = card.get("signatures")
    for s in sigs if isinstance(sigs, list) else []:
        if not isinstance(s, dict) or not isinstance(s.get("protected"), str) or not isinstance(s.get("signature"), str):
            continue
        try:
            h = parse_ijson(from_b64url(s["protected"]).decode("utf-8"))  # strict: duplicate members refused
        except Exception:
            note("bad_signature")
            continue
        if not isinstance(h, dict) or h.get("alg") != CARD_JWS_ALG or not isinstance(h.get("kid"), str):
            continue
        if "crit" in h:
            note("bad_signature")
            continue
        rec = resolve_key(resolver, h["kid"])
        if rec is UNAVAILABLE:
            note("unavailable")
            continue
        if rec is None or rec.key_id != h["kid"]:
            note("key_unknown")
            continue
        if rec.algorithm != ML_DSA_44:
            note("bad_signature")
            continue
        if (key_ids is not None and rec.key_id not in key_ids) or (agent_id is not None and rec.agent_id != agent_id) \
                or (owner is not None and rec.owner != owner):
            note("wrong_signer")
            continue
        status = _key_status(rec, now_ms)
        if status != "active":
            note("key_revoked" if status == "revoked" else "key_expired")
            continue
        try:
            good = mldsa44.verify(from_b64url(s["signature"]), _input(s["protected"], card), rec.public_key)
        except Exception:
            good = False
        if good:
            return {"ok": True, "key_id": rec.key_id, "agent_id": rec.agent_id, "owner": rec.owner}
        note("bad_signature")
    return {"ok": False, "reason": worst}
