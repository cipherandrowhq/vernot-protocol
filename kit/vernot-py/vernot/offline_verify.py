# SPDX-License-Identifier: Apache-2.0
"""Offline receipt checks for `vernot verify`: show a receipt is good from files you saved, with
no network, after the stamp service is gone. Same checks, statuses and codes as the TypeScript
`vernot verify` command.

- trust.json: the attester and receipt log public keys (with origins), the registry key, the
  signers' key records, an optional revocation feed snapshot, and optional TSA pins and Rekor key.
  The answer of GET /api/vernot/trust-keys is a valid trust.json; add `signers` to it.
- snapshot.json (optional): a registry snapshot for offline and air gapped checks (spec 12.4.1,
  draft): signed key records plus the whole revocation feed under a signed, dated checkpoint. With a
  max age, load_trust refuses (fails closed) a snapshot that is too old or does not verify.
- receipts: as the stamp answer gave them ({attestation, signature, inclusion, checkpoint}).
- wires: the signed messages. The service never had them for blind stamps, so only you do.
- anchors: the records of GET /api/vernot/anchors, optionally with consistency proofs.

A receipt's status is "ok", "ok, wire missing", "wire mismatch", or a failure code.
"""
from __future__ import annotations

import base64
import hashlib
import math
import re
import time
from dataclasses import dataclass, field
from typing import Any, Optional

from .witness import Witness, meets_witness_quorum, now_seconds
from .anchor import ANCHOR_MAX_AGE_MS, DEFAULT_TSA_PINS, AnchorCheck, RekorTrust, anchored_checkpoint, verify_anchor
from .stamp_policy import check_receipt_policy
from .blind import BLIND_REQUEST, BLIND_RULE_SET, blind_digest_hex, blind_request_of
from .receipts import (
    ATTEST_MMD_MS, Checkpoint, TrustedLog, _key_trusted_at, _ms, _revocation_cutoff, attestation_leaf,
    attestation_signature_ok, check_attestation_shape, inspect_wire, leaf_hash, log_id_of, verify_checkpoint,
    verify_consistency, verify_inclusion, verify_receipt,
)
from .custody_log import CUSTODY_LOG_REASONS, check_custody_in_feed
from .registry_feed import DEFAULT_REVOCATION_LOG_ORIGIN, RevocationFeedClient, verify_signed_record
from .verify import KeyRecord, StaticKeyResolver, sha256_hex

__all__ = [
    "TrustError", "Trust", "load_trust", "parse_max_age", "Anchors", "load_anchors", "verify_one", "WireIndex", "verify_folder",
    "format_line",
]

_FAR = float(2**53 - 1)


class TrustError(Exception):
    """trust.json is missing a required key, or a key does not check out."""


def _b64any(s: Any) -> bytes:
    """Base64 or base64url, padding optional."""
    if not isinstance(s, str):
        raise ValueError("not a string")
    t = re.sub(r"[\t\n\f\r ]", "", s).replace("-", "+").replace("_", "/").rstrip("=")
    if len(t) % 4 == 1:
        raise ValueError("bad base64")
    return base64.b64decode(t + "=" * (-len(t) % 4), validate=True)


# ─── trust.json ─────────────────────────────────────────────────────────────


@dataclass
class Trust:
    attesters: list[KeyRecord]
    logs: list[TrustedLog]
    signers: dict[str, KeyRecord]
    feed_checked_at: Optional[str] = None  # revocations after this time are not known here
    pins: list[str] = field(default_factory=list)
    min_tsa: int = 2
    rekor: Optional[RekorTrust] = None
    warnings: list[str] = field(default_factory=list)  # a signer record that did not check out is left out, not fatal


def _earliest(a: Optional[str], b: Optional[str]) -> Optional[str]:
    if a and b:
        return a if _ms(a) <= _ms(b) else b
    return a or b or None


