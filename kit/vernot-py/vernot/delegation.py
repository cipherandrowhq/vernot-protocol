# SPDX-License-Identifier: Apache-2.0
"""Delegation grants (spec 12.8). Mirrors src/vernot/delegation.ts.

A person's key signs what an agent key may do, for how long and within which limits. Grants
chain (person -> agent -> sub-agent); each link can only narrow the one before it. The chain
travels in a signed message's metadata under "vernot.delegation_chain", so the agent's signature covers it.

    grant = issue_grant(jane, subject=bot.key_id, scope=["mcp:tool:transfer_funds"],
                        caveats=[{"type": "max", "field": "/amount", "value": 1000}])
    v = Vernot(bot, peers, delegation=[grant])            # every message carries the chain
    check_message_delegation(msg, key_id, {"action": "mcp:tool:transfer_funds", "args": args},
                             resolver, trusted_roots=[jane.key_id])
"""
from __future__ import annotations

import hashlib
import math
import os
import re
import time
from dataclasses import dataclass, replace
from typing import Any, Callable, Iterable, Optional, Union

from . import composite, mldsa44
from .mldsa_levels import LEVELS
from .jcs import IJsonError, finite, is_ijson_value, jcs, parse_ijson, utf16_len
from .message import iso_ms, parse_ts
from .verify import COMPOSITE, ML_DSA_44, UNAVAILABLE, KeyRecord, KeyResolver, b64url, from_b64url, resolve_key

__all__ = [
    "GRANT_CONTEXT", "DELEGATION_META_KEY", "MAX_CHAIN", "issue_grant", "verify_delegation", "check_message_delegation",
    "encode_chain", "parse_chain", "grant_hash", "scope_allows", "DelegationPolicy", "check_policy", "check_policy_async",
    "MemoryGrantLedger", "ARCHIVE_LEDGER", "ledger_key", "static_grant_status",
]

GRANT_CONTEXT = b"vernot-grant-v1"
DELEGATION_META_KEY = "vernot.delegation_chain"
MAX_CHAIN = 8
MAX_SCOPE = 64
MAX_CAVEATS = 32
MAX_GRANT_LIFETIME_MS = 7 * 24 * 3600 * 1000
GRANT_SKEW_MS = 30_000

_TS_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z\Z")
_HEX64 = re.compile(r"^[0-9a-f]{64}\Z")
_ACTION_RE = re.compile(r"^[a-z0-9_-]+(:[^\s\ufeff:*]+)*\Z")
_SCOPE_RE = re.compile(r"^(\*|[a-z0-9_-]+(:[^\s\ufeff:*]+)*(:\*)?)\Z")
_FIELDS = {"vernot_grant", "id", "issuer", "subject", "principal", "scope", "caveats", "not_before", "expires_at", "parent", "sig"}

Grant = dict  # the JSON object of spec 12.8
Roots = Union[Iterable[str], Callable[[KeyRecord], bool]]


def _signing_bytes(g: Grant) -> bytes:
    return jcs({k: v for k, v in g.items() if k != "sig"}).encode("utf-8")


def grant_hash(g: Grant) -> str:
    """SHA-256 (hex) of a grant's JCS text, signature included: what a child grant puts in `parent`."""
    return hashlib.sha256(jcs(g).encode("utf-8")).hexdigest()


def encode_chain(chain: list[Grant]) -> str:
    """The metadata value to put under "vernot.delegation_chain"."""
    return jcs(chain)


def _ts_ms(s: Any) -> Optional[int]:
    if not isinstance(s, str) or not _TS_RE.match(s):
        return None
    try:
        return parse_ts(s)
    except Exception:
        return None


def _is_str(v: Any) -> bool:
    return isinstance(v, str)


