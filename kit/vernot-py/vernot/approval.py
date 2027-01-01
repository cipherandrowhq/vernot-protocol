# SPDX-License-Identifier: Apache-2.0
"""Human approvals (spec 12.10). Mirrors src/vernot/approval.ts.

A person's sign-off on one agent action, signed by the person's own key or by a key acting under
their delegation grant (scope "approve:<action>"). The approval names the agent, the action and
the SHA-256 of exactly what was approved (in a trail, the tool call record's wire_sha256), so it
cannot be moved to another call. It holds hashes only: no arguments, no note text.

    call = trail.call("c1", "transfer_funds", {"to": "acct_9", "amount": 900})
    a = sign_approval(jane, agent=bot.key_id, action="mcp:tool:transfer_funds", target=call["wire_sha256"])
    trail.approval("c1", a)
    verify_trail(records, peers, approvals={"approvers": [jane.key_id], "require": ["transfer_funds"]})
"""
from __future__ import annotations

import hashlib
import os
import re
import time
from typing import Any, Callable, Iterable, Optional, Union

from .delegation import _trusted_at, parse_chain, sign_with_context, verify_delegation, verify_with_context
from .jcs import is_ijson_value, jcs, utf16_len
from .message import iso_ms, parse_ts
from .verify import UNAVAILABLE, KeyRecord, KeyResolver, resolve_key

__all__ = [
    "APPROVAL_CONTEXT", "sign_approval", "verify_approval", "parse_approval", "approval_hash", "action_target", "note_hash",
]

APPROVAL_CONTEXT = b"vernot-approval-v1"
MAX_APPROVAL_LIFETIME_MS = 7 * 24 * 3600 * 1000
APPROVAL_SKEW_MS = 30_000
APPROVE_SCOPE_PREFIX = "approve:"

_TS_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z\Z")
_HEX64 = re.compile(r"^[0-9a-f]{64}\Z")
_ACTION_RE = re.compile(r"^[a-z0-9_-]+(:[^\s\ufeff:*]+)*\Z")
_METHOD_RE = re.compile(r"^[a-z0-9_-]{1,64}\Z")
_FIELDS = {"vernot_approval", "id", "approver", "principal", "decision", "action", "agent", "target", "trail",
           "reason_sha256", "method", "signed_at", "expires_at", "chain", "sig"}

Approval = dict
Approvers = Union[Iterable[str], Callable[[KeyRecord], bool]]


def _sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def _signing_bytes(a: Approval) -> bytes:
    return jcs({k: v for k, v in a.items() if k != "sig"}).encode("utf-8")


def approval_hash(a: Approval) -> str:
    """SHA-256 (hex) of an approval's JCS text, signature included: what a trail record signs."""
    return _sha(jcs(a).encode("utf-8"))


def action_target(action: str, args: Any) -> str:
    """SHA-256 (hex) of {action, args} in JCS: a target for an approval given outside a trail."""
    return _sha(jcs({"action": action, "args": args}).encode("utf-8"))


def note_hash(note: str) -> str:
    """SHA-256 (hex) of a note, for reason_sha256."""
    return _sha(note.encode("utf-8"))


def _is_ts(v: Any) -> bool:
    if not isinstance(v, str) or not _TS_RE.match(v):
        return False
    try:
        parse_ts(v)
        return True
    except Exception:
        return False


def _shape_problem(a: Any) -> Optional[str]:
    if not isinstance(a, dict):
        return "approval is not an object"
    for k in a:
        if k not in _FIELDS:
            return f"unknown field {k}"
    if a.get("vernot_approval") != 1 or isinstance(a.get("vernot_approval"), bool):
        return "vernot_approval must be 1"
    if not isinstance(a.get("id"), str) or not 1 <= utf16_len(a["id"]) <= 128:
        return "bad id"
    for k in ("approver", "agent", "target"):
        if not isinstance(a.get(k), str) or not _HEX64.match(a[k]):
            return f"bad {k}"
    if "principal" in a and (not isinstance(a["principal"], str) or utf16_len(a["principal"]) > 512):
        return "bad principal"
    if a.get("decision") not in ("approved", "denied"):
        return "bad decision"
    if not isinstance(a.get("action"), str) or utf16_len(a["action"]) > 256 or not _ACTION_RE.match(a["action"]):
        return "bad action"
    if "trail" in a and (not isinstance(a["trail"], str) or not 1 <= utf16_len(a["trail"]) <= 128):
        return "bad trail"
    if "reason_sha256" in a and (not isinstance(a["reason_sha256"], str) or not _HEX64.match(a["reason_sha256"])):
        return "bad reason_sha256"
    if "method" in a and (not isinstance(a["method"], str) or not _METHOD_RE.match(a["method"])):
        return "bad method"
    if not _is_ts(a.get("signed_at")):
        return "bad signed_at"
    if "expires_at" in a:
        if not _is_ts(a["expires_at"]):
            return "bad expires_at"
        life = parse_ts(a["expires_at"]) - parse_ts(a["signed_at"])
        if not 0 < life <= MAX_APPROVAL_LIFETIME_MS:
            return "lifetime must be above 0 and at most 7 days"
    if not is_ijson_value(a):
        return "not I-JSON"
    if "chain" in a and (not isinstance(a["chain"], list) or parse_chain(jcs(a["chain"])) is None):
        return "bad chain"
    if not isinstance(a.get("sig"), str):
        return "bad sig"
    return None


