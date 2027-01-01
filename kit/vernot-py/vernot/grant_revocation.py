# SPDX-License-Identifier: Apache-2.0
"""Grant revocation across companies (spec 12.8.1). Mirrors src/vernot/grantRevocation.ts.

The issuer of a grant signs a revocation of it; a registry records it and answers status lookups
with a signed answer. A receiver checks every grant of a chain before it acts:

    rev = revoke_grant(jane, grant)                                  # POST to /api/vernot/grant-revocations
    status = registry_grant_status(base_url, registry_public_key)
    check_message_delegation(msg, key_id, action, resolver, trusted_roots=[jane.key_id], grant_status=status)
"""
from __future__ import annotations

import hashlib
import json
import re
import time
import urllib.parse
import urllib.request
from typing import Any, Callable, Optional, Union

from . import mldsa44
from ._http import with_user_agent
from .delegation import GrantStatusCheck, sign_with_context, verify_with_context
from .jcs import is_ijson_value, jcs, utf16_len
from .message import iso_ms, parse_ts
from .verify import UNAVAILABLE, KeyResolver, b64url, from_b64url, resolve_key

__all__ = [
    "GRANT_REVOCATION_CONTEXT", "GRANT_STATUS_CONTEXT", "revoke_grant", "verify_grant_revocation", "sign_grant_status",
    "read_grant_status", "registry_grant_status",
]

GRANT_REVOCATION_CONTEXT = b"vernot-grant-revocation-v1"
GRANT_STATUS_CONTEXT = b"vernot-grant-status-v1"
GRANT_STATUS_MAX_AGE_MS = 300_000
GRANT_STATUS_FRESH_MS = 5_000
_FUTURE_SKEW_MS = 30_000
_TS_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z\Z")
_HEX64 = re.compile(r"^[0-9a-f]{64}\Z")
_FIELDS = {"vernot_grant_revocation", "issuer", "grant_id", "revoked_by", "signed_at", "reason_sha256", "sig"}


def _ok_ts(v: Any) -> bool:
    if not isinstance(v, str) or not _TS_RE.match(v):
        return False
    try:
        parse_ts(v)
        return True
    except Exception:
        return False


def _bytes(r: dict) -> bytes:
    return jcs({k: v for k, v in r.items() if k != "sig"}).encode("utf-8")


def revoke_grant(signer, grant: Union[dict, str], reason: Optional[str] = None,
                 now: Optional[Callable[[], int]] = None, issuer: Optional[str] = None) -> dict:
    """Signs a revocation of `grant` (a grant or its id). The signer is the issuer, or another key
    of the same registered owner (then `revoked_by` names it, spec 12.8.1)."""
    g_issuer = grant.get("issuer") if isinstance(grant, dict) else None
    if issuer is not None and g_issuer is not None and issuer != g_issuer:
        raise ValueError("revoke_grant: issuer does not match the grant")
    who = g_issuer or issuer or signer.key_id
    body: dict = {"vernot_grant_revocation": 1, "issuer": who,
                  "grant_id": grant["id"] if isinstance(grant, dict) else grant}
    if who != signer.key_id:
        body["revoked_by"] = signer.key_id
    body["signed_at"] = iso_ms(now() if now else int(time.time() * 1000))
    if reason is not None:
        body["reason_sha256"] = hashlib.sha256(reason.encode("utf-8")).hexdigest()
    problem = revocation_shape_problem({**body, "sig": ""})
    if problem:
        raise ValueError(f"revoke_grant: {problem}")
    return {**body, "sig": b64url(sign_with_context(signer, _bytes(body), GRANT_REVOCATION_CONTEXT))}


def revocation_shape_problem(v: Any) -> Optional[str]:
    if not isinstance(v, dict):
        return "not an object"
    for k in v:
        if k not in _FIELDS:
            return f"unknown field {k}"
    if v.get("vernot_grant_revocation") != 1 or isinstance(v.get("vernot_grant_revocation"), bool):
        return "vernot_grant_revocation must be 1"
    if not isinstance(v.get("issuer"), str) or not _HEX64.match(v["issuer"]):
        return "bad issuer"
    if not isinstance(v.get("grant_id"), str) or not 1 <= utf16_len(v["grant_id"]) <= 128:
        return "bad grant_id"
    if "revoked_by" in v and (not isinstance(v["revoked_by"], str) or not _HEX64.match(v["revoked_by"])
                              or v["revoked_by"] == v["issuer"]):
        return "bad revoked_by"
    if not _ok_ts(v.get("signed_at")):
        return "bad signed_at"
    if "reason_sha256" in v and (not isinstance(v["reason_sha256"], str) or not _HEX64.match(v["reason_sha256"])):
        return "bad reason_sha256"
    if not isinstance(v.get("sig"), str) or len(v["sig"]) > 8192:
        return "bad sig"
    if not is_ijson_value(v):
        return "not I-JSON"
    return None