def _shape_problem(g: Any) -> Optional[str]:
    if not isinstance(g, dict):
        return "grant is not an object"
    for k in g:
        if k not in _FIELDS:
            return f"unknown field {k}"
    if g.get("vernot_grant") != 1 or isinstance(g.get("vernot_grant"), bool):
        return "vernot_grant must be 1"
    if not _is_str(g.get("id")) or not 1 <= utf16_len(g["id"]) <= 128:
        return "bad id"
    if not _is_str(g.get("issuer")) or not _HEX64.match(g["issuer"]):
        return "bad issuer"
    if not _is_str(g.get("subject")) or not _HEX64.match(g["subject"]):
        return "bad subject"
    if "principal" in g and (not _is_str(g["principal"]) or utf16_len(g["principal"]) > 512):
        return "bad principal"
    sc = g.get("scope")
    if not isinstance(sc, list) or not 1 <= len(sc) <= MAX_SCOPE:
        return "bad scope"
    for s in sc:
        if not _is_str(s) or utf16_len(s) > 256 or not _SCOPE_RE.match(s):
            return f"bad scope entry {s}"
    cv = g.get("caveats")
    if not isinstance(cv, list) or len(cv) > MAX_CAVEATS:
        return "bad caveats"
    for c in cv:
        if not isinstance(c, dict) or not _is_str(c.get("type")):
            return "bad caveat"
    nb, exp = _ts_ms(g.get("not_before")), _ts_ms(g.get("expires_at"))
    if nb is None:
        return "bad not_before"
    if exp is None:
        return "bad expires_at"
    if not 0 < exp - nb <= MAX_GRANT_LIFETIME_MS:
        return "lifetime must be above 0 and at most 7 days"
    if "parent" in g and (not _is_str(g["parent"]) or not _HEX64.match(g["parent"])):
        return "bad parent"
    if not _is_str(g.get("sig")):
        return "bad sig"
    if not is_ijson_value(g):  # jcs() raises on these, and the hash and the signature check both call it
        return "not I-JSON"
    return None


def issue_grant(issuer, subject: str, scope: list[str], caveats: Optional[list[dict]] = None, ttl_ms: int = 3_600_000,
                not_before: Optional[int] = None, principal: Optional[str] = None, parent: Optional[Grant] = None,
                now: Optional[Callable[[], int]] = None) -> Grant:
    """Signs a grant from `issuer` (an Identity) to `subject` (a key_id). Pass `parent` to extend a chain."""
    t = now() if now else int(time.time() * 1000)
    nb = t if not_before is None else not_before
    if parent is not None and parent.get("subject") != issuer.key_id:
        raise ValueError("issue_grant: the parent grant was not issued to this key")
    body: Grant = {"vernot_grant": 1, "id": f"grt_{os.urandom(16).hex()}", "issuer": issuer.key_id, "subject": subject}
    if principal is not None:
        body["principal"] = principal
    body.update({"scope": list(scope), "caveats": list(caveats or []), "not_before": iso_ms(nb), "expires_at": iso_ms(nb + ttl_ms)})
    if parent is not None:
        body["parent"] = grant_hash(parent)
    problem = _shape_problem({**body, "sig": ""})
    if problem:
        raise ValueError(f"issue_grant: {problem}")
    return {**body, "sig": b64url(sign_with_context(issuer, _signing_bytes(body), GRANT_CONTEXT))}


def sign_with_context(identity, data: bytes, context: bytes) -> bytes:
    """Signs bytes with an identity's key under a signing context: grants (12.8) and approvals (12.10)."""
    if identity.alg == COMPOSITE:
        return composite.sign(data, identity.secret_key, context)
    if identity.alg in LEVELS:
        return LEVELS[identity.alg].sign(data, identity.secret_key, context)
    return mldsa44.sign(data, identity.secret_key, context)


def verify_with_context(rec: KeyRecord, sig_b64: Any, data: bytes, context: bytes) -> bool:
    """Checks a base64url signature made by sign_with_context against a key record. False on any error."""
    try:
        sig = from_b64url(sig_b64)
    except Exception:
        return False
    try:
        if rec.algorithm == COMPOSITE:
            return composite.verify(sig, data, rec.public_key, context)
        if rec.algorithm == ML_DSA_44:
            return mldsa44.verify(sig, data, rec.public_key, context)
        if rec.algorithm in LEVELS:
            return LEVELS[rec.algorithm].verify(sig, data, rec.public_key, context)
    except Exception:
        return False
    return False


def parse_chain(v: Any) -> Optional[list[Grant]]:
    """Parses the "vernot.delegation_chain" metadata value. None when it is not a well-formed chain."""
    if not isinstance(v, str):
        return None
    try:
        arr = parse_ijson(v)
    except IJsonError:
        return None
    if not isinstance(arr, list) or not 1 <= len(arr) <= MAX_CHAIN:
        return None
    return arr if all(_shape_problem(g) is None for g in arr) else None


