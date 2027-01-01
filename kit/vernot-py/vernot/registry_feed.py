# SPDX-License-Identifier: Apache-2.0
"""Registry-signed key records and the revocation feed (spec 12), checked offline.

Port of the verifying side of the TypeScript SDK: verify_signed_record checks a key record the
registry signed (GET /api/vernot/public-keys/<key_id>?signed=1), and RevocationFeedClient applies
pages of the signed revocation log (GET /api/vernot/revocations?since=N), checking each entry's
inclusion and the log's consistency between pages.
"""
from __future__ import annotations

import math
import re
import time
from typing import Any, Callable, Optional

from . import mldsa44
from .custody_log import check_key_custody, parse_custody_log_entry
from .jcs import is_ijson_value, jcs, parse_ijson
from .message import parse_ts
from .receipts import Checkpoint, _ms, leaf_hash, verify_checkpoint, verify_consistency, verify_inclusion
from .verify import KeyRecord, from_b64url, sha256_hex

__all__ = [
    "REGISTRY_SIG_CONTEXT", "SIGNED_RECORD_MAX_AGE_MS", "DEFAULT_REVOCATION_LOG_ORIGIN", "FEED_CHECKPOINT_MAX_AGE_MS",
    "verify_signed_record", "RevocationFeedClient",
]

_HEX64 = re.compile(r"^[0-9a-f]{64}\Z")

REGISTRY_SIG_CONTEXT = b"vernot-registry-v1"
SIGNED_RECORD_MAX_AGE_MS = 300_000
DEFAULT_REVOCATION_LOG_ORIGIN = "vernot.dev/revocations"
FEED_CHECKPOINT_MAX_AGE_MS = 3_600_000
FEED_CLOCK_SKEW_MS = 300_000

_SIGNED_FORMATS = ["NQ", "NQ2", "NQ3", "NQ4", "BQE2", "BQE3", "BQE4", "BQE5", "SJ1", "NQ5", "NQ6", "NB", "NS"]
_ALGORITHMS = ("ML-DSA-44", "X-Wing", "MLDSA44-Ed25519", "ML-DSA-65", "ML-DSA-87")


def _formats_for(alg: str) -> list[str]:
    if alg == "MLDSA44-Ed25519":
        return ["NQ4", "SJ1", "BQE5"]
    if alg == "ML-DSA-65":
        return ["NQ5", "SJ1"]
    if alg == "ML-DSA-87":
        return ["NQ6", "SJ1"]
    return [f for f in _SIGNED_FORMATS if f not in ("NQ4", "BQE5", "NQ5", "NQ6")]


def _now() -> float:
    return time.time() * 1000


def verify_signed_record(sr: Any, registry_pk: bytes, expect_key_id: Optional[str], now_ms: Optional[float] = None,
                         max_age_ms: float = SIGNED_RECORD_MAX_AGE_MS) -> Optional[KeyRecord]:
    """The key record if `sr` ({record, issued_at, signature}) is signed by the registry key, was
    issued within `max_age_ms` of `now_ms`, and is well formed; None otherwise."""
    if not isinstance(sr, dict) or not isinstance(sr.get("record"), dict) or not isinstance(sr.get("issued_at"), str) \
            or not isinstance(sr.get("signature"), str):
        return None
    now = _now() if now_ms is None else now_ms
    try:
        ok = is_ijson_value(sr["record"]) and mldsa44.verify(from_b64url(sr["signature"]), jcs({"record": sr["record"], "issued_at": sr["issued_at"]}).encode("utf-8"),
                            registry_pk, REGISTRY_SIG_CONTEXT)
    except Exception:
        ok = False
    if not ok:
        return None
    try:
        issued = parse_ts(sr["issued_at"])
    except Exception:
        return None
    if issued > now + 30_000 or now - issued > max_age_ms:
        return None
    r = sr["record"]
    try:
        pk = from_b64url(r.get("public_key"))
    except Exception:
        return None
    kid = sha256_hex(pk)
    if kid != r.get("key_id") or (expect_key_id is not None and kid != expect_key_id):
        return None
    alg = r.get("algorithm")
    if alg not in _ALGORITHMS:
        return None
    if "compromised_since" in r and not isinstance(r["compromised_since"], str):
        return None
    fm = r.get("formats")
    if "formats" in r and (alg == "X-Wing" or not isinstance(fm, list) or not fm or not all(f in _formats_for(alg) for f in fm)):
        return None
    su = r.get("suites")
    if "suites" in r and (alg != "X-Wing" or not isinstance(su, list) or not su
                          or not all(type(x) in (int, float) and x in (2, 3, 4, 5) for x in su)):
        return None
    cv = r.get("codebook_version")
    if "codebook_version" in r and not (type(cv) in (int, float) and cv in range(1, 256)):
        return None
    return KeyRecord(kid, pk, alg, r.get("agent_id", ""), r.get("owner", ""), r.get("registered_at", ""), r.get("expires_at"),
                     r.get("revoked_at"), list(fm) if isinstance(fm, list) else None, r.get("compromised_since"),
                     # Informational: a shape this version does not know is ignored, never a refusal.
                     r["vernot_custody"] if check_key_custody(r.get("vernot_custody")) else None)