def parse_max_age(s: str) -> Optional[float]:
    """"90s", "45m", "24h", "7d" (or a bare number of seconds) as milliseconds; None if not a positive duration."""
    m = re.fullmatch(r"([0-9]{1,9})([smhd]?)", s.strip()) if isinstance(s, str) else None
    if not m:
        return None
    n = int(m.group(1)) * {"": 1, "s": 1, "m": 60, "h": 3600, "d": 86400}[m.group(2)] * 1000
    return float(n) if n > 0 else None


_FEED_REASONS = {
    "stale_checkpoint": "older than the max age",
    "bad_checkpoint": "checkpoint not signed by the pinned revocation log key",
    "bad_checkpoint_time": "checkpoint dated in the future",
}


def load_trust(j: Any, *, snapshot: Any = None, max_age_ms: Optional[float] = None, now_ms: Optional[float] = None) -> Trust:
    """Reads trust.json (parsed). Raises TrustError when a required key is missing or does not check out.

    `snapshot` is a registry snapshot (signed key records plus the revocation feed) checked against the
    registry and revocation_log keys pinned in trust.json; it needs `max_age_ms`. With `max_age_ms`, a
    revocation feed whose checkpoint is older than that is refused (fail closed)."""
    if not isinstance(j, dict):
        raise TrustError("trust.json: not a JSON object")
    if j.get("signers") is not None and not isinstance(j["signers"], list):
        raise TrustError("trust.json: signers is not a list")
    if max_age_ms is not None and not (math.isfinite(max_age_ms) and max_age_ms > 0):
        raise TrustError("max age must be a positive duration")
    if snapshot is not None:
        if not isinstance(snapshot, dict):
            raise TrustError("snapshot: not a JSON object")
        if max_age_ms is None:
            raise TrustError("snapshot: a max age is required")
        if not snapshot.get("revocation_feed"):
            raise TrustError("snapshot: no revocation_feed")
        if j.get("revocation_feed"):
            raise TrustError("snapshot: trust.json has its own revocation_feed; give one or the other")
        reg0, rl0 = j.get("registry"), j.get("revocation_log")
        if not (isinstance(reg0, dict) and reg0.get("public_key")) or not (isinstance(rl0, dict) and rl0.get("public_key")):
            raise TrustError("snapshot: trust.json must pin the registry and revocation_log keys")
        ss = snapshot.get("signers")
        if ss is not None and not isinstance(ss, list):
            raise TrustError("snapshot: signers is not a list")
        rpk = _b64any(reg0["public_key"])
        for i, s in enumerate(ss or []):
            if not isinstance(s, dict) or not s.get("record") or not isinstance(s.get("signature"), str):
                raise TrustError(f"snapshot: signer {i} is not a signed record")
            try:
                ok = verify_signed_record(s, rpk, (s.get("record") or {}).get("key_id"), _ms(s.get("issued_at")), _FAR)
            except Exception:
                ok = None
            if ok is None:
                raise TrustError(f"snapshot: signer {i}: registry signature does not check out")
        j = {**j, "signers": [*(j.get("signers") or []), *(ss or [])], "revocation_feed": snapshot["revocation_feed"]}
    if max_age_ms is not None and not j.get("revocation_feed"):
        raise TrustError("max age: trust.json has no revocation_feed to date")
    warnings: list[str] = []

    def lst(many: str, one: str) -> list[Any]:
        m = j.get(many)
        return [*(m if isinstance(m, list) else []), *([j[one]] if j.get(one) else [])]

    attesters = []
    for i, a in enumerate(lst("attesters", "attester")):
        try:
            pk = _b64any(a.get("public_key"))
        except Exception:
            raise TrustError(f"trust.json: attester {i}: public_key is not base64") from None
        kid = sha256_hex(pk)
        if a.get("key_id") and a["key_id"] != kid:
            raise TrustError(f"trust.json: attester {i}: key_id does not match public_key")
        attesters.append(KeyRecord(kid, pk, "ML-DSA-44", "attester", "attester", "1970-01-01T00:00:00.000Z",
                                   a.get("expires_at"), a.get("revoked_at"), None, a.get("compromised_since") or None))
    if not attesters:
        raise TrustError("trust.json: no attester key (attester or attesters)")
    logs = []
    for i, lg in enumerate(lst("receipt_logs", "receipt_log")):
        if not isinstance(lg.get("origin"), str) or not lg["origin"]:
            raise TrustError(f"trust.json: receipt log {i}: origin missing")
        try:
            pk = _b64any(lg.get("public_key"))
        except Exception:
            raise TrustError(f"trust.json: receipt log {i}: public_key is not base64") from None
        logs.append(TrustedLog(pk, lg["origin"], lg.get("revoked_at"), lg.get("compromised_since")))
    if not logs:
        raise TrustError("trust.json: no receipt log key (receipt_log or receipt_logs)")

    reg = j.get("registry") if isinstance(j.get("registry"), dict) else None
    registry_pk = _b64any(reg["public_key"]) if reg and reg.get("public_key") else None
    signers: dict[str, KeyRecord] = {}
    for i, s in enumerate(j.get("signers") or []):
        try:
            if isinstance(s, dict) and (s.get("record") or isinstance(s.get("record"), (dict, list))) and isinstance(s.get("signature"), str):
                if registry_pk is None:
                    warnings.append(f"signer {i}: signed record but trust.json has no registry key; skipped")
                    continue
                # Judged as of when the registry signed it: a saved record is older than 5 minutes by design.
                rec = verify_signed_record(s, registry_pk, (s.get("record") or {}).get("key_id"), _ms(s.get("issued_at")), _FAR)
                if rec is None:
                    warnings.append(f"signer {i}: registry signature does not check out; skipped")
                    continue
            else:
                pk = _b64any(s.get("public_key"))
                kid = sha256_hex(pk)
                if s.get("key_id") and s["key_id"] != kid:
                    warnings.append(f"signer {i}: key_id does not match public_key; skipped")
                    continue
                fm = s.get("formats")
                rec = KeyRecord(kid, pk, s.get("algorithm") or "ML-DSA-44", "signer", "signer",
                                s.get("registered_at") or "1970-01-01T00:00:00.000Z", s.get("expires_at"), s.get("revoked_at"),
                                list(fm) if fm else None, s.get("compromised_since") or None)
            signers[rec.key_id] = rec
        except Exception as e:
            warnings.append(f"signer {i}: {e}; skipped")

    # The revocation feed snapshot can only make a key less trusted: earliest cutoff wins.
    feed_checked_at = None
    feed = j.get("revocation_feed")
    if feed:
        rl = j.get("revocation_log") if isinstance(j.get("revocation_log"), dict) else None
        if not rl or not rl.get("public_key"):
            raise TrustError("trust.json: revocation_feed needs revocation_log (its public key and origin)")
        strict = max_age_ms is not None
        now = now_ms if now_ms is not None else time.time() * 1000
        client = RevocationFeedClient(_b64any(rl["public_key"]), rl.get("origin") or DEFAULT_REVOCATION_LOG_ORIGIN,
                                      max_checkpoint_age_ms=max_age_ms if strict else _FAR, now=lambda: now)
        where = "snapshot" if snapshot is not None else "trust.json"
        for page in feed if isinstance(feed, list) else [feed]:
            ok, reason = client.apply(page)
            if not ok:
                if strict and reason in _FEED_REASONS:
                    raise TrustError(f"{where}: revocation_feed refused, {_FEED_REASONS[reason]} ({reason})")
                raise TrustError(f"{where}: revocation_feed does not check out ({reason})")
        feed_checked_at = client.last_synced_at
        # Custody never changes a verdict (spec 12.2.1), so a proof the public log does not hold is a warning.
        for rec in signers.values():
            c = check_custody_in_feed(rec.key_id, rec.vernot_custody, client.custody, feed_checked_at)
            if c is not None and not c.ok and c.reason != "custody_not_checked":
                warnings.append(f"signer {rec.key_id[:16]}: {CUSTODY_LOG_REASONS[c.reason or '']} ({c.reason})")
        # The attester key is a registry record too (spec 10.4): its revocation is in the same feed.
        for rec in [*signers.values(), *attesters]:
            rev = client.revoked.get(rec.key_id)
            if rev is None:
                continue
            cs = client.compromised.get(rec.key_id)
            rec.revoked_at = _earliest(rec.revoked_at, rev)
            rec.compromised_since = _earliest(rec.compromised_since, cs if cs is not None else rev)
    pins = j["tsa_pins"] if isinstance(j.get("tsa_pins"), list) and j["tsa_pins"] else [p[1] for p in DEFAULT_TSA_PINS]
    mt = j.get("min_tsa")
    min_tsa = mt if type(mt) is int and mt >= 1 else 2
    rk = j.get("rekor") if isinstance(j.get("rekor"), dict) else None
    rekor = RekorTrust(_b64any(rk["anchor_spki"]), rk.get("rekor_key") or None) if rk and rk.get("anchor_spki") else None
    return Trust(attesters, logs, signers, feed_checked_at, pins, min_tsa, rekor, warnings)


