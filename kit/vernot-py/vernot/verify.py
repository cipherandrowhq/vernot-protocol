# SPDX-License-Identifier: Apache-2.0
"""Keys, replay window, NQ2/NQ3/NQ4 and SJ1 signing and live verification (spec 6.3, 6.6, 8.3, 8.4, 8.5, 11, 12, 13).

Port of the signing parts of src/vernot/{encoderNQ,signedJ,verifier,replayGuard,mcpEnvelope}.ts.
Live mode only. BQE (encrypted) suites 0x03, 0x04 and 0x05 are in bqe.py.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import re
import threading
import time
import warnings
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional, Protocol

from . import composite, mldsa44
from .mldsa_levels import LEVELS, SlhDsaUnavailable
from .jcs import IJsonError, is_ijson_value, jcs, parse_ijson
from .message import VernotError, VernotJ, assert_signable, empty_msg, parse_ts
from .n import decode_body, encode_body

NQ2, NQ3, NQ4, NQ1, BQE = 0x11, 0x12, 0x13, 0x0F, 0x08
NQ5, NQ6, NQ7 = 0x16, 0x17, 0x18  # optional ML-DSA-65 / ML-DSA-87 / SLH-DSA-SHAKE-128f keys (spec 8.8, 8.9)
NQ_CTX = {NQ2: b"vernot-nq-v2", NQ3: b"vernot-nq-v3", NQ4: b"vernot-nq-v4", **{lv.version: lv.ctx for lv in LEVELS.values()}}
SIG_SIZE = {NQ2: mldsa44.SIG_SIZE, NQ3: mldsa44.SIG_SIZE, NQ4: composite.SIG_SIZE, NQ1: mldsa44.SIG_SIZE,
            **{lv.version: lv.sig_size for lv in LEVELS.values()}}
FORMAT_NAME = {NQ2: "NQ2", NQ3: "NQ3", NQ4: "NQ4", NQ1: "NQ", BQE: "BQE", NQ5: "NQ5", NQ6: "NQ6", NQ7: "NQ7"}
SJ_CONTEXT = b"vernot-sj-v1"
BROADCAST = "0" * 64
HEX64 = re.compile(r"^[0-9a-f]{64}\Z")
ML_DSA_44 = "ML-DSA-44"
COMPOSITE = "MLDSA44-Ed25519"
SJ_ALGS = (ML_DSA_44, COMPOSITE, "ML-DSA-65", "ML-DSA-87", "SLH-DSA-SHAKE-128f")
# The NQ version each signing algorithm signs.
NQ_VERSION_FOR = {ML_DSA_44: NQ2, COMPOSITE: NQ4, **{a: lv.version for a, lv in LEVELS.items()}}
ALG_FOR_NQ = {**{v: a for a, v in NQ_VERSION_FOR.items()}, NQ3: ML_DSA_44}  # NQ3: ML-DSA-44 key, pre-hash mode
DEFAULT_FORMATS = ["NQ", "NQ2", "BQE2", "BQE3", "SJ1"]
COMPOSITE_FORMATS = ["NQ4", "SJ1", "BQE5"]
_MSG_KEYS = ["confidence", "content", "id", "metadata", "timestamp", "type"]


def sha256_hex(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def b64url(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def from_b64url(s: str) -> bytes:
    if not isinstance(s, str) or not re.fullmatch(r"[A-Za-z0-9_-]*", s) or len(s) % 4 == 1:
        raise VernotError("invalid_message", "bad base64url")
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


# ─── Keys ──────────────────────────────────────────────────────────────────


@dataclass
class KeyRecord:
    """A registry record (spec 12.2), public half only."""
    key_id: str
    public_key: bytes
    algorithm: str
    agent_id: str = ""
    owner: str = ""
    registered_at: str = ""
    expires_at: Optional[str] = None
    revoked_at: Optional[str] = None
    formats: Optional[list[str]] = None
    compromised_since: Optional[str] = None  # spec 12.4: treated as revoked
    vernot_custody: Optional[dict[str, Any]] = None  # spec 12.2.1: where the key is held; informational

    def to_json(self) -> dict[str, Any]:
        d = {"key_id": self.key_id, "public_key": b64url(self.public_key), "algorithm": self.algorithm,
             "agent_id": self.agent_id, "owner": self.owner, "registered_at": self.registered_at,
             "expires_at": self.expires_at, "revoked_at": self.revoked_at}
        if self.formats is not None:
            d["formats"] = list(self.formats)
        if self.compromised_since is not None:
            d["compromised_since"] = self.compromised_since
        if self.vernot_custody is not None:
            d["vernot_custody"] = dict(self.vernot_custody)
        return d

    @staticmethod
    def from_json(d: dict[str, Any]) -> "KeyRecord":
        """Reads a record as JSON: `public_key` (base64url, as in signed records and to_json), or
        `public_key_b64` (standard base64, as GET /v1/public-keys/<key_id> serves it)."""
        if "public_key" in d:
            pk = d["public_key"]
            pk = pk if isinstance(pk, bytes) else from_b64url(pk)
        else:
            pk = base64.b64decode(d["public_key_b64"], validate=True)
        return KeyRecord(d["key_id"], pk, d["algorithm"], d.get("agent_id", ""),
                         d.get("owner", ""), d.get("registered_at", ""), d.get("expires_at"), d.get("revoked_at"), d.get("formats"),
                         d.get("compromised_since"))


class KeyResolver(Protocol):
    def resolve(self, key_id: str) -> Optional[KeyRecord]: ...


class StaticKeyResolver:
    def __init__(self, records: Iterable[KeyRecord]):
        self._by_id = {r.key_id: r for r in records}

    def resolve(self, key_id: str) -> Optional[KeyRecord]:
        return self._by_id.get(key_id)


def _sign(alg: str, msg: bytes, sk: bytes, ctx: bytes) -> bytes:
    if alg == COMPOSITE:
        return composite.sign(msg, sk, ctx)
    if alg in LEVELS:
        return LEVELS[alg].sign(msg, sk, ctx)
    return mldsa44.sign(msg, sk, ctx)


def _slh_missing(e: SlhDsaUnavailable) -> str:
    """A verifier without the slh-dsa package refuses NQ7 / SLH SJ1 as not implemented (spec 13)."""
    warnings.warn(str(e), RuntimeWarning, stacklevel=3)
    return "unknown_version"


def _verify(alg: str, sig: bytes, msg: bytes, pk: bytes, ctx: bytes) -> bool:
    if alg == COMPOSITE:
        return composite.verify(sig, msg, pk, ctx)
    if alg in LEVELS:
        return LEVELS[alg].verify(sig, msg, pk, ctx)
    return mldsa44.verify(sig, msg, pk, ctx)


def _sig_size(alg: str) -> int:
    return composite.SIG_SIZE if alg == COMPOSITE else LEVELS[alg].sig_size if alg in LEVELS else mldsa44.SIG_SIZE


def key_allows_format(rec: KeyRecord, fmt: str) -> bool:
    # Every signing format needs ML-DSA: a classic-only (e.g. Ed25519) key signs none.
    if rec.algorithm not in (ML_DSA_44, COMPOSITE) and rec.algorithm not in LEVELS:
        return False
    if rec.algorithm in LEVELS:
        own = [LEVELS[rec.algorithm].format, "SJ1"]
        return fmt in own and fmt in (rec.formats if rec.formats is not None else own)
    if fmt in ("NQ5", "NQ6", "NQ7"):
        return False
    if rec.algorithm == COMPOSITE:
        return fmt in COMPOSITE_FORMATS and fmt in (rec.formats if rec.formats is not None else COMPOSITE_FORMATS)
    if fmt in ("NQ4", "BQE5"):
        return False
    if fmt in ("SJ1", "NQ3", "BQE4"):
        return fmt in (rec.formats if rec.formats is not None else DEFAULT_FORMATS)
    return True


def _key_status(rec: KeyRecord, now_ms: int) -> str:
    if rec.revoked_at is not None or rec.compromised_since is not None:
        return "revoked"
    if rec.expires_at is not None:
        try:
            exp = parse_ts(rec.expires_at) if rec.expires_at.endswith("Z") and len(rec.expires_at) == 24 else _parse_rfc3339(rec.expires_at)
        except Exception:
            return "expired"
        if not now_ms < exp:
            return "expired"
    return "active"


def _parse_rfc3339(s: str) -> int:
    from datetime import datetime
    return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000)


# ─── Replay window (spec 11) ────────────────────────────────────────────────


class ReplayGuard:
    """Accepts each (signer key_id, message id) once while its signed time is in the window."""

    MAX_WINDOW_MS = 24 * 3600_000

    def __init__(self, window_ms: int = 300_000, max_skew_ms: int = 30_000, verifier_skew_ms: int = 30_000,
                 max_window_ms: int = MAX_WINDOW_MS, now=None, per_key_cap: int = 1_000_000):
        self.per_key_cap = per_key_cap  # unexpired pairs one sender key may hold (spec 11.2)
        if window_ms > self.MAX_WINDOW_MS or max_window_ms < window_ms or max_window_ms > self.MAX_WINDOW_MS:
            raise ValueError("ReplayGuard: window must be at most 24 hours")
        if window_ms > 300_000:
            warnings.warn("ReplayGuard: a window above 5 minutes needs a seen-set that can survive a restart (VERNOT spec 11.2). "
                          "This one is in memory, so a restart forgets which messages were accepted.", RuntimeWarning, stacklevel=2)
        self.window_ms, self.max_skew_ms, self.verifier_skew_ms, self.max_window_ms = window_ms, max_skew_ms, verifier_skew_ms, max_window_ms
        self._now = now or (lambda: int(time.time() * 1000))
        self._seen: dict[str, int] = {}
        self._per_key: dict[str, int] = {}
        self._last_sweep = float("-inf")
        self._latest = float("-inf")
        self._lock = threading.Lock()

    def _sweep(self, now: int) -> None:
        self._last_sweep = now
        for k in [k for k, e in self._seen.items() if e <= now]:
            del self._seen[k]
            kid = k.split(":")[1]
            n = self._per_key.get(kid, 1) - 1
            if n > 0:
                self._per_key[kid] = n
            else:
                self._per_key.pop(kid, None)

    def check(self, key_id: str, message_id: str, ts_ms: int, namespace: str = "nq") -> Optional[str]:
        """None when fresh and unseen, else the reject reason."""
        with self._lock:
            now = self._now()
            if now < self._latest - self.max_skew_ms:
                return "stale"
            if now >= self._latest:
                self._latest = now
            if ts_ms < now - self.window_ms:
                return "stale"
            if ts_ms > now + self.max_skew_ms:
                return "future"
            if now - self._last_sweep >= 60_000:
                self._sweep(now)
            k = f"{namespace}:{key_id}:{message_id}"
            exp = self._seen.get(k)
            if exp is not None and exp > now:
                return "replay"
            if exp is None:
                # Spec 11.2: a key at its cap is refused with replay; unexpired pairs are never evicted.
                if self._per_key.get(key_id, 0) >= self.per_key_cap:
                    if now - self._last_sweep >= 1_000:
                        self._sweep(now)
                    if self._per_key.get(key_id, 0) >= self.per_key_cap:
                        return "replay"
                self._per_key[key_id] = self._per_key.get(key_id, 0) + 1
            self._seen[k] = ts_ms + self.max_window_ms + self.verifier_skew_ms + 1
            if ts_ms > self._latest:
                self._latest = ts_ms
            return None


# ─── Results ────────────────────────────────────────────────────────────────


@dataclass
class VerifyResult:
    verified: bool
    format: Optional[str]
    key_id: str = ""
    msg: VernotJ = field(default_factory=empty_msg)
    reject_reason: Optional[str] = None
    agent_id: str = ""
    owner: str = ""
    sender_expected: bool = False

    @property
    def actionable(self) -> bool:
        """True only for a verified result from a sender named in expected_from (spec 11.4)."""
        return self.verified and self.sender_expected

    @property
    def not_actionable_reason(self) -> Optional[str]:
        """Why a verified result is not actionable: sender_not_named (no from_) or archive_mode."""
        if not self.verified or self.actionable:
            return None
        return "sender_not_named"


def _fail(reason: str, fmt: Optional[str], key_id: str = "") -> VerifyResult:
    return VerifyResult(False, fmt, key_id, empty_msg(), reason)


@dataclass
class VerifyOptions:
    resolver: KeyResolver
    replay_guard: ReplayGuard
    recipient_key_ids: list[str] = field(default_factory=list)
    accept_broadcast: bool = False
    now: Any = None
    xwing_keys: list[Any] = field(default_factory=list)  # bqe.XWingKey: our own BQE recipient keys
    # The sender key_id(s) you expect. Any other sender is refused with sender_mismatch, and only a
    # result checked with this set is actionable.
    expected_from: Optional[list[str]] = None

    def now_ms(self) -> int:
        return self.now() if self.now else int(time.time() * 1000)


UNAVAILABLE: Any = object()


def resolve_key(resolver: KeyResolver, key_id: str) -> Any:
    """The key record, None if unknown, or UNAVAILABLE if the resolver raised (spec 11.2, 14)."""
    try:
        return resolver.resolve(key_id)
    except Exception:
        return UNAVAILABLE


_HEX64 = re.compile(r"^[0-9a-f]{64}\Z")


def _sender_fault(key_id: str, opts: VerifyOptions) -> Optional[str]:
    if opts.expected_from is None:
        return None
    if not opts.expected_from or not all(isinstance(k, str) and _HEX64.match(k) for k in opts.expected_from):
        raise ValueError("expected_from must list 64 lowercase hex key_ids")
    return None if key_id in opts.expected_from else "sender_mismatch"


def _ok(fmt: Optional[str], key_id: str, msg: VernotJ, rec: KeyRecord, opts: VerifyOptions) -> VerifyResult:
    return VerifyResult(True, fmt, key_id, msg, None, rec.agent_id, rec.owner, opts.expected_from is not None)


def _check_key(rec: Any, key_id: str, want_alg: str, fmt: str, opts: VerifyOptions) -> Optional[str]:
    if rec is UNAVAILABLE:
        return "unavailable"
    if rec is None or rec.key_id != key_id:
        return "key_unknown"
    if rec.algorithm != want_alg:
        return "key_unknown" if rec.algorithm == "X-Wing" else "key_mismatch"
    if not hmac.compare_digest(sha256_hex(rec.public_key), key_id):
        return "key_mismatch"
    if not key_allows_format(rec, fmt):
        return "format_not_allowed"
    st = _key_status(rec, opts.now_ms())
    if st != "active":
        return "key_revoked" if st == "revoked" else "key_expired"
    return None


# ─── NQ2 / NQ4 ──────────────────────────────────────────────────────────────


def encode_nq(msg: VernotJ, secret_key: bytes, public_key: bytes, to: str, version: int = NQ2) -> bytes:
    """NQ version 2 (ML-DSA-44), 3 (HashML-DSA-44, for large messages), 4 (composite), 5 (ML-DSA-65),
    6 (ML-DSA-87) or 7 (SLH-DSA-SHAKE-128f); seed keys except composite. `to` is the recipient key_id or BROADCAST. An NQ3 recipient
    must list NQ3 in its key record's formats (spec 8.4)."""
    if version not in ALG_FOR_NQ:
        raise ValueError("encode_nq: version must be NQ2, NQ3, NQ4, NQ5, NQ6 or NQ7")
    if not isinstance(to, str) or not HEX64.match(to):
        raise VernotError("invalid_message", "to must be a recipient key_id (64 lowercase hex)")
    p = encode_body(msg, version)
    signed = p + bytes.fromhex(to) + hashlib.sha256(public_key).digest()
    if version == NQ3:
        return signed + mldsa44.sign_prehash(signed, secret_key, NQ_CTX[NQ3])
    return signed + _sign(ALG_FOR_NQ[version], signed, secret_key, NQ_CTX[version])