def scope_allows(scope: list[str], action: str) -> bool:
    return any(s == "*" or s == action or (s.endswith(":*") and action.startswith(s[:-1])) for s in scope)


def _scope_within(child: str, parent: list[str]) -> bool:
    if "*" in parent:
        return True
    if child == "*":
        return False
    if child.endswith(":*"):
        pre = child[:-1]
        return any(p == child or (p.endswith(":*") and pre.startswith(p[:-1])) for p in parent)
    return scope_allows(parent, child)


_MISSING = object()


def _pointer(doc: Any, path: str) -> Any:
    if path == "":
        return doc
    if not path.startswith("/"):
        return _MISSING
    cur = doc
    for raw in path[1:].split("/"):
        key = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(cur, list):
            # The length first: int() raises on thousands of digits.
            if not re.fullmatch(r"0|[1-9][0-9]*", key) or len(key) > len(str(len(cur))) or int(key) >= len(cur):
                return _MISSING
            cur = cur[int(key)]
        elif isinstance(cur, dict):
            if key not in cur:
                return _MISSING
            cur = cur[key]
        else:
            return _MISSING
    return cur


def _scalar(v: Any) -> bool:
    return v is None or isinstance(v, (str, bool, int, float))


def _same(a: Any, b: Any) -> bool:
    """Equality as in JavaScript ===: true is not 1, and 1 equals 1.0."""
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    if finite(a) and finite(b):
        return a == b
    return type(a) is type(b) and a == b


def check_caveat(c: dict, action: dict) -> str:
    """"ok", "fail" or "unknown" (a type this verifier does not implement, or malformed)."""
    t, f, args = c.get("type"), c.get("field"), action.get("args")
    if t in ("max", "min"):
        lim = c.get("value")
        if not _is_str(f) or not finite(lim):
            return "unknown"
        v = _pointer(args, f)
        if not finite(v):
            return "fail"
        return "ok" if (v <= lim if t == "max" else v >= lim) else "fail"
    if t == "eq":
        want = c.get("value", _MISSING)
        if not _is_str(f) or want is _MISSING or not _scalar(want):
            return "unknown"
        v = _pointer(args, f)
        return "ok" if v is not _MISSING and _scalar(v) and _same(v, want) else "fail"
    if t == "in":
        vals = c.get("values")
        if not _is_str(f) or not isinstance(vals, list) or not all(_scalar(x) for x in vals):
            return "unknown"
        v = _pointer(args, f)
        ok = v is not _MISSING and _scalar(v) and any(_same(v, x) for x in vals)
        return "ok" if ok else "fail"
    if t == "to":
        ids = c.get("key_ids")
        if not isinstance(ids, list) or not all(_is_str(x) for x in ids):
            return "unknown"
        return "ok" if action.get("recipient") in ids else "fail"
    return "unknown"


# Caveats that need more than the message to judge (spec 12.8.1, 12.8.2). check_caveat calls them unknown.
_STATEFUL = {"once", "budget", "live_status"}

# grant_status(issuer, grant_id, fresh) -> "active" | "revoked" | "unavailable" (spec 12.8.1)
GrantStatusCheck = Callable[[str, str, bool], str]


def ledger_key(g: Grant, index: int) -> str:
    """The ledger key of caveat `index` of a grant: SHA-256 of its signed text (no `sig`) and the index.

    Not the grant hash: one signature has several base64url spellings, so a key over `sig` would let
    the subject reset a `once` or `budget` by re-spelling it. Same as TS ledgerKey.
    """
    return f"{hashlib.sha256(_signing_bytes(g)).hexdigest()}:{index}"