def parse_approval(v: Any) -> Optional[Approval]:
    """The approval if it is well formed, else None."""
    return None if _shape_problem(v) else v


def sign_approval(approver, agent: str, action: str, target: str, decision: str = "approved", *, trail: Optional[str] = None,
                  reason: Optional[str] = None, reason_sha256: Optional[str] = None, method: Optional[str] = None,
                  principal: Optional[str] = None, ttl_ms: Optional[int] = None, chain: Optional[list[dict]] = None,
                  now: Optional[Callable[[], int]] = None) -> Approval:
    """Signs a person's decision on one action. `approver` is the person's Identity, or a key that holds
    their grant for "approve:<action>" (pass the grants as chain). reason is hashed; the text is not kept."""
    if reason is not None and reason_sha256 is not None:
        raise ValueError("sign_approval: give reason or reason_sha256, not both")
    t = now() if now else int(time.time() * 1000)
    body: Approval = {"vernot_approval": 1, "id": f"apv_{os.urandom(16).hex()}", "approver": approver.key_id}
    if principal is not None:
        body["principal"] = principal
    body.update({"decision": decision, "action": action, "agent": agent, "target": target})
    if trail is not None:
        body["trail"] = trail
    rh = note_hash(reason) if reason is not None else reason_sha256
    if rh is not None:
        body["reason_sha256"] = rh
    if method is not None:
        body["method"] = method
    body["signed_at"] = iso_ms(t)
    if ttl_ms is not None:
        body["expires_at"] = iso_ms(t + ttl_ms)
    elif chain:  # under a grant chain the approval always expires, by default when the first grant does (at most 7 days)
        body["expires_at"] = iso_ms(min([t + MAX_APPROVAL_LIFETIME_MS] + [parse_ts(g["expires_at"]) for g in chain]))
    if chain is not None:
        body["chain"] = list(chain)
    problem = _shape_problem({**body, "sig": ""})
    if problem:
        raise ValueError(f"sign_approval: {problem}")
    if chain and chain[-1].get("subject") != approver.key_id:
        raise ValueError("sign_approval: the last grant is not for this key")
    if chain and parse_ts(body["expires_at"]) > min(parse_ts(g["expires_at"]) for g in chain):
        raise ValueError("sign_approval: ttl_ms runs past a grant's expires_at")
    from .verify import b64url
    return {**body, "sig": b64url(sign_with_context(approver, _signing_bytes(body), APPROVAL_CONTEXT))}


def _fail(reason: str, detail: str = "") -> dict:
    return {"ok": False, "reason": reason, **({"detail": detail} if detail else {})}