def verify_bqe(wire: bytes, opts: VerifyOptions) -> VerifyResult:
    """Spec 13 for BQE suites 0x03, 0x04 and 0x05, live mode: verify, check recipient and replay, then decrypt."""
    from . import bqe
    try:
        p = bqe.parse(wire)
    except VernotError as e:
        return _fail(e.code, "BQE")
    fmt, key_id = p.suite.name, p.key_id
    if _sender_fault(key_id, opts):
        return _fail("sender_mismatch", fmt, key_id)
    rec = resolve_key(opts.resolver, key_id)
    bad = _check_key(rec, key_id, p.suite.alg, fmt, opts)
    if bad:
        return _fail(bad, fmt, key_id)
    assert rec is not None
    if p.carried_pk is not None and p.carried_pk != rec.public_key:
        return _fail("key_mismatch", fmt, key_id)
    if not bqe.verify_signature(p, rec.public_key):
        return _fail("bad_signature", fmt, key_id)
    fault = bqe.header_fault(wire)
    if fault:
        return _fail(fault, fmt, key_id)
    me = next((x for x in opts.xwing_keys if hmac.compare_digest(x.key_id, p.recipient_kid)), None)
    if me is None:
        return _fail("recipient_mismatch", fmt, key_id)
    r = opts.replay_guard.check(key_id, p.nonce16.hex(), p.sent_at_ms, "bqe")
    if r:
        return _fail(r, fmt, key_id)
    try:
        k = bqe.message_key(p, wire[6:38], me)
    except Exception:
        return _fail("decrypt_failed", fmt, key_id)
    m = bqe.open_message(wire, p, k)
    if m is None:
        return _fail("decrypt_failed", fmt, key_id)
    if m == "invalid":
        return _fail("invalid_message", fmt, key_id)
    return _ok(fmt, key_id, m, rec, opts)