class MemoryGrantLedger:
    """Receiver state for `once` and `budget` caveats (spec 12.8.2), in memory for one process.

    reserve() is all or nothing: every entry fits and all are recorded, or none is. Same as TS MemoryGrantLedger.
    """

    def __init__(self, now: Optional[Callable[[], int]] = None):
        import threading
        self._now = now or (lambda: int(time.time() * 1000))
        self._used: dict[str, tuple[float, int]] = {}
        self._lock = threading.Lock()

    def reserve(self, entries: list[dict]) -> str:
        with self._lock:
            t = self._now()
            for k in [k for k, (_, exp) in self._used.items() if exp <= t]:
                del self._used[k]
            nxt: dict[str, float] = {}
            for e in entries:
                cur = nxt.get(e["key"], self._used.get(e["key"], (0, 0))[0])
                if e["kind"] == "once":
                    if cur > 0:
                        return "exhausted"
                    nxt[e["key"]] = 1
                else:
                    total = cur + e["amount"]
                    if total > e["limit"]:
                        return "exhausted"
                    nxt[e["key"]] = total
            for e in entries:
                self._used[e["key"]] = (nxt[e["key"]], e["expires_at"])
            return "ok"


class _ArchiveLedger:
    """For archive checks (spec 11.4): once and budget were judged when the action was taken."""

    def reserve(self, entries: list[dict]) -> str:
        return "ok"


ARCHIVE_LEDGER = _ArchiveLedger()


def static_grant_status(revoked: Iterable[tuple[str, str]]) -> GrantStatusCheck:
    """A grant status check from a fixed list of revoked (issuer, grant_id) pairs."""
    s = {f"{i}/{g}" for i, g in revoked}
    return lambda issuer, grant_id, fresh: "revoked" if f"{issuer}/{grant_id}" in s else "active"


def _stateful_entry(g: Grant, j: int, action: dict) -> Any:
    c = g["caveats"][j]
    exp = parse_ts(g["expires_at"])
    if c.get("type") == "live_status":
        return "live" if len(c) == 1 else "unknown"
    if c.get("type") == "once":
        return {"key": ledger_key(g, j), "kind": "once", "expires_at": exp} if len(c) == 1 else "unknown"
    f, lim = c.get("field"), c.get("value")
    if not _is_str(f) or not finite(lim) or lim < 0:
        return "unknown"
    v = _pointer(action.get("args"), f)
    if not finite(v) or v < 0 or v > lim:
        return "fail"
    return {"key": ledger_key(g, j), "kind": "budget", "limit": lim, "amount": v, "expires_at": exp}


def _trusted_at(rec: KeyRecord, at: int) -> bool:
    cuts = [parse_ts(x) if _ts_ms(x) is not None else _rfc3339(x) for x in (rec.revoked_at, rec.compromised_since) if x]
    if cuts and not at < min(cuts):
        return False
    if rec.expires_at is not None:
        exp = _ts_ms(rec.expires_at)
        exp = exp if exp is not None else _rfc3339(rec.expires_at)
        if not at < exp:
            return False
    return True


def _rfc3339(s: str) -> float:
    from datetime import datetime
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000
    except Exception:
        return -math.inf


def _sig_ok(rec: KeyRecord, g: Grant) -> bool:
    return verify_with_context(rec, g["sig"], _signing_bytes(g), GRANT_CONTEXT)


def _fail(reason: str, detail: str = "") -> dict:
    return {"ok": False, "reason": reason, **({"detail": detail} if detail else {})}