# ─── anchors.json ───────────────────────────────────────────────────────────


@dataclass
class Anchors:
    records: list[dict[str, Any]]
    proofs: list[dict[str, Any]]


def load_anchors(j: Any) -> Anchors:
    """GET /api/vernot/anchors answers ({anchors: [...], proofs?: [...]}) or a list of records."""
    if isinstance(j, list):
        return Anchors(j, [])
    j = j if isinstance(j, dict) else {}
    return Anchors(j["anchors"] if isinstance(j.get("anchors"), list) else [], j["proofs"] if isinstance(j.get("proofs"), list) else [])


# ─── one receipt ────────────────────────────────────────────────────────────


def _log_for(trust: Trust, log_id: str) -> Optional[TrustedLog]:
    return next((lg for lg in trust.logs if log_id_of(lg.public_key) == log_id), None)


def _receipt_leaf(r: dict[str, Any]) -> bytes:
    return leaf_hash(attestation_leaf(r["attestation"], r["batch"] if "batch" in r else r["signature"]))


def _check_without_wire(receipt: Any, trust: Trust, audit_record: bool = False) -> tuple[Optional[Checkpoint], str]:
    """Everything verify_receipt checks except the message itself: (checkpoint, "") or (None, reason)."""
    a = receipt.get("attestation") if isinstance(receipt, dict) else None
    if not check_attestation_shape(a) or isinstance(receipt.get("signature"), str) == ("batch" in receipt):
        return None, "invalid_message"
    assert isinstance(a, dict) and isinstance(receipt, dict)
    rec = next((r for r in trust.attesters if r.key_id == a["attester_key_id"]), None)
    if rec is None:
        return None, "key_unknown"
    at = _ms(a["attested_at"])
    if not math.isfinite(at):
        return None, "invalid_message"
    st = _key_trusted_at(rec, at)
    if st != "active":
        return None, f"key_{st}"
    if not attestation_signature_ok(receipt, rec.public_key):
        return None, "bad_signature"
    log = _log_for(trust, a["log_id"])
    if log is None:
        return None, "log_unknown"
    cp = verify_checkpoint(receipt["checkpoint"], log.public_key, log.origin) if isinstance(receipt.get("checkpoint"), str) else None
    if cp is None:
        return None, "bad_checkpoint"
    inc = receipt.get("inclusion")
    if not isinstance(inc, dict) or inc.get("tree_size") != cp.size or isinstance(inc.get("tree_size"), bool) or not isinstance(inc.get("hashes"), list):
        return None, "bad_inclusion"
    try:
        path = [_b64any(h) for h in inc["hashes"]]
    except Exception:
        return None, "bad_inclusion"
    if not verify_inclusion(_receipt_leaf(receipt), a["log_index"], cp.size, path, cp.root):
        return None, "bad_inclusion"
    cp_ms = _ms(cp.time)
    if at > cp_ms:
        return None, "bad_inclusion"
    if not audit_record:
        if cp_ms - at > ATTEST_MMD_MS:
            return None, "bad_timestamp"
        srec = trust.signers.get(a["signer_key_id"])
        if srec is None:
            return None, "signer_key_unknown"
        ss = _key_trusted_at(srec, cp_ms)
        if ss != "active":
            return None, f"signer_key_{ss}"
    # A checkpoint at or after the log key's revocation is refused, as verify_receipt does (spec 10.4).
    log_cut = _revocation_cutoff(log.revoked_at, log.compromised_since)
    if log_cut is not None and not cp_ms < log_cut:
        return None, "log_revoked"
    # After a revoked attester or log key the log's own time is not trusted (spec 10.4); no pins here.
    # verify_one may still accept it with an anchor dated before the revocation (_rescue_by_anchor).
    if _revocation_cutoff(rec.revoked_at, rec.compromised_since) is not None or log_cut is not None:
        return None, "unanchored_after_revocation"
    return cp, ""


