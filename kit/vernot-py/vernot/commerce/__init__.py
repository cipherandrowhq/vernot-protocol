# SPDX-License-Identifier: Apache-2.0
"""VERNOT for agent commerce: verify the signatures AP2, UCP, ACP and x402 already use, record what was verified
as signed evidence, and log it for neutral, long-lived receipts. Mirrors src/vernot/commerce; records are the
same JSON in both languages."""
from __future__ import annotations

from typing import Optional

from ..jcs import jcs
from ..x402 import payment_binding
from . import acp, ap2, jose, sdjwt, ucp
from .evidence import (
    EVIDENCE_EXT, EVIDENCE_TYPE, VERNOT_DOMAIN, EvidenceIndex, check_evidence, evidence_message, id_ref, reverse_domain, witness,
)
from .jose import sha256b64

__all__ = ["jose", "sdjwt", "ap2", "ucp", "acp", "EVIDENCE_EXT", "EVIDENCE_TYPE", "VERNOT_DOMAIN", "EvidenceIndex", "check_evidence",
           "evidence_message", "id_ref", "reverse_domain", "witness", "x402_evidence"]


def x402_evidence(payment: dict, network: str, checkout_hash: Optional[str] = None, outcome: Optional[str] = None) -> dict:
    """Evidence for an x402 payment. `x402_payload` is the hash the request-receipt extension signs, so the two join.
    `checkout_hash` links the payment to an AP2 checkout when x402 is the AP2 payment method."""
    links = {"x402_payload": payment_binding(payment)["x402_payload"]}
    if checkout_hash:
        links["checkout_hash"] = checkout_hash
    return {"v": 1, "protocol": "x402", "protocol_version": str(payment["x402Version"]), "artifact": "payment_payload",
            "digest": sha256b64(jcs({"accepted": payment["accepted"], "payload": payment["payload"]})), "signatures": [],
            "links": links, "outcome": outcome}