def verify_delegation(chain: list[Grant], signer_key_id: str, action: dict, resolver: KeyResolver, trusted_roots: Roots,
                      at: Optional[int] = None, grant_status: Optional[GrantStatusCheck] = None, ledger: Any = None) -> dict:
    """Spec 12.8: whether `chain` lets `signer_key_id` take `action` ({"action", "args", "recipient"}).

    `grant_status` checks every grant for revocation (12.8.1); `ledger` records `once` and `budget` uses (12.8.2).
    Without them, a `live_status`, `once` or `budget` caveat fails closed.
    """
    at = int(time.time() * 1000) if at is None else at
    if not 1 <= len(chain) <= MAX_CHAIN:
        return _fail("delegation_invalid", "chain length")
    if not _is_str(action.get("action")) or not _ACTION_RE.match(action["action"]):
        return _fail("delegation_scope", "bad action name")
    roots = None if callable(trusted_roots) else set(trusted_roots)
    # Shape and links first, for the whole chain, before any key lookup or signature check.
    for i, g in enumerate(chain):
        problem = _shape_problem(g)
        if problem:
            return _fail("delegation_invalid", f"grant {i}: {problem}")
        if i == 0 and "parent" in g:
            return _fail("delegation_invalid", "first grant has a parent")
        if i > 0:
            p = chain[i - 1]
            if g.get("parent") != grant_hash(p):
                return _fail("delegation_invalid", f"grant {i}: parent hash")
            if g["issuer"] != p["subject"]:
                return _fail("delegation_invalid", f"grant {i}: issuer is not the parent's subject")
            if parse_ts(g["not_before"]) < parse_ts(p["not_before"]) or parse_ts(g["expires_at"]) > parse_ts(p["expires_at"]):
                return _fail("delegation_invalid", f"grant {i}: outlives its parent")
            if not all(_scope_within(s, p["scope"]) for s in g["scope"]):
                return _fail("delegation_invalid", f"grant {i}: widens scope")
    if chain[-1]["subject"] != signer_key_id:
        return _fail("delegation_invalid", "last grant is not for the signer")
    expires = math.inf
    fresh = False
    uses: list[dict] = []
    for i, g in enumerate(chain):
        rec = resolve_key(resolver, g["issuer"])
        if rec is UNAVAILABLE:
            return _fail("unavailable")
        if rec is None:
            return _fail("delegation_untrusted", f"grant {i}: issuer key unknown")
        if rec.key_id != g["issuer"] or hashlib.sha256(rec.public_key).hexdigest() != g["issuer"]:
            return _fail("delegation_untrusted", f"grant {i}: issuer record does not match")
        if i == 0 and not (trusted_roots(rec) if roots is None else rec.key_id in roots):
            return _fail("delegation_untrusted", "root issuer is not trusted")
        if not _trusted_at(rec, at):
            return _fail("delegation_untrusted", f"grant {i}: issuer key not active")
        if not _sig_ok(rec, g):
            return _fail("delegation_signature", f"grant {i}")
        if at + GRANT_SKEW_MS < parse_ts(g["not_before"]) or at >= parse_ts(g["expires_at"]):
            return _fail("delegation_expired", f"grant {i}")
        expires = min(expires, parse_ts(g["expires_at"]))
        if not scope_allows(g["scope"], action["action"]):
            return _fail("delegation_scope", f"grant {i}")
        for j, c in enumerate(g["caveats"]):
            if c.get("type") in _STATEFUL:
                e = _stateful_entry(g, j, action)
                if e == "unknown":
                    return _fail("delegation_caveat_unknown", f"grant {i}: {c.get('type')}")
                if e == "fail":
                    return _fail("delegation_caveat", f"grant {i}: {c.get('type')}")
                if e == "live":
                    fresh = True
                    if grant_status is None:
                        return _fail("delegation_caveat_unknown", f"grant {i}: live_status needs a status source")
                    continue
                if ledger is None:
                    return _fail("delegation_caveat_unknown", f"grant {i}: {c.get('type')} needs a ledger")
                uses.append(e)
                continue
            r = check_caveat(c, action)
            if r == "unknown":
                return _fail("delegation_caveat_unknown", f"grant {i}: {c.get('type')}")
            if r == "fail":
                return _fail("delegation_caveat", f"grant {i}: {c.get('type')}")
    if grant_status is not None:
        for i, g in enumerate(chain):
            try:
                st = grant_status(g["issuer"], g["id"], fresh)
            except Exception:
                st = "unavailable"
            if st == "revoked":
                return _fail("delegation_revoked", f"grant {i}")
            if st != "active":
                return _fail("unavailable", f"grant {i}: status")
    if uses:
        try:
            r = ledger.reserve(uses)
        except Exception:
            r = "unavailable"
        if r == "exhausted":
            return _fail("delegation_exhausted")
        if r != "ok":
            return _fail("unavailable", "ledger")
    out = {"ok": True, "root_key_id": chain[0]["issuer"], "grant_ids": [g["id"] for g in chain], "expires_at": iso_ms(int(expires))}
    if "principal" in chain[0]:
        out["principal"] = chain[0]["principal"]
    return out