def _holds_leaf(receipt: dict[str, Any], cp: Checkpoint, acp: Checkpoint, proofs: list[dict[str, Any]]) -> bool:
    """The leaf at log_index is in the anchored tree: same tree, or a consistency proof between them."""
    if receipt["attestation"]["log_index"] >= acp.size:
        return False
    if acp.size == cp.size:
        return acp.root == cp.root
    small, big = (acp, cp) if acp.size < cp.size else (cp, acp)
    # Logs of different shards can share sizes, so any proof with these sizes may be the one.
    for p in proofs:
        if not isinstance(p, dict) or p.get("from") != small.size or p.get("to") != big.size or not isinstance(p.get("hashes"), list):
            continue
        try:
            if verify_consistency(small.size, big.size, small.root, big.root, [_b64any(h) for h in p["hashes"]]):
                return True
        except Exception:
            continue
    return False


def _date_by_anchors(receipt: dict[str, Any], cp: Checkpoint, trust: Trust, anchors: Anchors, cache: dict[Any, AnchorCheck],
                     min_tsa: Optional[int] = None) -> dict[str, Any]:
    """Dates a receipt by the earliest anchor whose checkpoint holds its leaf (spec 10.6).
    min_tsa overrides trust.min_tsa (the revocation rescue asks for at least two)."""
    m = trust.min_tsa if min_tsa is None else min_tsa
    a = receipt["attestation"]
    log = _log_for(trust, a["log_id"])
    assert log is not None
    at = _ms(a["attested_at"])
    best: Optional[dict[str, Any]] = None
    first: list[Optional[str]] = [None]

    def note(r: str) -> None:
        if first[0] is None or first[0] == "no_checkpoint":
            first[0] = r

    for rec in anchors.records:
        key = id(rec) if m == trust.min_tsa else (id(rec), m)
        if key not in cache:
            cache[key] = verify_anchor(rec, trust.pins, m, trust.rekor)
        chk = cache[key]
        if not chk.ok or not chk.anchored_at:
            note(chk.reason or "invalid")
            continue
        acp = anchored_checkpoint(rec, log.public_key, log.origin)
        if acp is None:
            if first[0] is None:
                first[0] = "no_checkpoint"
            continue
        if not _holds_leaf(receipt, cp, acp, anchors.proofs):
            note("bad_inclusion")
            continue
        ms = _ms(chk.anchored_at)
        if not ms >= at:
            note("before_attestation")
            continue
        if best is not None and _ms(best["anchored_at"]) <= ms:
            continue
        best = {"ok": True}
        if isinstance(rec, dict) and rec.get("id") is not None:
            best["anchor_id"] = rec["id"]
        best["anchored_at"] = chk.anchored_at
        if chk.ots is not None:
            best["ots_pending"] = list(chk.ots.pending)
            best["ots_command"] = f"ots verify -d {rec['digest']} anchor-{_js_str(rec['id']) if rec.get('id') is not None else rec['digest'][:12]}.ots"
    if best is None:
        return {"ok": False, "reason": (first[0] or "no_checkpoint") if anchors.records else "none_given"}
    # The first anchor after the merge comes within the MMD plus one anchoring period.
    if _ms(best["anchored_at"]) - at > ATTEST_MMD_MS + ANCHOR_MAX_AGE_MS:
        return {**best, "ok": False, "reason": "too_late"}
    return best