def verify_grant_revocation(v: Any, resolver: KeyResolver) -> dict:
    """{"ok": True, "revocation", "record"} or {"ok": False, "reason": invalid|unknown_key|bad_signature|not_same_owner|unavailable}."""
    problem = revocation_shape_problem(v)
    if problem:
        return {"ok": False, "reason": "invalid", "detail": problem}
    rec = resolve_key(resolver, v["issuer"])
    if rec is UNAVAILABLE:
        return {"ok": False, "reason": "unavailable"}
    if rec is None or rec.key_id != v["issuer"] or hashlib.sha256(rec.public_key).hexdigest() != v["issuer"]:
        return {"ok": False, "reason": "unknown_key"}
    by = rec
    if "revoked_by" in v:
        t = resolve_key(resolver, v["revoked_by"])
        if t is UNAVAILABLE:
            return {"ok": False, "reason": "unavailable"}
        if t is None or t.key_id != v["revoked_by"] or hashlib.sha256(t.public_key).hexdigest() != v["revoked_by"]:
            return {"ok": False, "reason": "unknown_key", "detail": "revoked_by"}
        if getattr(t, "revoked_at", None):
            return {"ok": False, "reason": "unknown_key", "detail": "revoked_by key is revoked"}
        if not getattr(t, "owner", None) or t.owner != getattr(rec, "owner", None):
            return {"ok": False, "reason": "not_same_owner"}
        by = t
    if not verify_with_context(by, v["sig"], _bytes(v), GRANT_REVOCATION_CONTEXT):
        return {"ok": False, "reason": "bad_signature"}
    return {"ok": True, "revocation": v, "record": rec}


def sign_grant_status(status: dict, registry_seed: bytes, now_ms: Optional[int] = None) -> dict:
    """Registry side: a signed status answer (context vernot-grant-status-v1)."""
    body = {"status": status, "issued_at": iso_ms(int(time.time() * 1000) if now_ms is None else now_ms)}
    return {**body, "signature": b64url(mldsa44.sign(jcs(body).encode("utf-8"), registry_seed, GRANT_STATUS_CONTEXT))}


def read_grant_status(a: Any, registry_pk: bytes, issuer: str, grant_id: str, now_ms: int,
                      max_age_ms: int = GRANT_STATUS_MAX_AGE_MS) -> str:
    """"active", "revoked" or "unavailable" (anything wrong with the answer)."""
    if not isinstance(a, dict) or not isinstance(a.get("status"), dict) or not isinstance(a.get("signature"), str):
        return "unavailable"
    s, issued = a["status"], a.get("issued_at")
    if not _ok_ts(issued) or s.get("issuer") != issuer or s.get("grant_id") != grant_id or not isinstance(s.get("revoked"), bool):
        return "unavailable"
    if "revoked_at" in s and not _ok_ts(s["revoked_at"]):
        return "unavailable"
    try:
        ok = is_ijson_value(s) and mldsa44.verify(from_b64url(a["signature"]), jcs({"status": s, "issued_at": issued}).encode("utf-8"),
                            registry_pk, GRANT_STATUS_CONTEXT)
    except Exception:
        ok = False
    if not ok:
        return "unavailable"
    if s["revoked"]:
        return "revoked"  # a revocation never ends
    t = parse_ts(issued)
    if t > now_ms + _FUTURE_SKEW_MS or now_ms - t > max_age_ms:
        return "unavailable"
    return "active"


def registry_grant_status(base_url: str, registry_public_key: bytes, fetch: Optional[Callable[[str], Any]] = None,
                          now: Optional[Callable[[], int]] = None, cache_ms: int = 30_000) -> GrantStatusCheck:
    """A grant_status check over a VERNOT registry. Caches revoked for good, active for at most cache_ms
    (never above 5 minutes), and never uses a cached active answer for a chain with live_status."""
    clock = now or (lambda: int(time.time() * 1000))
    cache_ms = min(cache_ms, GRANT_STATUS_MAX_AGE_MS)
    base = base_url.rstrip("/")
    cache: dict[str, tuple[str, float]] = {}

    def _get(url: str) -> Any:
        req = urllib.request.Request(url, headers=with_user_agent({"accept": "application/json"}))
        with urllib.request.urlopen(req, timeout=10) as r:  # noqa: S310 (https URL from configuration)
            return json.loads(r.read().decode("utf-8"))

    get = fetch or _get

    def check(issuer: str, grant_id: str, fresh: bool) -> str:
        k, t = f"{issuer}/{grant_id}", clock()
        hit = cache.get(k)
        if hit and (hit[0] == "revoked" or (not fresh and t < hit[1])):
            return hit[0]
        try:
            body = get(f"{base}/api/vernot/grant-revocations/{urllib.parse.quote(issuer, safe='')}/{urllib.parse.quote(grant_id, safe='')}")
        except Exception:
            return "unavailable"
        s = read_grant_status(body, registry_public_key, issuer, grant_id, clock(),
                              GRANT_STATUS_FRESH_MS if fresh else GRANT_STATUS_MAX_AGE_MS)
        # An active answer is cached until its own issued_at + 5 minutes at the latest, not from when it
        # arrived: otherwise an answer near its limit would be served for cache_ms past it. Same as TS.
        if s == "revoked":
            cache[k] = (s, float("inf"))
        elif s == "active":
            cache[k] = (s, min(t + cache_ms, parse_ts(body["issued_at"]) + GRANT_STATUS_MAX_AGE_MS))
        return s

    return check