def verify_nq(wire: bytes, opts: VerifyOptions) -> VerifyResult:
    """Spec 13 for NQ versions 2, 3, 4, 5 and 6, live mode. NQ3 verifies only in pre-hash mode."""
    if not wire:
        return _fail("unknown_version", None)
    v = wire[0]
    fmt = FORMAT_NAME.get(v)
    if fmt is None:
        return _fail("unknown_version", None)
    if v == NQ1:
        return _fail("legacy_version", fmt)
    if v not in ALG_FOR_NQ:
        return _fail("unknown_version", fmt)
    sig_start = len(wire) - SIG_SIZE[v]
    kid_start = sig_start - 32
    to_start = kid_start - 32
    if to_start < 4:
        return _fail("truncated", fmt)
    key_id = wire[kid_start:sig_start].hex()
    if _sender_fault(key_id, opts):
        return _fail("sender_mismatch", fmt, key_id)
    rec = resolve_key(opts.resolver, key_id)
    bad = _check_key(rec, key_id, ALG_FOR_NQ[v], fmt, opts)
    if bad:
        return _fail(bad, fmt, key_id)
    assert rec is not None
    signed, sig = wire[:sig_start], wire[sig_start:]
    try:
        ok = (mldsa44.verify_prehash(sig, signed, rec.public_key, NQ_CTX[v]) if v == NQ3
              else _verify(ALG_FOR_NQ[v], sig, signed, rec.public_key, NQ_CTX[v]))
    except SlhDsaUnavailable as e:
        return _fail(_slh_missing(e), fmt, key_id)
    if not ok:
        return _fail("bad_signature", fmt, key_id)
    to = wire[to_start:kid_start].hex()
    if not (to in opts.recipient_key_ids or (to == BROADCAST and opts.accept_broadcast)):
        return _fail("recipient_mismatch", fmt, key_id)
    try:
        msg = decode_body(wire, to_start)
    except VernotError as e:
        return _fail(e.code, fmt, key_id)
    r = opts.replay_guard.check(key_id, msg["id"], parse_ts(msg["timestamp"]), "nq")
    if r:
        return _fail(r, fmt, key_id)
    return _ok(fmt, key_id, msg, rec, opts)


