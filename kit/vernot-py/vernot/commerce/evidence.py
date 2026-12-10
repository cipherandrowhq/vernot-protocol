# SPDX-License-Identifier: Apache-2.0
"""Commerce evidence: one protocol-neutral record of "this artifact was presented, these signatures on it
verified, and it links to these other artifacts", signed with VERNOT and attested to the receipt log.
Mirrors src/vernot/commerce/evidence.ts; records are the same JSON in both languages.

Privacy: a record carries hashes and verification results, never the artifact, the buyer, the card or the
address. Identifiers are hashed with their namespace (id_ref).
"""
from __future__ import annotations

import json
import os
import re
from typing import Any, Iterable, Optional, Union

from ..jcs import jcs
from ..message import iso_ms, parse_ts
from ..receipts import TrustedLog, verify_receipt
from ..trail import _wire_bytes
from ..verify import BROADCAST, KeyResolver, ReplayGuard, VerifyOptions, verify_envelope
from .jose import sha256b64

__all__ = ["VERNOT_DOMAIN", "reverse_domain", "EVIDENCE_EXT", "EVIDENCE_TYPE", "id_ref", "evidence_message", "witness",
           "check_evidence", "EvidenceIndex"]

# The protocol's home domain: the UCP namespace and the spec and schema URLs derive from it.
VERNOT_DOMAIN = "vernot.dev"
EVIDENCE_EXT = "commerce-evidence/1"
EVIDENCE_TYPE = "document_verification"  # existing codebook type: no wire change

Evidence = dict  # {"v": 1, "protocol", "protocol_version", "artifact", "digest", "signatures", "links", "outcome"}


def reverse_domain(d: str = VERNOT_DOMAIN) -> str:
    """Reverse domain form, for namespaces such as UCP capability names."""
    return ".".join(reversed(d.split(".")))


def id_ref(ns: str, ident: str) -> str:
    """A namespaced, hashed identifier: joins records without putting the identifier in the log."""
    return sha256b64(f"{ns}:{ident}")


def evidence_message(e: Evidence, vid: str, timestamp: Optional[str] = None) -> dict:
    import time
    return {"id": vid, "type": EVIDENCE_TYPE, "content": jcs(e), "confidence": None,
            "metadata": {"vernot_ext": EVIDENCE_EXT, "protocol": e["protocol"], "artifact": e["artifact"]},
            "timestamp": timestamp or iso_ms(int(time.time() * 1000)), "signature": ""}


def witness(e: Evidence, v: Any, vid: Optional[str] = None) -> dict:
    """Signs the record, addressed to anyone (broadcast), with a Vernot instance. Attest the envelope's wire to the
    receipt log (Stamper) to get a receipt. Returns {"evidence", "envelope"}."""
    return {"evidence": e, "envelope": v.sign(evidence_message(e, vid or f"ev_{os.urandom(16).hex()}"), BROADCAST)}


class _NoWindow(ReplayGuard):
    """Archive mode: no replay window (a record is checked long after it was signed)."""

    def check(self, *_: Any, **__: Any) -> Optional[str]:
        return None


def check_evidence(envelope: dict, receipt: Any, resolver: KeyResolver, *, receipt_resolver: Optional[KeyResolver] = None,
                   logs: Optional[Iterable[TrustedLog]] = None, artifact: Optional[Union[bytes, str]] = None) -> dict:
    """Checks a witnessed record, for example at dispute time: the VERNOT signature (archive mode, the key judged
    at the receipt's trusted time when a receipt is given), the receipt, and if `artifact` is given, that it is the
    exact artifact the record describes. Returns {"ok": True, "evidence", "signer_key_id", "trusted_time"} or
    {"ok": False, "reason"}."""
    try:
        wire = _wire_bytes(envelope)
    except Exception:  # noqa: BLE001
        return {"ok": False, "reason": "invalid_message"}
    trusted: Optional[str] = None
    if receipt is not None:
        if receipt_resolver is None:
            return {"ok": False, "reason": "receipt_options_missing"}
        rv = verify_receipt(receipt, wire, receipt_resolver, list(logs or []), signer_resolver=resolver)
        if not rv.ok:
            return {"ok": False, "reason": f"receipt_{rv.reason}"}
        trusted = rv.trusted_time
    at = parse_ts(trusted) if trusted else None
    r = verify_envelope(envelope, VerifyOptions(resolver, _NoWindow(), [], accept_broadcast=True, now=(lambda: at) if at else None))
    if not r.verified:
        return {"ok": False, "reason": r.reject_reason or "bad_signature"}
    if r.msg.get("type") != EVIDENCE_TYPE or r.msg.get("metadata", {}).get("vernot_ext") != EVIDENCE_EXT:
        return {"ok": False, "reason": "not_evidence"}
    try:
        e = json.loads(r.msg["content"])
    except ValueError:
        return {"ok": False, "reason": "invalid_message"}
    if not isinstance(e, dict) or jcs(e) != r.msg["content"] or e.get("v") != 1:
        return {"ok": False, "reason": "invalid_message"}
    if artifact is not None and sha256b64(artifact) != e.get("digest"):
        return {"ok": False, "reason": "artifact_mismatch"}
    return {"ok": True, "evidence": e, "signer_key_id": r.key_id, "trusted_time": trusted}


class EvidenceIndex:
    """An index over verified records. `trail` follows links across protocols; `open_mandate_uses` is the AP2
    double-spend check: every closed mandate presented under one open mandate, and whether a rejection receipt
    released it."""

    def __init__(self) -> None:
        self.all: list[Evidence] = []

    def add(self, e: Evidence) -> None:
        self.all.append(e)

    def trail(self, value: str) -> list[Evidence]:
        """Every record reachable from `value` through shared link values."""
        seen: set[int] = set()
        vals = {value}
        grew = True
        while grew:
            grew = False
            for i, e in enumerate(self.all):
                if i in seen:
                    continue
                lv = [x for x in e["links"].values() if isinstance(x, str)]
                if any(x in vals for x in lv) or e["digest"] in vals:
                    seen.add(i)
                    vals.update(lv)
                    vals.add(e["digest"])
                    grew = True
        return [e for i, e in enumerate(self.all) if i in seen]

    def open_mandate_uses(self, open_mandate: str) -> dict:
        closed = list(dict.fromkeys(e["links"]["closed_mandate"] for e in self.all
                                    if e["protocol"] == "ap2" and e["links"].get("open_mandate") == open_mandate and e["links"].get("closed_mandate")))
        released = {e["links"]["receipt_reference"] for e in self.all
                    if e["protocol"] == "ap2" and re.search(r"_receipt$", e["artifact"]) and e.get("outcome") == "error"
                    and e["links"].get("receipt_reference")}
        live = [c for c in closed if c not in released]
        return {"closed": closed, "live": live, "double_spend": len(live) > 1}