def check_message_delegation(msg: dict, signer_key_id: str, action: dict, resolver: KeyResolver, trusted_roots: Roots,
                             required: bool = False, at: Optional[int] = None, grant_status: Union[GrantStatusCheck, str, None] = None,
                             ledger: Any = None) -> dict:
    """Checks the chain a verified message carries. With required=True a message without one fails.

    grant_status: how to learn that a grant was cancelled (spec 12.8.1): your own function, or "every", "risky", "warn" or
    "off". Left out, VERNOT Cloud is asked, which waits for the network: in async code use check_policy_async.
    With `at` more than 5 minutes ago, a check of an old record, it is not asked."""
    from .grant_status_default import grant_status_for
    meta = msg.get("metadata") or {}
    if DELEGATION_META_KEY not in meta:  # present but null is malformed, as in TypeScript
        return _fail("delegation_required") if required else {"ok": True, "none": True}
    raw = meta[DELEGATION_META_KEY]
    if raw is None:
        return _fail("delegation_invalid", "metadata is not a grant chain")
    chain = parse_chain(raw)
    if chain is None:
        return _fail("delegation_invalid", "metadata is not a grant chain")
    return verify_delegation(chain, signer_key_id, action, resolver, trusted_roots, at, grant_status_for(grant_status, action, chain, at), ledger)


@dataclass(frozen=True)
class DelegationPolicy:
    """What a wrapper (MCP, A2A) asks of incoming messages: a grant from one of `trusted_roots`. Same as TS DelegationPolicy."""
    trusted_roots: Roots
    required: bool = True  # refuse a message that carries no chain
    grant_status: Union[GrantStatusCheck, str, None] = None  # spec 12.8.1: your own function or a mode; None asks VERNOT Cloud
    ledger: Any = None  # spec 12.8.2

    def __post_init__(self) -> None:
        from .grant_status_default import check_grant_status_setting
        check_grant_status_setting(self.grant_status)


def check_policy(policy: DelegationPolicy, msg: dict, signer_key_id: str, action: str, args: Any, recipient: str,
                 resolver: KeyResolver, at: int) -> Optional[str]:
    """None when the message passes the policy, else the refusal reason."""
    d = check_message_delegation(msg, signer_key_id, {"action": action, "args": args, "recipient": recipient}, resolver,
                                 policy.trusted_roots, required=policy.required, at=at,
                                 grant_status=policy.grant_status, ledger=policy.ledger)
    return None if d.get("ok") else d.get("reason", "delegation_invalid")


async def check_policy_async(policy: DelegationPolicy, msg: dict, signer_key_id: str, action: str, args: Any, recipient: str,
                             resolver: KeyResolver, at: int) -> Optional[str]:
    """check_policy for async code: the lookup at VERNOT Cloud runs in a thread, so it never holds the event loop.
    A source from cloud_grant_status or registry_grant_status too. Your own grant_status, resolver and ledger are still called on the loop's thread."""
    from .grant_status_default import grant_status_for

    def judge(status: Union[GrantStatusCheck, str, None]) -> Optional[str]:
        return check_policy(replace(policy, grant_status=status), msg, signer_key_id, action, args, recipient, resolver, at)

    raw = (msg.get("metadata") or {}).get(DELEGATION_META_KEY)
    chain = parse_chain(raw) if raw is not None else None
    own = callable(policy.grant_status) and not getattr(policy.grant_status, "blocking", False)
    if own or chain is None:
        return judge(policy.grant_status)
    source = grant_status_for(policy.grant_status, {"action": action, "args": args, "recipient": recipient}, chain, at)
    if source is None:
        return judge("off")
    asked: list[bool] = []
    answers: dict[tuple[str, str], str] = {}

    def known(issuer: str, grant_id: str, fresh: bool) -> str:
        if (issuer, grant_id) not in answers:
            asked.append(fresh)
        return answers.get((issuer, grant_id), "unavailable")

    why = judge(known)  # everything but the status and the ledger, which comes after it
    if not asked:
        return why

    def look_up() -> None:
        for g in chain:
            s = answers[(g["issuer"], g["id"])] = source(g["issuer"], g["id"], asked[0])
            if s != "active":
                return  # refused already; the rest read as unavailable
    await _in_thread(look_up)
    return judge(known)


async def _in_thread(fn: Callable[[], None]) -> None:
    try:
        from anyio.to_thread import run_sync
    except ImportError:
        import asyncio
        await asyncio.to_thread(fn)
    else:
        await run_sync(fn)
