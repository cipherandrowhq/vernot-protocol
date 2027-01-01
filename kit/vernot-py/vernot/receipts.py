# SPDX-License-Identifier: Apache-2.0
"""Offline checks of receipt-log receipts (spec 10.4): Merkle proofs, signed checkpoints, receipts.

Port of the verifying side of the TypeScript SDK's receipts code (merkle, checkpoint and
attestation). A receipt = signed attestation + inclusion proof + signed checkpoint, so anyone
holding the wire, the attester's key record and the log's public key can check it without
asking the service that issued it.

    leaf hash = SHA256(0x00 || leaf)          (RFC 9162 2.1.1)
    node hash = SHA256(0x01 || left || right)

Outside anchors (TSA time-stamps and Rekor, spec 10.6) are checked by vernot.anchor and
vernot.offline_verify (the `vernot verify` command), not here: verify_receipt with
require_anchor=True always refuses with "unanchored".
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import math
import re
from dataclasses import dataclass, field
from typing import Any, Optional, Union

from . import bqe, mldsa44
from .blind import BLIND_REQUEST, BLIND_REQUEST_SIZE, BLIND_RULE_SET, KEY_ID_SIZE, MU_SIZE, blind_request_of
from .jcs import finite, jcs
from .message import VernotError, assert_signable, parse_ts
from .n import decode_body
from .verify import (
    ALG_FOR_NQ, COMPOSITE, FORMAT_NAME, ML_DSA_44, NQ_CTX, SIG_SIZE, UNAVAILABLE, KeyRecord, KeyResolver, _parse_rfc3339,
    _verify, b64url, from_b64url, key_allows_format, resolve_key, sha256_hex,
)

# Recipient-bound NQ versions a receipt may record (spec 10.4): v2 to v6.
_RECIPIENT_BOUND = {v: FORMAT_NAME[v] for v in NQ_CTX}


def signer_algorithm_for(format_name: str) -> str:
    """The key algorithm a signed format needs (spec 8.5, 8.8, 12.2)."""
    if format_name in ("NQ4", "BQE5"):
        return COMPOSITE
    if format_name == "NQ5":
        return "ML-DSA-65"
    if format_name == "NQ6":
        return "ML-DSA-87"
    return ML_DSA_44

__all__ = [
    "EMPTY_ROOT", "leaf_hash", "node_hash", "verify_inclusion", "verify_consistency",
    "CHECKPOINT_CONTEXT", "Checkpoint", "log_id_of", "verify_checkpoint",
    "ATTEST_CONTEXT", "ATTEST_MMD_MS", "TrustedLog", "PinnedCheckpoint", "ReceiptVerdict", "WireFacts",
    "check_attestation_shape", "attestation_leaf", "inspect_wire", "third_party_signature_check", "verify_receipt",
    "ATTEST_BATCH_CONTEXT", "ATTEST_BATCH_MAX", "batch_statement", "batch_leaf_hash", "attestation_signature_ok",
]

MAX_SAFE_INT = 2**53 - 1
_TS = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z\Z")
_HEX64 = re.compile(r"^[0-9a-f]{64}\Z")


def _safe_int(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and -MAX_SAFE_INT <= v <= MAX_SAFE_INT


# ─── Merkle proofs (RFC 9162) ───────────────────────────────────────────────

EMPTY_ROOT = hashlib.sha256(b"").digest()


def leaf_hash(leaf: bytes) -> bytes:
    return hashlib.sha256(b"\x00" + leaf).digest()


def node_hash(left: bytes, right: bytes) -> bytes:
    return hashlib.sha256(b"\x01" + left + right).digest()


def verify_inclusion(h: bytes, index: int, tree_size: int, proof: list[bytes], root: bytes) -> bool:
    """RFC 9162 2.1.3.2: does leaf hash `h` sit at `index` in a tree of `tree_size` leaves with this root?"""
    if not (_safe_int(index) and _safe_int(tree_size)) or index < 0 or index >= tree_size:
        return False
    fn, sn, r = index, tree_size - 1, h
    for p in proof:
        if len(p) != 32 or sn == 0:
            return False
        if fn & 1 or fn == sn:
            r = node_hash(p, r)
            if not fn & 1:
                while not fn & 1 and fn != 0:
                    fn >>= 1
                    sn >>= 1
        else:
            r = node_hash(r, p)
        fn >>= 1
        sn >>= 1
    return sn == 0 and hmac.compare_digest(r, root)


def verify_consistency(first: int, second: int, first_root: bytes, second_root: bytes, proof: list[bytes]) -> bool:
    """RFC 9162 2.1.4.2: is the tree of size `second` an append-only extension of the tree of size `first`?"""
    if not (_safe_int(first) and _safe_int(second)) or first < 0 or first > second:
        return False
    if first == 0:
        return len(proof) == 0 and hmac.compare_digest(first_root, EMPTY_ROOT)
    if first == second:
        return len(proof) == 0 and hmac.compare_digest(first_root, second_root)
    if any(len(p) != 32 for p in proof):
        return False
    path = [first_root, *proof] if first & (first - 1) == 0 else list(proof)
    if not path:
        return False
    fn, sn = first - 1, second - 1
    while fn & 1:
        fn >>= 1
        sn >>= 1
    fr = sr = path[0]
    for c in path[1:]:
        if sn == 0:
            return False
        if fn & 1 or fn == sn:
            fr, sr = node_hash(c, fr), node_hash(c, sr)
            if not fn & 1:
                while not fn & 1 and fn != 0:
                    fn >>= 1
                    sn >>= 1
        else:
            sr = node_hash(sr, c)
        fn >>= 1
        sn >>= 1
    return sn == 0 and hmac.compare_digest(fr, first_root) and hmac.compare_digest(sr, second_root)


# ─── Signed checkpoints (C2SP tlog-checkpoint, signed note) ─────────────────

CHECKPOINT_CONTEXT = b"vernot-checkpoint-v1"
_B64 = re.compile(r"^[A-Za-z0-9+/]*={0,2}\Z")
_SIG_LINE = re.compile(r"^— (\S+) ([A-Za-z0-9+/=]+)\Z")
_DIGITS = re.compile(r"^(0|[1-9][0-9]*)\Z")


@dataclass(frozen=True)
class Checkpoint:
    origin: str
    size: int
    root: bytes
    time: str  # the log's clock when it signed (spec 4 timestamp form)


def log_id_of(log_public_key: bytes) -> str:
    return sha256_hex(log_public_key)


def _from_b64(s: str) -> bytes:
    if not _B64.match(s) or len(s) % 4:
        raise ValueError("bad base64")
    return base64.b64decode(s, validate=True)


def _ts_ok(t: str) -> bool:
    try:
        parse_ts(t)
        return True
    except (VernotError, ValueError):
        return False


def _parse_body(body: str) -> Optional[Checkpoint]:
    lines = body.split("\n")
    if len(lines) != 5 or lines[4] != "":
        return None
    origin, size_s, root_s, time_line = lines[:4]
    if not origin or re.search(r"\s", origin) or not _DIGITS.match(size_s) or len(size_s) > 16:  # int() raises on thousands of digits
        return None
    size = int(size_s)
    if size > MAX_SAFE_INT:
        return None
    try:
        root = _from_b64(root_s)
    except ValueError:
        return None
    if len(root) != 32:
        return None
    m = re.match(r"^vernot-time (\S+)\Z", time_line)
    if not m or not _TS.match(m.group(1)) or not _ts_ok(m.group(1)):
        return None
    return Checkpoint(origin, size, root, m.group(1))


def verify_checkpoint(note: str, log_public_key: bytes, origin: str) -> Optional[Checkpoint]:
    """The checkpoint, or None if the note is malformed, the origin differs, or no signature line by
    this key verifies. Other signature lines (for example witnesses) are ignored."""
    if not isinstance(note, str):
        return None
    split = note.find("\n\n")
    if split < 0:
        return None
    body = note[:split + 1]
    cp = _parse_body(body)
    if cp is None or cp.origin != origin:
        return None
    sig_lines = note[split + 2:].split("\n")
    if sig_lines.pop() != "":
        return None
    key_hash = hashlib.sha256(log_public_key).digest()[:4]
    for line in sig_lines:
        m = _SIG_LINE.match(line)
        if not m:
            return None
        if m.group(1) != origin:
            continue
        try:
            blob = _from_b64(m.group(2))
        except ValueError:
            return None
        if len(blob) != 4 + mldsa44.SIG_SIZE or blob[:4] != key_hash:
            continue
        if mldsa44.verify(blob[4:], body.encode("utf-8"), log_public_key, CHECKPOINT_CONTEXT):
            return cp
    return None


# ─── Attestations ───────────────────────────────────────────────────────────

ATTEST_CONTEXT = b"vernot-attest-v1"
ATTEST_MMD_MS = 24 * 3600_000  # spec 10.4: the largest allowed maximum merge delay
_RULE_SET = re.compile(r"^[a-z0-9][a-z0-9._-]*@[0-9][0-9a-z.]*\Z")
_EXT_KEY = re.compile(r"^[a-z][a-z0-9_.]{0,63}\Z")
_KEYS = ["v", "attester_key_id", "message_sha256", "message_format", "signer_key_id", "recipient_key_id",
         "rule_set", "results", "attested_at", "log_id", "log_index"]


def _check_ext(ext: Any) -> bool:
    if not isinstance(ext, dict) or not 0 < len(ext) <= 32 or not all(isinstance(k, str) and _EXT_KEY.match(k) for k in ext):
        return False
    flat = lambda v: v is None or isinstance(v, (str, bool)) or finite(v)  # noqa: E731
    if not all(flat(v) for v in ext.values()):
        return False
    try:
        return len(jcs(ext).encode("utf-8")) <= 4096
    except Exception:
        return False


def check_attestation_shape(a: Any) -> bool:
    if not isinstance(a, dict):
        return False
    if not all(k in a for k in _KEYS) or any(k not in _KEYS and k != "ext" for k in a):
        return False
    if "ext" in a and not _check_ext(a["ext"]):
        return False
    if not (a["v"] == 1 and _safe_int(a["v"])):
        return False
    if not all(isinstance(a[k], str) and _HEX64.match(a[k]) for k in ("attester_key_id", "message_sha256", "signer_key_id", "log_id")):
        return False
    r = a["recipient_key_id"]
    if r is not None and not (isinstance(r, str) and _HEX64.match(r)):
        return False
    if a["message_format"] not in ("NQ6", "NQ5", "NQ4", "NQ3", "NQ2", "NQ", "BQE"):
        return False
    if not isinstance(a["rule_set"], str) or not _RULE_SET.match(a["rule_set"]):
        return False
    if not isinstance(a["results"], dict) or not all(v in ("pass", "fail") for v in a["results"].values()):
        return False
    if not isinstance(a["attested_at"], str) or not _TS.match(a["attested_at"]) or not _ts_ok(a["attested_at"]):
        return False
    return _safe_int(a["log_index"]) and a["log_index"] >= 0


def attestation_leaf(attestation: dict[str, Any], signature: Union[str, dict[str, Any]]) -> bytes:
    """The log leaf for a signed attestation: UTF8(JCS({attestation, signature})), or
    UTF8(JCS({attestation, batch})) when `signature` is a batch proof (a dict)."""
    if isinstance(signature, dict):
        return jcs({"attestation": attestation, "batch": signature}).encode("utf-8")
    return jcs({"attestation": attestation, "signature": signature}).encode("utf-8")


# ─── Batch signatures (spec 10.4, batched form) ─────────────────────────────
# The attester signs one statement over the RFC 9162 root of a batch of attestations, so one
# signature covers many receipts. A receipt then carries `batch` instead of `signature`.

ATTEST_BATCH_CONTEXT = b"vernot-attest-batch-v1"
ATTEST_BATCH_MAX = 4096  # largest batch an attester signs or a verifier accepts


def batch_statement(attester_key_id: str, log_id: str, first_index: int, size: int, root: bytes) -> dict[str, Any]:
    """What a batch signature signs."""
    return {"v": 1, "type": "vernot-attest-batch", "attester_key_id": attester_key_id, "log_id": log_id,
            "first_index": first_index, "size": size, "root": b64url(root)}


def batch_leaf_hash(attestation: dict[str, Any]) -> bytes:
    """The batch-tree leaf hash of one attestation."""
    return leaf_hash(jcs(attestation).encode("utf-8"))


def attestation_signature_ok(s: Any, attester_pk: bytes) -> bool:
    """True when `s` carries a valid attester signature for its attestation, as one signature or
    as a batch proof. Checks nothing about the wire or the log."""
    a = s.get("attestation") if isinstance(s, dict) else None
    if not check_attestation_shape(a):
        return False
    assert isinstance(a, dict) and isinstance(s, dict)
    has_sig, b = isinstance(s.get("signature"), str), s.get("batch")
    if has_sig == ("batch" in s):
        return False
    try:
        if has_sig:
            return mldsa44.verify(from_b64url(s["signature"]), jcs(a).encode("utf-8"), attester_pk, ATTEST_CONTEXT)
        if (not isinstance(b, dict) or set(b) != {"first_index", "size", "root", "path", "signature"}
                or not isinstance(b["path"], list) or not all(isinstance(h, str) for h in b["path"])
                or not isinstance(b["root"], str) or not isinstance(b["signature"], str)):
            return False
        first, size = b["first_index"], b["size"]
        if not (_safe_int(first) and _safe_int(size)) or first < 0 or size < 1 or size > ATTEST_BATCH_MAX:
            return False
        root = from_b64url(b["root"])
        if len(root) != 32 or not verify_inclusion(batch_leaf_hash(a), a["log_index"] - first, size,
                                                   [from_b64url(h) for h in b["path"]], root):
            return False
        st = batch_statement(a["attester_key_id"], a["log_id"], first, size, root)
        return mldsa44.verify(from_b64url(b["signature"]), jcs(st).encode("utf-8"), attester_pk, ATTEST_BATCH_CONTEXT)
    except Exception:
        return False


# ─── Wire inspection and the third-party signature check ────────────────────

NQ, NQ2, NQ3, BQE = 0x0F, 0x11, 0x12, 0x08


@dataclass(frozen=True)
class WireFacts:
    format: str            # NQ3, NQ2, NQ or BQE
    format_name: str       # for the key's formats list: NQ, NQ2, NQ3, BQE3 or BQE4
    signer_key_id: str
    recipient_key_id: Optional[str]
    sha256: str
    blind: bool = False    # a blind stamp request (spec 10.4.1): sha256 is SHA-256 of mu


def _parse_blind(b: bytes) -> tuple[int, str, str, bytes, bytes]:
    if not b or b[0] != BLIND_REQUEST:
        raise VernotError("unknown_version")
    if len(b) != BLIND_REQUEST_SIZE:
        raise VernotError("truncated")
    fmt = {NQ2: "NQ2", NQ3: "NQ3"}.get(b[1])
    if fmt is None:
        raise VernotError("blind_unsupported_format")
    mu_at = 2 + KEY_ID_SIZE
    return b[1], fmt, b[2:mu_at].hex(), b[mu_at:mu_at + MU_SIZE], b[mu_at + MU_SIZE:]


def inspect_wire(wire: bytes) -> WireFacts:
    """Format and key IDs from the clear parts of a wire. Verifies nothing. Raises VernotError."""
    if wire and wire[0] == BLIND_REQUEST:
        _, fmt, kid, mu, _sig = _parse_blind(wire)
        return WireFacts(fmt, fmt, kid, None, hashlib.sha256(mu).hexdigest(), True)
    h = hashlib.sha256(wire).hexdigest()
    v = wire[0] if wire else -1
    if v in _RECIPIENT_BOUND:
        fmt = _RECIPIENT_BOUND[v]
        sig_start = len(wire) - SIG_SIZE[v]
        kid, to = sig_start - 32, sig_start - 64
        if to < 4:
            raise VernotError("truncated")
        return WireFacts(fmt, fmt, wire[kid:sig_start].hex(), wire[to:kid].hex(), h)
    if v == NQ:
        kid = len(wire) - mldsa44.SIG_SIZE - 32
        if kid < 4:
            raise VernotError("truncated")
        return WireFacts("NQ", "NQ", wire[kid:kid + 32].hex(), None, h)
    if v == BQE:
        if len(wire) < 70:
            raise VernotError("truncated")
        if wire[4] not in (0x03, 0x04, 0x05):
            raise VernotError("legacy_suite" if wire[4] in (0x01, 0x02) else "unknown_suite")
        return WireFacts("BQE", f"BQE{wire[4]}", wire[6:38].hex(), wire[38:70].hex(), h)
    raise VernotError("unknown_version")


_DECODE_CODES = ("truncated", "invalid_message", "unknown_type", "unknown_metadata_key", "unknown_metadata_value")


def third_party_signature_check(wire: bytes, facts: WireFacts, pk: bytes) -> Optional[str]:
    """None when the signer's key signed this wire, else the reason. No recipient key, no decryption,
    no replay window. NQ v1 is accepted: an attestation records history, not permission to act."""
    try:
        if facts.blind:
            _, _, kid, mu, sig = _parse_blind(wire)
            if sha256_hex(pk) != kid:
                return "key_mismatch"
            return None if mldsa44.verify_mu(sig, mu, pk) else "bad_signature"
        if facts.format in ("NQ4", "NQ5", "NQ6"):
            v = wire[0]
            sig_start = len(wire) - SIG_SIZE[v]
            kid_start = sig_start - 32
            if sha256_hex(pk) != wire[kid_start:sig_start].hex():
                return "key_mismatch"
            if not _verify(ALG_FOR_NQ[v], wire[sig_start:], wire[:sig_start], pk, NQ_CTX[v]):
                return "bad_signature"
            assert_signable(decode_body(wire, kid_start - 32))
            return None
        if facts.format in ("NQ2", "NQ3", "NQ"):
            sig_start = len(wire) - mldsa44.SIG_SIZE
            kid_start = sig_start - 32
            body_end = kid_start - 32 if facts.format != "NQ" else kid_start
            if sha256_hex(pk) != wire[kid_start:sig_start].hex():
                return "key_mismatch"
            signed, sig = wire[:sig_start] if facts.format != "NQ" else wire[:kid_start], wire[sig_start:]
            ok = (mldsa44.verify_prehash(sig, signed, pk, b"vernot-nq-v3") if facts.format == "NQ3"
                  else mldsa44.verify(sig, signed, pk, b"vernot-nq-v2" if facts.format == "NQ2" else b""))
            if not ok:
                return "bad_signature"
            assert_signable(decode_body(wire, body_end))
            return None
        try:
            p = bqe.parse(wire)
        except VernotError as e:
            return e.code if e.code in ("truncated", "unknown_suite") else "invalid_message"
        if p.suite.suite not in (0x03, 0x04, 0x05):
            return "unknown_suite"
        if sha256_hex(pk) != p.key_id or (p.carried_pk is not None and p.carried_pk != pk):
            return "key_mismatch"
        return None if bqe.verify_signature(p, pk) else "bad_signature"
    except VernotError as e:
        return e.code if e.code in _DECODE_CODES else "invalid_message"
    except Exception:
        return "invalid_message"


# ─── Verifying a receipt ────────────────────────────────────────────────────


@dataclass
class TrustedLog:
    public_key: bytes
    origin: str
    revoked_at: Optional[str] = None        # checkpoints dated at or after it are refused
    compromised_since: Optional[str] = None


@dataclass
class PinnedCheckpoint:
    """A checkpoint the verifier (or a monitor it trusts) saw and stored before any compromise."""
    log_id: str
    size: int
    root: bytes
    time: str


@dataclass
class ReceiptVerdict:
    ok: bool
    reason: Optional[str] = None
    attested_at: str = ""
    trusted_time: str = ""  # first checkpoint time: use it, not attested_at, for key-status decisions
    results: dict[str, str] = field(default_factory=dict)
    all_passed: bool = False
    log_index: int = -1
    tree_size: int = 0
    historical: bool = True  # never permission to act now (spec 11.4)
    signer_key_checked: bool = False


def _ms(t: Optional[str]) -> float:
    """Lenient RFC 3339 parse, like Date.parse; NaN when it does not parse."""
    if not isinstance(t, str) or not t:
        return math.nan
    try:
        return float(parse_ts(t)) if _TS.match(t) else float(_parse_rfc3339(t))
    except Exception:
        return math.nan


def _revocation_cutoff(revoked_at: Optional[str], compromised_since: Optional[str]) -> Optional[float]:
    ts = [x for x in (revoked_at, compromised_since) if isinstance(x, str) and x != ""]
    if not ts:
        return None
    return min(m if math.isfinite(m := _ms(x)) else -math.inf for x in ts)


def _key_trusted_at(rec: KeyRecord, at_ms: float) -> str:
    cut = _revocation_cutoff(rec.revoked_at, rec.compromised_since)
    if cut is not None and not at_ms < cut:
        return "revoked"
    if rec.expires_at is not None:
        e = _ms(rec.expires_at)
        if not (math.isfinite(e) and at_ms < e):
            return "expired"
    return "active"


def _path(hashes: Any) -> list[bytes]:
    if not isinstance(hashes, list) or not all(isinstance(h, str) for h in hashes):
        raise VernotError("invalid_message")
    return [from_b64url(h) for h in hashes]


def verify_receipt(receipt: Any, wire: bytes, resolver: KeyResolver, logs: list[TrustedLog], *,
                   signer_resolver: Optional[KeyResolver] = None, skip_signer_check: bool = False,
                   rule_set: Optional[str] = None, pinned: Optional[list[PinnedCheckpoint]] = None,
                   mmd_ms: Optional[int] = None, require_anchor: bool = False) -> ReceiptVerdict:
    """Checks a receipt for the wire you hold, in the order of spec 10.4: attester key status,
    signature, message hash, signer key, then log inclusion under a signed checkpoint.

    `resolver` resolves the attester key; `signer_resolver` the message signer's key, whose wire
    signature is re-checked here. Without signer_resolver the verdict is "signer_unchecked" unless
    skip_signer_check=True. The result is historical: it shows the message existed and was checked
    at attested_at. It never authorizes acting on the message now."""
    def fail(reason: str) -> ReceiptVerdict:
        return ReceiptVerdict(False, reason)

    a = receipt.get("attestation") if isinstance(receipt, dict) else None
    if not check_attestation_shape(a) or isinstance(receipt.get("signature"), str) == ("batch" in receipt):
        return fail("invalid_message")
    assert isinstance(a, dict)
    if rule_set and a["rule_set"] != rule_set:
        return fail("rule_set_mismatch")
    mmd = min(mmd_ms if mmd_ms is not None else ATTEST_MMD_MS, ATTEST_MMD_MS)

    # 1. Attester key, judged at attested_at: the log stops it being backdated.
    rec = resolve_key(resolver, a["attester_key_id"])
    if rec is UNAVAILABLE:
        return fail("unavailable")
    if rec is None or rec.key_id != a["attester_key_id"] or rec.algorithm != "ML-DSA-44":
        return fail("key_unknown")
    if sha256_hex(rec.public_key) != a["attester_key_id"]:
        return fail("key_mismatch")
    at = parse_ts(a["attested_at"])
    st = _key_trusted_at(rec, at)
    if st != "active":
        return fail(f"key_{st}")

    # 2. Signature: on the attestation, or on the batch root it sits under.
    if not attestation_signature_ok(receipt, rec.public_key):
        return fail("bad_signature")

    # 3-4. The wire we hold is the one attested. A blind receipt (spec 10.4.1) binds mu, so a full
    # wire is first turned into its blind request with the signer's public key.
    blind = a["rule_set"] == BLIND_RULE_SET
    is_blind_wire = bool(wire) and wire[0] == BLIND_REQUEST
    if not blind and is_blind_wire:
        return fail("message_mismatch")
    if blind and not is_blind_wire:
        if signer_resolver is None:
            return fail("signer_unchecked")
        srec = resolve_key(signer_resolver, a["signer_key_id"])
        if srec is UNAVAILABLE:
            return fail("unavailable")
        if srec is None:
            return fail("signer_key_unknown")
        try:
            wire = blind_request_of(wire, srec.public_key)
        except Exception:
            return fail("message_mismatch")
    try:
        facts = inspect_wire(wire)
    except VernotError as e:
        return fail(e.code)
    if (facts.sha256 != a["message_sha256"] or facts.signer_key_id != a["signer_key_id"]
            or facts.format != a["message_format"] or facts.recipient_key_id != a["recipient_key_id"]):
        return fail("message_mismatch")

    # 5. Inclusion under a signed checkpoint from a log we trust.
    log = next((lg for lg in logs if log_id_of(lg.public_key) == a["log_id"]), None)
    if log is None:
        return fail("log_unknown")
    cp = verify_checkpoint(receipt.get("checkpoint"), log.public_key, log.origin)  # type: ignore[arg-type]
    if cp is None:
        return fail("bad_checkpoint")
    inc = receipt.get("inclusion")
    if not isinstance(inc, dict) or inc.get("tree_size") != cp.size or isinstance(inc.get("tree_size"), bool):
        return fail("bad_inclusion")
    try:
        path = _path(inc.get("hashes"))
    except VernotError:
        return fail("bad_inclusion")
    leaf = leaf_hash(attestation_leaf(a, receipt["batch"] if "batch" in receipt else receipt["signature"]))
    if not verify_inclusion(leaf, a["log_index"], cp.size, path, cp.root):
        return fail("bad_inclusion")
    cp_ms = parse_ts(cp.time)
    if at > cp_ms:
        return fail("bad_inclusion")
    # Spec 10.4: the checkpoint comes within the MMD of attested_at, so an operator holding both
    # keys cannot backdate attested_at by more than the MMD.
    if cp_ms - at > mmd:
        return fail("bad_timestamp")

    # 5b. Signer key, judged at the checkpoint time, not attested_at.
    if signer_resolver is None and not skip_signer_check:
        return fail("signer_unchecked")
    if signer_resolver is not None:
        srec = resolve_key(signer_resolver, a["signer_key_id"])
        if srec is UNAVAILABLE:
            return fail("unavailable")
        if (srec is None or srec.key_id != a["signer_key_id"] or srec.algorithm != signer_algorithm_for(facts.format_name)
                or sha256_hex(srec.public_key) != a["signer_key_id"]):
            return fail("signer_key_unknown")
        sst = _key_trusted_at(srec, cp_ms)
        if sst != "active":
            return fail(f"signer_key_{sst}")
        # Re-verify the wire signature: never take the attester's "pass" for it.
        if not key_allows_format(srec, facts.format_name):
            return fail("signer_format_not_allowed")
        if third_party_signature_check(wire, facts, srec.public_key):
            return fail("signer_bad_signature")

    # 6. After a revocation the log's own signed time is not trusted: require inclusion under a
    # checkpoint pinned before it.
    log_cut = _revocation_cutoff(log.revoked_at, log.compromised_since)
    if log_cut is not None and not cp_ms < log_cut:
        return fail("log_revoked")
    cutoffs = [c for c in (_revocation_cutoff(rec.revoked_at, rec.compromised_since), log_cut) if c is not None]
    if cutoffs:
        cutoff = min(cutoffs)
        pi = receipt.get("pinned_inclusion")
        pin = next((p for p in (pinned or []) if isinstance(pi, dict) and p.log_id == a["log_id"] and p.size == pi.get("tree_size")), None)
        if pin is None or not isinstance(pi, dict) or not _ms(pin.time) < cutoff or a["log_index"] >= pin.size:
            return fail("unanchored_after_revocation")
        try:
            pp = _path(pi.get("hashes"))
        except VernotError:
            return fail("bad_inclusion")
        if not verify_inclusion(leaf, a["log_index"], pin.size, pp, pin.root):
            return fail("unanchored_after_revocation")

    # 7. Outside anchors (TSA, Rekor) are checked by offline_verify.verify_one, not here.
    if require_anchor:
        return fail("unanchored")

    results = dict(a["results"])
    return ReceiptVerdict(True, None, a["attested_at"], cp.time, results, all(v == "pass" for v in results.values()),
                          a["log_index"], cp.size, True, signer_resolver is not None)
