# SPDX-License-Identifier: Apache-2.0
"""Grant revocation across companies (spec 12.8.1). Mirrors src/vernot/grantRevocation.ts.

The issuer of a grant signs a revocation of it; a registry records it and answers status lookups
with a signed answer. A receiver checks every grant of a chain before it acts:

    rev = revoke_grant(jane, grant)                                  # POST to /api/vernot/grant-revocations
    status = registry_grant_status(base_url, registry_public_key)
    check_message_delegation(msg, key_id, action, resolver, trusted_roots=[jane.key_id], grant_status=status)

Without grant_status, VERNOT Cloud is asked (grant_status_default.py).
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
import time
import urllib.error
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
                          now: Optional[Callable[[], int]] = None, cache_ms: int = 30_000, timeout_s: float = 10,
                          stale_ms: int = 0, retry_ms: int = 0) -> GrantStatusCheck:
    """A grant_status check over a VERNOT registry. Caches revoked for good, active for at most cache_ms
    (never above 5 minutes), and never uses a cached active answer for a chain with live_status.

    stale_ms: while the registry cannot be reached, go on using an active answer until it is this old (at most 5 minutes).
    retry_ms: after a lookup that could not reach the registry, do not ask again for this long. Never applies to live_status."""
    look = registry_lookup(base_url, registry_public_key, fetch, now, cache_ms, timeout_s, stale_ms, retry_ms)

    def check(issuer: str, grant_id: str, fresh: bool) -> str:
        return look(issuer, grant_id, fresh)[0]
    check.blocking = True  # check_policy_async runs it in a thread
    return check


def _is_registry_error(e: urllib.error.HTTPError) -> bool:
    """The registry's own errors are JSON with an `error`; a proxy that blocks it sends something else."""
    try:
        return isinstance(json.loads(e.read(10_000)).get("error"), str)
    except Exception:
        return False


def registry_lookup(base_url: str, registry_public_key: bytes, fetch: Optional[Callable[[str], Any]] = None,
                    now: Optional[Callable[[], int]] = None, cache_ms: int = 30_000, timeout_s: float = 10,
                    stale_ms: int = 0, retry_ms: int = 0, per_root_per_minute: int = 0) -> Callable[..., tuple[str, str]]:
    """registry_grant_status that also says why there is no answer: "down" (the registry could not be asked), "busy" (it
    answered that it can't say now), "odd" (it answered that it does not know the address) or "". Mirrors registryLookup in
    TypeScript.

    per_root_per_minute: lookups one root grant may cause in a minute. Its holder can make child grants without end, and the
    registry counts them all against this receiver. 0: no limit."""
    clock = now or (lambda: int(time.time() * 1000))
    cache_ms = min(cache_ms, GRANT_STATUS_MAX_AGE_MS)
    base = base_url.rstrip("/")
    stale_ms = min(stale_ms, GRANT_STATUS_MAX_AGE_MS)
    cache: dict[str, tuple[str, float, float]] = {}
    retry_at = [0]
    lock = threading.Lock()  # lookups run in threads

    def _read(url: str) -> Any:
        req = urllib.request.Request(url, headers=with_user_agent({"accept": "application/json"}))
        with urllib.request.urlopen(req, timeout=timeout_s) as r:  # noqa: S310 (https URL from configuration)
            return json.loads(r.read().decode("utf-8"))

    def _get(url: str) -> Any:
        """_read with a limit on the whole lookup: urlopen's own covers neither the name lookup nor a slow body."""
        box: list[tuple[bool, Any]] = []

        def run() -> None:
            try:
                box.append((True, _read(url)))
            except Exception as e:
                box.append((False, e))
        th = threading.Thread(target=run, daemon=True, name="vernot-grant-status")
        th.start()
        th.join(timeout_s)
        if not box:
            raise TimeoutError("grant status lookup")
        ok, out = box[0]
        if not ok:
            raise out
        return out

    get = fetch or _get
    minute = [0]
    per_root: dict[str, int] = {}
    began: dict[str, float] = {}  # when a lookup of a grant began

    def check(issuer: str, grant_id: str, fresh: bool, root: Optional[str] = None) -> tuple[str, str]:
        k, t = f"{issuer}/{grant_id}", clock()
        hit = cache.get(k)
        if hit and (hit[0] == "revoked" or (not fresh and t < hit[1])):
            return hit[0], ""

        def failed(why: str) -> tuple[str, str]:
            held = cache.get(k)  # read again: another lookup may have seen a cancellation meanwhile
            if held and held[0] == "revoked":
                return "revoked", why
            return ("active" if not fresh and held and clock() - held[2] < stale_ms else "unavailable"), why

        if not fresh and t < retry_at[0]:
            return failed("down")
        # One lookup at a time for a grant with a known answer: while it runs, other calls go on with that answer.
        if not fresh and hit and t - hit[2] < stale_ms and t - began.get(k, float("-inf")) < timeout_s * 1000:
            return "active", ""
        if per_root_per_minute and root is not None:
            with lock:
                if t // 60_000 != minute[0]:
                    minute[0] = t // 60_000
                    per_root.clear()
                if per_root.get(root, 0) >= per_root_per_minute:
                    return failed("")
                per_root[root] = per_root.get(root, 0) + 1
        began[k] = t
        try:
            return look_up(k, t, issuer, grant_id, fresh, failed)
        finally:
            if began.get(k) == t:
                began.pop(k, None)

    def look_up(k: str, t: int, issuer: str, grant_id: str, fresh: bool, failed: Callable[[str], tuple[str, str]]) -> tuple[str, str]:
        try:
            url = f"{base}/api/vernot/grant-revocations/{urllib.parse.quote(issuer, safe='')}/{urllib.parse.quote(grant_id, safe='')}"
        except UnicodeError:
            return failed("")
        # Only a registry that is out of reach pauses the lookups of other grants. Whoever makes a grant picks its id,
        # so an answer about one odd id must not.
        try:
            body = get(url)
        except Exception as e:
            answered = isinstance(e, urllib.error.HTTPError) and _is_registry_error(e)
            if isinstance(e, urllib.error.HTTPError) and e.code in (400, 404, 414):
                return failed("odd" if answered else "")
            retry_at[0] = clock() + retry_ms
            return failed("busy" if answered else "down")
        s = read_grant_status(body, registry_public_key, issuer, grant_id, clock(),
                              GRANT_STATUS_FRESH_MS if fresh else GRANT_STATUS_MAX_AGE_MS)
        if s == "unavailable":
            return failed("")
        retry_at[0] = 0
        issued = parse_ts(body["issued_at"])
        with lock:
            held = cache.get(k)
            if held and held[0] == "revoked":  # a cancellation is final
                return "revoked", ""
            # An active answer is cached until its own issued_at + 5 minutes at the latest, not from when it
            # arrived: otherwise an answer near its limit would be served for cache_ms past it. Same as TS.
            cache[k] = (s, float("inf") if s == "revoked" else min(t + cache_ms, issued + GRANT_STATUS_MAX_AGE_MS), issued)
            if len(cache) > 10_000:
                cache.pop(next(iter(cache)), None)
        return s, ""

    return check