def _js_str(v: Any) -> str:
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def _rescue_by_anchor(receipt: dict[str, Any], trust: Trust, anchors: Optional[Anchors],
                      cache: Optional[dict[Any, AnchorCheck]]) -> Optional[tuple[Checkpoint, str]]:
    """After an attester or log key revocation the log's own time proves nothing (spec 10.4). An
    anchor dated by at least two outside TSAs before the earliest cutoff, over a checkpoint holding
    the leaf, does. Returns (checkpoint, anchor time). Called only when the revocation was the last refusal."""
    if anchors is None or not anchors.records:
        return None
    a = receipt["attestation"]
    rec = next((r for r in trust.attesters if r.key_id == a["attester_key_id"]), None)
    log = _log_for(trust, a["log_id"])
    if rec is None or log is None:
        return None
    cp = verify_checkpoint(receipt["checkpoint"], log.public_key, log.origin) if isinstance(receipt.get("checkpoint"), str) else None
    if cp is None:
        return None
    cuts = [c for c in (_revocation_cutoff(rec.revoked_at, rec.compromised_since), _revocation_cutoff(log.revoked_at, log.compromised_since)) if c is not None]
    if not cuts:
        return None
    anchor = _date_by_anchors(receipt, cp, trust, anchors, cache if cache is not None else {}, max(trust.min_tsa, 2))
    if not anchor.get("ok") or not _ms(anchor["anchored_at"]) < min(cuts):
        return None
    return cp, anchor["anchored_at"]