# ─── SJ1 (spec 6.6) ─────────────────────────────────────────────────────────


def sj_signing_input(env: dict[str, Any]) -> bytes:
    return jcs({k: env[k] for k in ("vernot", "format", "alg", "key_id", "to", "message")}).encode("utf-8")


def sign_sj(msg: VernotJ, alg: str, secret_key: bytes, public_key: bytes, to: str) -> dict[str, Any]:
    if not isinstance(to, str) or not HEX64.match(to):
        raise VernotError("invalid_message", "to must be 64 lowercase hex")
    message = {k: msg[k] for k in ("id", "type", "content", "confidence", "metadata", "timestamp")}  # type: ignore[literal-required]
    assert_signable({**message, "signature": ""})
    if not is_ijson_value(message):
        raise VernotError("invalid_message", "message is not I-JSON")
    if alg not in SJ_ALGS:
        raise ValueError(f"sign_sj: unknown alg {alg}")
    env = {"vernot": 1, "format": "SJ1", "alg": alg, "key_id": sha256_hex(public_key), "to": to, "message": message}
    inp = sj_signing_input(env)
    return {**env, "sig": b64url(_sign(alg, inp, secret_key, SJ_CONTEXT))}


def is_sj(v: Any) -> bool:
    return isinstance(v, dict) and v.get("format") == "SJ1"