def _hashes(v: Any) -> Optional[list[bytes]]:
    """A proof as the log writes it: a list of 32 byte hashes in lowercase hex. None for anything else."""
    if not isinstance(v, list) or not all(isinstance(h, str) and _HEX64.match(h) for h in v):
        return None
    return [bytes.fromhex(h) for h in v]


class RevocationFeedClient:
    """Applies revocation feed pages in order. `revoked` maps key_id to revoked_at; `compromised`
    to the earliest compromised_since logged for it. Refuses a page that is not consistent with the
    last accepted one, a replayed older checkpoint, or one older than max_checkpoint_age_ms."""

    def __init__(self, log_pk: bytes, origin: str = DEFAULT_REVOCATION_LOG_ORIGIN, *,
                 max_checkpoint_age_ms: float = FEED_CHECKPOINT_MAX_AGE_MS, now: Optional[Callable[[], float]] = None):
        self._pk, self._origin = log_pk, origin
        self._max_age, self._now = max_checkpoint_age_ms, now or _now
        self._last: Optional[Checkpoint] = None
        self.revoked: dict[str, str] = {}
        self.compromised: dict[str, str] = {}
        #: Checked custody proofs in the log: custody_sha256 to its first logged_at (custody_log.check_custody_in_feed).
        self.custody: dict[str, str] = {}

    @property
    def size(self) -> int:
        return self._last.size if self._last else 0

    @property
    def last_synced_at(self) -> Optional[str]:
        return self._last.time if self._last else None

    def apply(self, feed: Any) -> tuple[bool, str]:
        """(True, "") when the page was applied, else (False, reason)."""
        cp = verify_checkpoint(feed.get("checkpoint"), self._pk, self._origin) if isinstance(feed, dict) and isinstance(feed.get("checkpoint"), str) else None
        if cp is None:
            return False, "bad_checkpoint"
        assert isinstance(feed, dict)
        t, now = _ms(cp.time), self._now()
        if not math.isfinite(t) or t > now + FEED_CLOCK_SKEW_MS:
            return False, "bad_checkpoint_time"
        if now - t > self._max_age:
            return False, "stale_checkpoint"
        if self._last and t < _ms(self._last.time):
            return False, "stale_checkpoint"
        if feed.get("since") != self.size or isinstance(feed.get("since"), bool):
            return False, "wrong_since"
        if cp.size < self.size:
            return False, "log_shrank"
        try:
            if self._last and self._last.size > 0:
                cons = _hashes(feed.get("consistency"))
                if cons is None or not verify_consistency(self._last.size, cp.size, self._last.root, cp.root, cons):
                    return False, "inconsistent"
            entries = feed.get("entries")
            if not isinstance(entries, list) or len(entries) != cp.size - self.size:
                return False, "missing_entries"
            parsed: list[dict[str, Any]] = []
            for i, e in enumerate(entries):
                if not isinstance(e, dict) or e.get("index") != self.size + i:
                    return False, "out_of_order"
                proof = _hashes(e.get("proof"))
                if not isinstance(e.get("entry"), str) or proof is None or not verify_inclusion(
                        leaf_hash(e["entry"].encode("utf-8")), e["index"], cp.size, proof, cp.root):
                    return False, "not_included"
                try:
                    v = parse_ijson(e["entry"])
                    if jcs(v) != e["entry"]:
                        return False, "bad_entry"
                except Exception:
                    return False, "bad_entry"
                parsed.append(v)
        except ValueError:
            return False, "inconsistent"
        for e, v in zip(entries, parsed):
            c = parse_custody_log_entry(e["entry"])
            if c is not None:
                self.custody.setdefault(c["custody_sha256"], c["logged_at"])
            if not isinstance(v, dict) or v.get("type") != "revocation":
                continue
            kid = v.get("key_id")
            if kid not in self.revoked:
                self.revoked[kid] = v.get("revoked_at")
            if "compromised_since" in v:  # a later entry can only move compromised_since earlier
                cur, nxt = self.compromised.get(kid), str(v["compromised_since"])
                key = lambda s: m if math.isfinite(m := _ms(s)) else -math.inf  # noqa: E731
                if cur is None or key(nxt) < key(cur):
                    self.compromised[kid] = nxt
        self._last = cp
        return True, ""