def verify_one(receipt: Any, wire: Optional[bytes], trust: Trust, *, anchors: Optional[Anchors] = None,
               require_anchor: bool = False, anchor_cache: Optional[dict[Any, AnchorCheck]] = None,
               require_witness: Optional[tuple[list[Witness], int]] = None, policy: Optional[dict[str, Any]] = None,
               audit_record: bool = False) -> dict[str, Any]:
    """Checks one receipt. With a wire: the full check of verify_receipt (the wire must be the one
    attested). Without one: everything except the message, reported as "ok, wire missing".
    With audit_record (and no wire) the receipt is judged as an entry in an audit record: the signer key's status
    is the one the attester signed at the time, and a checkpoint from over 24 hours after the stamp is reported
    as "late_checkpoint" instead of refused.
    Returns the report as a dict (the JSON the command prints)."""
    a = receipt.get("attestation") if isinstance(receipt, dict) else None
    base: dict[str, Any] = {}
    if check_attestation_shape(a):
        assert isinstance(a, dict)
        base = {"log_index": a["log_index"], "attested_at": a["attested_at"], "signer_key_id": a["signer_key_id"],
                "message_sha256": a["message_sha256"], "blind": a["rule_set"] == BLIND_RULE_SET}
    if wire is not None:
        v = verify_receipt(receipt, wire, StaticKeyResolver(trust.attesters), trust.logs,
                           signer_resolver=StaticKeyResolver(trust.signers.values()))
        rescued = _rescue_by_anchor(receipt, trust, anchors, anchor_cache) if not v.ok and v.reason == "unanchored_after_revocation" else None
        if not v.ok and rescued is None:
            if v.reason == "message_mismatch":
                return {"status": "wire mismatch", "code": "message_mismatch", **base}
            return {"status": v.reason, "code": v.reason, **base}
        assert isinstance(a, dict) and isinstance(receipt, dict)
        log = _log_for(trust, a["log_id"])
        assert log is not None
        cp = verify_checkpoint(receipt["checkpoint"], log.public_key, log.origin)
        assert cp is not None
        trusted_time = rescued[1] if rescued is not None else cp.time
        status = "ok"
        all_passed = v.all_passed if v.ok else all(r == "pass" for r in a["results"].values())
    else:
        cpo, reason = _check_without_wire(receipt, trust, audit_record)
        trusted_time = cpo.time if cpo is not None else None
        if cpo is None and reason == "unanchored_after_revocation":
            rescued = _rescue_by_anchor(receipt, trust, anchors, anchor_cache)
            if rescued is not None:
                cpo, trusted_time = rescued
        if cpo is None:
            return {"status": reason, "code": reason, **base}
        assert isinstance(a, dict)
        cp, status, all_passed = cpo, "ok, wire missing", all(r == "pass" for r in a["results"].values())
    out: dict[str, Any] = {"status": status, **base, "trusted_time": trusted_time, "all_checks_passed": all_passed}
    if wire is None and audit_record and _ms(cp.time) - _ms(a["attested_at"]) > ATTEST_MMD_MS:
        out["late_checkpoint"] = True
    ph = (a.get("ext") or {}).get("vernot.policy_sha256") if isinstance(a.get("ext"), dict) else None
    if isinstance(ph, str):
        if wire is not None:
            # A blind stamp's rules were judged on the blind request, so a full wire is turned into one first.
            pw = wire
            if a["rule_set"] == BLIND_RULE_SET and wire[:1] != bytes([BLIND_REQUEST]):
                srec = trust.signers.get(a["signer_key_id"])
                try:
                    pw = blind_request_of(wire, srec.public_key) if srec else wire
                except Exception:
                    pw = wire
            out["policy"] = check_receipt_policy(receipt, pw, policy)
            if out["policy"]["policy"] in ("mismatch", "rule_broken"):
                code = f"policy_{out['policy']['policy']}"
                return {**out, "status": code, "code": code}
        else:
            out["policy"] = {"policy": "needs_wire", "sha256": ph}
    if require_witness is not None and not meets_witness_quorum(receipt["checkpoint"], require_witness[0], require_witness[1], now_seconds()):
        return {**out, "status": "witness_missing", "code": "witness_missing"}
    if anchors is not None and anchors.records:
        out["anchor"] = _date_by_anchors(receipt, cp, trust, anchors, anchor_cache if anchor_cache is not None else {})
    elif require_anchor:
        out["anchor"] = {"ok": False, "reason": "none_given"}
    if require_anchor and not out.get("anchor", {}).get("ok"):
        reason = out.get("anchor", {}).get("reason")
        code = "unanchored" if reason == "none_given" else f"anchor_{reason}"
        return {**out, "status": code, "code": code}
    return out


