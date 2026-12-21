# SPDX-License-Identifier: Apache-2.0
"""Signed policy in receipts (stamp rules v2), the Python side of `src/vernot/receipts/stampPolicy.ts`.

An attester that enforces an account's stamp rules may sign a fingerprint of them into the
attestation's `ext` (spec 10.4: `vernot.policy_sha256`, `vernot.policy_v`). A reader who holds the
rules checks the hash and re-runs every rule that needs only the wire and `attested_at`. A rate rule
cannot be re-run. The hash covers the rules, not what a message means.
"""
from __future__ import annotations

import hashlib
import re
from datetime import datetime, timezone
from typing import Any, Optional

from .jcs import jcs
from .receipts import inspect_wire

POLICY_HASH_MEMBER = "vernot.policy_sha256"
POLICY_VERSION_MEMBER = "vernot.policy_v"
POLICY_VERSION = 1
ATTEST_CLOCK_SKEW_MS = 60_000

_KNOWN = ("signer_keys", "recipient_keys", "formats", "max_bytes", "hours_utc", "per_key_per_minute")
_KEY_ID = re.compile(r"^[0-9a-f]{64}$")


def policy_document(rules: dict[str, Any]) -> dict[str, Any]:
    """The canonical policy: set rules only, lists sorted, so the same rules always give the same bytes."""
    out: dict[str, Any] = {}
    for k, v in rules.items():
        if v is None:
            continue
        out[k] = sorted(v) if isinstance(v, list) else v
    return {"v": POLICY_VERSION, "rules": out}


def policy_hash(rules: dict[str, Any]) -> str:
    return hashlib.sha256(jcs(policy_document(rules)).encode("utf-8")).hexdigest()


def parse_rules(j: Any) -> dict[str, Any]:
    """Shape check of a rules file (the rules themselves, or the portal's {"stamp_rules": ...}). Raises ValueError."""
    if isinstance(j, dict) and "stamp_rules" in j:
        j = j["stamp_rules"]
    if not isinstance(j, dict):
        raise ValueError("stamp_rules must be an object")
    for k, v in j.items():
        if k not in _KNOWN:
            raise ValueError(f"Unknown rule: {k}")
        if v is None:
            continue
        if k in ("signer_keys", "recipient_keys"):
            if not isinstance(v, list) or not v or not all(isinstance(x, str) and _KEY_ID.match(x.strip().lower()) for x in v):
                raise ValueError(f"{k}: every key id is 64 hex characters")
        elif k == "formats":
            if not isinstance(v, list) or not v or not all(isinstance(x, str) for x in v):
                raise ValueError("formats must list wire formats")
        elif k in ("max_bytes", "per_key_per_minute"):
            if isinstance(v, bool) or not isinstance(v, int) or v < 1:
                raise ValueError(f"{k} must be a whole number of 1 or more")
        elif k == "hours_utc":
            ok = isinstance(v, dict) and all(isinstance(v.get(x), int) and not isinstance(v.get(x), bool) and 0 <= v[x] <= 23 for x in ("from", "to")) and v["from"] != v["to"]
            if not ok:
                raise ValueError("hours_utc must be { from, to }, whole hours 0 to 23, not equal")
    out = dict(j)
    for k in ("signer_keys", "recipient_keys"):
        if out.get(k):
            out[k] = list(dict.fromkeys(x.strip().lower() for x in out[k]))
    return out


def _refusal(rules: dict[str, Any], wire: bytes, now_ms: float) -> Optional[tuple[str, str]]:
    try:
        f = inspect_wire(wire)
    except Exception:
        return ("invalid_message", "The stamp request could not be read, so the stamp rules could not be checked.")
    if rules.get("signer_keys") and f.signer_key_id not in rules["signer_keys"]:
        return ("signer_keys", "This signer key is not on the account's allowed list.")
    if rules.get("recipient_keys") and (f.recipient_key_id is None or f.recipient_key_id not in rules["recipient_keys"]):
        return ("recipient_keys", "This recipient is not on the account's allowed list.")
    if rules.get("formats") and f.format_name not in rules["formats"]:
        return ("formats", f"Format {f.format_name} is not allowed on this account.")
    if rules.get("max_bytes") and len(wire) > rules["max_bytes"]:
        return ("max_bytes", f"The request is {len(wire)} bytes; this account's limit is {rules['max_bytes']}.")
    h = rules.get("hours_utc")
    if h:
        hour = datetime.fromtimestamp(now_ms / 1000, tz=timezone.utc).hour
        inside = (h["from"] <= hour < h["to"]) if h["from"] < h["to"] else (hour >= h["from"] or hour < h["to"])
        if not inside:
            return ("hours_utc", f"This account stamps only from {h['from']}:00 to {h['to']}:00 UTC.")
    return None


def check_receipt_policy(receipt: Any, wire: bytes, rules: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    """Judges the policy a receipt carries. Call it after the receipt itself is accepted. For a blind
    stamp pass the blind request (verify_one does this). Returns {"policy": "none" | "not_supplied" |
    "ok" | "mismatch" | "rule_broken", ...}."""
    a = receipt["attestation"]
    ext = a.get("ext")
    h = ext.get(POLICY_HASH_MEMBER) if isinstance(ext, dict) else None
    if not isinstance(h, str):
        return {"policy": "none"}
    if not rules:
        return {"policy": "not_supplied", "sha256": h}
    if policy_hash(rules) != h:
        return {"policy": "mismatch", "sha256": h}
    t = datetime.fromisoformat(a["attested_at"].replace("Z", "+00:00")).timestamp() * 1000
    refusal = _refusal(rules, wire, t)
    if refusal and refusal[0] == "hours_utc":
        # The route checked its own clock, a moment before the attester's.
        if _refusal(rules, wire, t - ATTEST_CLOCK_SKEW_MS) is None or _refusal(rules, wire, t + ATTEST_CLOCK_SKEW_MS) is None:
            refusal = None
    if refusal:
        return {"policy": "rule_broken", "sha256": h, "rule": refusal[0], "message": refusal[1]}
    keys = sorted(k for k, v in policy_document(rules)["rules"].items())
    return {"policy": "ok", "sha256": h, "checked": [k for k in keys if k != "per_key_per_minute"], "unchecked": [k for k in keys if k == "per_key_per_minute"]}