def verify_approval(a: Any, resolver: KeyResolver, approvers: Approvers, *, at: Optional[int] = None,
                    action_at: Optional[int] = None, expect: Optional[dict] = None) -> dict:
    """Spec 12.10: checks shape, signer, signature, time and the fields in expect (agent, action,
    target, decision, trail). A trusted "denied" approval is {"ok": True, "decision": "denied"};
    pass expect={"decision": "approved"} to refuse it. at: time to judge keys at (default now).
    action_at: when the action runs, for the expiry check (default at)."""
    at = int(time.time() * 1000) if at is None else at
    action_at = at if action_at is None else action_at
    problem = _shape_problem(a)
    if problem:
        return _fail("approval_invalid", problem)
    for k, want in (expect or {}).items():
        if want is not None and a.get(k) != want:
            return _fail("approval_mismatch", k)
    rec = resolve_key(resolver, a["approver"])
    if rec is UNAVAILABLE:
        return _fail("unavailable")
    if rec is None:
        return _fail("approval_untrusted", "approver key unknown")
    if rec.key_id != a["approver"] or _sha(rec.public_key) != a["approver"]:
        return _fail("approval_untrusted", "approver record does not match")
    if not _trusted_at(rec, at):
        return _fail("approval_untrusted", "approver key not active")
    root, principal = a["approver"], a.get("principal")
    if "chain" in a:
        d = verify_delegation(a["chain"], a["approver"], {"action": APPROVE_SCOPE_PREFIX + a["action"]}, resolver, approvers,
                              at=parse_ts(a["signed_at"]))
        if not d["ok"]:
            if d["reason"] == "unavailable":
                return _fail("unavailable")
            return _fail("approval_untrusted", d["reason"] + (f": {d['detail']}" if d.get("detail") else ""))
        for g in a["chain"]:  # the grants must still be usable now, not only when the approval was signed
            r = resolve_key(resolver, g["issuer"])
            if r is UNAVAILABLE:
                return _fail("unavailable")
            if r is None or not _trusted_at(r, at):
                return _fail("approval_untrusted", "grant issuer key not active")
        # signed_at is the approver's own claim: an approval under grants must also expire by the time they do,
        # or a delegate whose grant ran out could backdate signed_at and approve forever.
        if "expires_at" not in a:
            return _fail("approval_untrusted", "an approval under a grant chain needs expires_at")
        if parse_ts(a["expires_at"]) > parse_ts(d["expires_at"]):
            return _fail("approval_untrusted", "expires_at is after a grant's expires_at")
        root, principal = d["root_key_id"], d.get("principal", principal)
    else:
        trusted = approvers(rec) if callable(approvers) else rec.key_id in set(approvers)
        if not trusted:
            return _fail("approval_untrusted", "approver is not trusted")
    if not verify_with_context(rec, a["sig"], _signing_bytes(a), APPROVAL_CONTEXT):
        return _fail("approval_signature")
    if parse_ts(a["signed_at"]) > at + APPROVAL_SKEW_MS:
        return _fail("approval_expired", "signed in the future")
    if "expires_at" in a and action_at >= parse_ts(a["expires_at"]):
        return _fail("approval_expired")
    out = {"ok": True, "decision": a["decision"], "approver": a["approver"], "root_key_id": root}
    if principal is not None:
        out["principal"] = principal
    if "method" in a:
        out["method"] = a["method"]
    if "expires_at" in a:
        out["expires_at"] = a["expires_at"]
    return out


MAX_QUORUM_RECORDS = 64


def check_approval_quorum(records: Any, rule: Any, resolver: KeyResolver, *, expect: dict, at: Optional[int] = None,
                          action_at: Optional[int] = None) -> dict:
    """Spec 12.10: an action that needs rule["n"] different people out of the key ids in rule["of"].
    Two records are two people only when they share no key (trusted key, signer or grant holder). Records that fail a check are ignored; a
    trusted approver's "denied" fails the quorum, and so does a record whose key cannot be looked up.
    expect must name agent, action and target."""
    n, of = (rule.get("n"), rule.get("of")) if isinstance(rule, dict) else (None, None)
    ok_rule = (isinstance(n, int) and not isinstance(n, bool) and isinstance(of, list) and 1 <= n <= len(of) <= 64
               and all(isinstance(k, str) and re.match(r"^[0-9a-f]{64}\Z", k) for k in of) and len(set(of)) == len(of))
    if not ok_rule or not isinstance(records, list):
        return {"ok": False, "reason": "quorum_rule_invalid"}
    if len(records) > MAX_QUORUM_RECORDS:
        return {"ok": False, "reason": "quorum_too_many_records"}
    if not all((expect or {}).get(k) for k in ("agent", "action", "target")):
        return {"ok": False, "reason": "quorum_target_missing"}
    want = {k: v for k, v in expect.items() if k != "decision"}
    approved: list[list[str]] = []
    for a in records:
        r = verify_approval(a, resolver, of, at=at, action_at=action_at, expect=want)
        if not r["ok"]:
            if r["reason"] == "unavailable":
                return {"ok": False, "reason": "unavailable"}
            continue
        if r["decision"] == "denied":
            return {"ok": False, "reason": "quorum_denied", "denied_by": r["root_key_id"]}
        approved.append(list(dict.fromkeys([r["root_key_id"], *(g["subject"] for g in a.get("chain") or []), r["approver"]])))
    # Shortest chain first, so a person's own approval always counts before one made under a grant.
    used: set[str] = set()
    people: list[str] = []
    for keys in sorted(approved, key=lambda k: (len(k), k)):
        if used.isdisjoint(keys):
            used.update(keys)
            people.append(keys[0])
    if len(people) < n:
        return {"ok": False, "reason": "quorum_not_met", "have": len(people), "need": n}
    return {"ok": True, "approvers": sorted(people)}
