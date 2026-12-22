# SPDX-License-Identifier: Apache-2.0
"""Checked key custody proofs in the public log (spec 12.2.1), checked offline.

Port of src/vernot/custodyLog.ts. When a registry checks a hardware maker's proof, it adds an entry
{v, type: "custody", custody_sha256, logged_at} to the log that carries its revocations. The entry
holds only a hash, so the log names no key, agent, account or device.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import time
from dataclasses import dataclass
from typing import Any, Mapping, Optional

from .jcs import jcs
from .receipts import _ms, leaf_hash, verify_checkpoint, verify_inclusion

__all__ = ["CUSTODY_LOG_REASONS", "CustodyLogCheck", "check_key_custody", "custody_log_hash", "check_custody_log", "check_custody_in_feed"]

CUSTODY_LOG_REASONS = {
    "custody_not_checked": "the key record does not say that a hardware maker's proof was checked",
    "custody_log_missing": "the public log has no entry for this key's custody proof",
    "custody_log_bad_proof": "the log proof is not in a form this version can read",
    "custody_log_bad_checkpoint": "the checkpoint is not signed by the log you trust",
    "custody_log_not_included": "the entry is not in the log at that checkpoint",
    "custody_log_mismatch": "the entry is for another key, proof or date",
    "custody_log_bad_time": "the dates do not fit: the check, the entry and the checkpoint must follow each other",
}
CUSTODY_LOG_MAX_DELAY_MS = 300_000
_CLOCK_SKEW_MS = 300_000
_HASH_TAG = "vernot-custody-log-v1\n"
_CLASSES = ("resident", "bound", "software")
_KINDS = ("kms", "hsm", "secure_enclave", "strongbox", "tpm2")
_FORMATS = ("webauthn-packed", "webauthn-tpm", "android-key", "apple", "tpm2-certify", "aws-kms-metadata")
_MEMBERS = {"class", "kind", "evidence_format", "evidence_sha256", "verified", "verified_at", "hide_in_receipts"}
_HEX64 = re.compile(r"[0-9a-f]{64}")
_LOOSE_TS = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z")
_TS = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z")


@dataclass
class CustodyLogCheck:
    ok: bool
    reason: Optional[str] = None  # a key of CUSTODY_LOG_REASONS
    index: Optional[int] = None
    logged_at: Optional[str] = None  # when the log says it added the entry
    in_log_by: Optional[str] = None  # time of the checkpoint given: the entry was in the log by then

    def to_json(self) -> dict[str, Any]:
        if not self.ok:
            return {"ok": False, "reason": self.reason}
        return {k: v for k, v in (("ok", True), ("index", self.index), ("logged_at", self.logged_at), ("in_log_by", self.in_log_by)) if v is not None}


def _hex64(v: Any) -> bool:
    return isinstance(v, str) and _HEX64.fullmatch(v) is not None


def _time(v: Any) -> float:
    """Milliseconds of a Section 4 timestamp; NaN for anything else."""
    return _ms(v) if isinstance(v, str) and _TS.fullmatch(v) else math.nan


def check_key_custody(c: Any) -> bool:
    """Shape check for a `vernot_custody` value (spec 12.2.1). Unknown members are refused."""
    if not isinstance(c, dict) or not set(c) <= _MEMBERS or c.get("class") not in _CLASSES or not isinstance(c.get("verified"), bool):
        return False
    if c["class"] == "software":
        return not any(k in c for k in ("kind", "evidence_format", "evidence_sha256", "verified_at")) and c["verified"] is False
    if c.get("kind") not in _KINDS:
        return False
    if "evidence_format" in c and c["evidence_format"] not in _FORMATS:
        return False
    if "evidence_sha256" in c and not _hex64(c["evidence_sha256"]):
        return False
    if c["verified"]:
        at = c.get("verified_at")
        if "evidence_format" not in c or "evidence_sha256" not in c or not isinstance(at, str) or not _LOOSE_TS.fullmatch(at):
            return False
    elif "verified_at" in c:
        return False
    return "hide_in_receipts" not in c or isinstance(c["hide_in_receipts"], bool)


def custody_log_hash(key_id: str, custody: Any) -> Optional[str]:
    """Hash of what the registry checked, as the log holds it. None when no proof was checked."""
    if not check_key_custody(custody) or not custody["verified"] or not _hex64(key_id):
        return None
    body = {"key_id": key_id, **{k: custody[k] for k in ("class", "kind", "evidence_format", "evidence_sha256", "verified_at")}}
    return hashlib.sha256((_HASH_TAG + jcs(body)).encode("utf-8")).hexdigest()


def parse_custody_log_entry(entry: Any) -> Optional[dict[str, Any]]:
    """Reads a log entry strictly; None for any other type or shape."""
    try:
        v = json.loads(entry)
        if not isinstance(v, dict) or jcs(v) != entry:
            return None
    except Exception:
        return None
    if set(v) != {"v", "type", "custody_sha256", "logged_at"} or type(v["v"]) is not int or v["v"] != 1 or v["type"] != "custody":
        return None
    return v if _hex64(v["custody_sha256"]) and math.isfinite(_time(v["logged_at"])) else None


def _times_fit(custody: Mapping[str, Any], logged_at: str) -> bool:
    return 0 <= _time(logged_at) - _time(custody["verified_at"]) <= CUSTODY_LOG_MAX_DELAY_MS  # NaN fits nothing


def check_custody_log(key_id: str, custody: Any, proof: Any, log_public_key: bytes, origin: str, now_ms: Optional[float] = None) -> CustodyLogCheck:
    """Is this key's checked custody proof in the log? `key_id` and `custody` must come from a signed key
    record you have verified; `proof` is the answer of GET /api/vernot/public-keys/<key_id>/custody-log
    (None if there was none); the log key and origin are your pins. Never raises."""
    def no(reason: str) -> CustodyLogCheck:
        return CustodyLogCheck(False, reason)
    want = custody_log_hash(key_id, custody)
    if want is None:
        return no("custody_not_checked")
    if proof is None:
        return no("custody_log_missing")
    p = proof if isinstance(proof, dict) else {}
    index, entry, hashes, note = p.get("index"), p.get("entry"), p.get("proof"), p.get("checkpoint")
    if not isinstance(note, str) or not isinstance(entry, str) or type(index) is not int or not 0 <= index < 2 ** 53 \
            or not isinstance(hashes, list) or len(hashes) > 64 or not all(_hex64(h) for h in hashes):
        return no("custody_log_bad_proof")
    cp = verify_checkpoint(note, log_public_key, origin)
    if cp is None:
        return no("custody_log_bad_checkpoint")
    try:
        leaf = leaf_hash(entry.encode("utf-8"))
    except UnicodeEncodeError:
        return no("custody_log_not_included")
    if not verify_inclusion(leaf, index, cp.size, [bytes.fromhex(h) for h in hashes], cp.root):
        return no("custody_log_not_included")
    e = parse_custody_log_entry(entry)
    if e is None or e["custody_sha256"] != want:
        return no("custody_log_mismatch")
    t, now = _ms(cp.time), time.time() * 1000 if now_ms is None else now_ms
    if not _times_fit(custody, e["logged_at"]) or _time(e["logged_at"]) > t or t > now + _CLOCK_SKEW_MS:
        return no("custody_log_bad_time")
    return CustodyLogCheck(True, None, index, e["logged_at"], cp.time)


def check_custody_in_feed(key_id: str, custody: Any, logged: Mapping[str, str], feed_at: Optional[str]) -> Optional[CustodyLogCheck]:
    """The same check for a holder of the whole feed: `logged` is RevocationFeedClient.custody and
    `feed_at` its last checkpoint time. None when the feed ends too early to say."""
    want = custody_log_hash(key_id, custody)
    if want is None:
        return CustodyLogCheck(False, "custody_not_checked")
    at, checked = logged.get(want), _time(custody["verified_at"])
    if at is not None:
        return CustodyLogCheck(True, None, None, at) if _times_fit(custody, at) else CustodyLogCheck(False, "custody_log_bad_time")
    if not math.isfinite(checked):
        return CustodyLogCheck(False, "custody_log_bad_time")
    return CustodyLogCheck(False, "custody_log_missing") if _ms(feed_at) >= checked + CUSTODY_LOG_MAX_DELAY_MS else None