def verify_sj(env: Any, opts: VerifyOptions) -> VerifyResult:
    fmt = "SJ1"
    if not isinstance(env, dict) or env.get("vernot") != 1 or isinstance(env.get("vernot"), bool) or env.get("format") != "SJ1":
        return _fail("invalid_message", fmt)
    if not is_ijson_value(env):
        return _fail("invalid_message", fmt)
    alg = env.get("alg")
    if alg not in SJ_ALGS:
        return _fail("invalid_message", fmt)
    kid, to, sig_s = env.get("key_id"), env.get("to"), env.get("sig")
    if not (isinstance(kid, str) and HEX64.match(kid) and isinstance(to, str) and HEX64.match(to) and isinstance(sig_s, str)):
        return _fail("invalid_message", fmt)
    m = env.get("message")
    if not isinstance(m, dict) or sorted(m.keys()) != _MSG_KEYS:
        return _fail("invalid_message", fmt, kid)
    try:
        sig = from_b64url(sig_s)
    except VernotError:
        return _fail("invalid_message", fmt, kid)
    if len(sig) != _sig_size(alg):
        return _fail("invalid_message", fmt, kid)
    if _sender_fault(kid, opts):
        return _fail("sender_mismatch", fmt, kid)
    rec = resolve_key(opts.resolver, kid)
    if rec is UNAVAILABLE:
        return _fail("unavailable", fmt, kid)
    if rec is None or rec.key_id != kid:
        return _fail("key_unknown", fmt, kid)
    # The algorithm comes from the signer's record, never from the envelope alone (spec 12.1).
    if rec.algorithm != alg or (alg == COMPOSITE and len(rec.public_key) != composite.PK_SIZE):
        return _fail("key_mismatch", fmt, kid)
    bad = _check_key(rec, kid, alg, fmt, opts)
    if bad:
        return _fail(bad, fmt, kid)
    assert rec is not None
    try:
        inp = sj_signing_input(env)
    except (IJsonError, KeyError):
        return _fail("invalid_message", fmt, kid)
    try:
        ok = _verify(alg, sig, inp, rec.public_key, SJ_CONTEXT)
    except SlhDsaUnavailable as e:
        return _fail(_slh_missing(e), fmt, kid)
    if not ok:
        return _fail("bad_signature", fmt, kid)
    if not (to in opts.recipient_key_ids or (to == BROADCAST and opts.accept_broadcast)):
        return _fail("recipient_mismatch", fmt, kid)
    msg: VernotJ = {**m, "signature": ""}  # type: ignore[typeddict-item]
    try:
        assert_signable(msg)
    except VernotError:
        return _fail("invalid_message", fmt, kid)
    r = opts.replay_guard.check(kid, msg["id"], parse_ts(msg["timestamp"]), "nq")
    if r:
        return _fail(r, fmt, kid)
    return _ok(fmt, kid, msg, rec, opts)