# ─── wires: match by digest ─────────────────────────────────────────────────


class WireIndex:
    """Indexes wires by SHA-256 of the bytes, and lazily by blind digest SHA-256(mu) per signer key."""

    def __init__(self, wires: dict[str, bytes]):
        self._wires = dict(wires)
        self._full: dict[str, str] = {}
        self._blind_by: dict[str, dict[str, str]] = {}
        for name, w in self._wires.items():
            self._full[hashlib.sha256(w).hexdigest()] = name
            if w[:1] == bytes([BLIND_REQUEST]):  # a saved blind request is matched by its mu directly
                try:
                    self._full[blind_digest_hex(w)] = name
                except ValueError:
                    pass

    def __len__(self) -> int:
        return len(self._wires)

    def names(self) -> list[str]:
        return list(self._wires)

    def bytes(self, name: str) -> Optional[bytes]:
        return self._wires.get(name)

    def find(self, receipt: Any, trust: Trust) -> Optional[str]:
        """The name of the wire whose digest the receipt holds, or None."""
        a = receipt.get("attestation") if isinstance(receipt, dict) else None
        if not isinstance(a, dict) or not isinstance(a.get("message_sha256"), str):
            return None
        hit = self._full.get(a["message_sha256"])
        if hit:
            return hit
        if a.get("rule_set") != BLIND_RULE_SET:
            return None
        signer = trust.signers.get(a.get("signer_key_id"))  # type: ignore[arg-type]
        if signer is None:
            return None
        idx = self._blind_by.get(signer.key_id)
        if idx is None:
            idx = {}
            for name, w in self._wires.items():
                if w[:1] == bytes([BLIND_REQUEST]):
                    continue
                try:
                    if inspect_wire(w).signer_key_id != signer.key_id:
                        continue
                    idx[blind_digest_hex(blind_request_of(w, signer.public_key))] = name
                except Exception:
                    continue  # not a wire for this signer
            self._blind_by[signer.key_id] = idx
        return idx.get(a["message_sha256"])


def verify_folder(receipts: list[tuple[str, Any]], wires: WireIndex, trust: Trust, *, anchors: Optional[Anchors] = None,
                  require_anchor: bool = False, require_witness: Optional[tuple[list[Witness], int]] = None,
                  policy: Optional[dict[str, Any]] = None) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Checks every (file name, parsed receipt or None) pair. A wire whose file name matches the
    receipt's (stem before the first dot, e.g. 42.receipt.json and 42.wire) is checked against it;
    otherwise wires match by digest. Returns (results, summary)."""
    cache: dict[Any, AnchorCheck] = {}

    def stem(f: str) -> str:
        return re.sub(r"^.*[\\/]", "", f).split(".")[0]

    by_stem = {stem(n): n for n in wires.names()}
    results: list[dict[str, Any]] = []
    for file, receipt in receipts:
        if receipt is None:
            results.append({"file": file, "status": "invalid_receipt_file", "code": "invalid_receipt_file"})
            continue
        name = wires.find(receipt, trust) or by_stem.get(stem(file))  # a same-named wire that does not match: wire mismatch
        rep = verify_one(receipt, wires.bytes(name) if name else None, trust, anchors=anchors, require_anchor=require_anchor, anchor_cache=cache, require_witness=require_witness, policy=policy)
        results.append({"file": file, **rep, **({"wire": name} if name else {})})
    summary = {"total": len(results), "ok": 0, "wire_missing": 0, "wire_mismatch": 0, "failed": 0, "anchored": 0}
    for x in results:
        s = x["status"]
        summary["ok" if s == "ok" else "wire_missing" if s == "ok, wire missing" else "wire_mismatch" if s == "wire mismatch" else "failed"] += 1
        if x.get("anchor", {}).get("ok"):
            summary["anchored"] += 1
    return results, summary


def format_line(r: dict[str, Any]) -> str:
    """One line per receipt, for people."""
    bits = [r.get("file") or "receipt", r["status"]]
    if r.get("log_index") is not None:
        bits.append(f"log_index {r['log_index']}")
    if r.get("attested_at"):
        bits.append(f"attested {r['attested_at']}")
    anc = r.get("anchor")
    if anc and anc.get("ok"):
        bits.append(f"anchored {anc.get('anchored_at')}")
    elif anc and r["status"].startswith("ok"):
        bits.append(f"anchor not checked: {anc.get('reason')}")
    pol = r.get("policy")
    if pol and pol["policy"] != "none":
        extra = ""
        if "checked" in pol:
            extra = f" (re-ran {', '.join(pol['checked'])}" + (f"; not re-run: {', '.join(pol['unchecked'])}" if pol["unchecked"] else "") + ")"
        bits.append(f"stamp rules {pol['policy']}{extra}")
    if r.get("all_checks_passed") is False:
        bits.append("note: the stamp recorded a failed check")
    return "  ".join(bits)