# ─── JSON envelope (spec 6.3) ───────────────────────────────────────────────


def to_envelope(wire: bytes) -> dict[str, Any]:
    v = wire[0]
    fmt = FORMAT_NAME.get(v)
    if fmt is None:
        raise VernotError("unknown_version")
    return {"vernot": 1, "format": fmt, "key_id": _key_id_of(wire, fmt), "wire": b64url(wire)}


def _key_id_of(wire: bytes, fmt: str) -> str:
    if fmt == "BQE":
        return wire[6:38].hex()
    start = len(wire) - SIG_SIZE.get(wire[0], mldsa44.SIG_SIZE) - 32
    if start < 4:
        raise VernotError("truncated")
    return wire[start:start + 32].hex()


def from_envelope(env: Any) -> bytes:
    if not isinstance(env, dict) or env.get("vernot") != 1 or not isinstance(env.get("wire"), str) or not isinstance(env.get("key_id"), str):
        raise VernotError("invalid_message", "bad envelope")
    wire = from_b64url(env["wire"])
    if not wire:
        raise VernotError("invalid_message", "empty wire")
    fmt = FORMAT_NAME.get(wire[0])
    if fmt is None:
        raise VernotError("unknown_version")
    if env.get("format") != fmt:
        raise VernotError("invalid_message", "envelope format does not match wire")
    if env["key_id"] != _key_id_of(wire, fmt):
        raise VernotError("key_mismatch")
    return wire


def verify_envelope(env: Any, opts: VerifyOptions) -> VerifyResult:
    """Verifies an SJ1 envelope or a spec 6.3 binary envelope, live mode."""
    if is_sj(env):
        return verify_sj(env, opts)
    try:
        wire = from_envelope(env)
    except VernotError as e:
        return _fail("key_mismatch" if e.code == "key_mismatch" else "invalid_message", None)
    return verify_bqe(wire, opts) if wire[0] == BQE else verify_nq(wire, opts)


def parse_envelope_text(text: str | bytes) -> Any:
    """Strict I-JSON parse of an envelope received as text."""
    try:
        return parse_ijson(text)
    except IJsonError as e:
        raise VernotError("invalid_message", str(e)) from None
