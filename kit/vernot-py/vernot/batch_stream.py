# SPDX-License-Identifier: Apache-2.0
"""Optional batch signing (spec 8.6, 0x14) and stream signing (spec 8.7, 0x15). Port of src/vernot/batchStream.ts.

Single-message NQ2/NQ4 stays the default; both are opt-in for signer and verifier.
Actions (tool calls, approvals, accepts, awards) are refused in both: they keep their own signature.
"""
from __future__ import annotations

import hashlib
import hmac
import os
import struct
import time
from dataclasses import dataclass, field
from typing import Any, Optional

from . import composite, mldsa44
from .message import VernotError, VernotJ, parse_ts
from .n import decode_body, encode_body
from .verify import BROADCAST, COMPOSITE, ML_DSA_44, KeyRecord, KeyResolver, ReplayGuard, UNAVAILABLE, _key_status, resolve_key

NB, NS = 0x14, 0x15
MAX_BATCH = 65_536
STREAM_MAX_PENDING = 256
STREAM_MAX_PENDING_MS = 2_000
STREAM_CHECKPOINT_MS = 1_000
STREAM_MAX_LIFETIME_MS = 24 * 3_600_000  # a stream ends with `stale` this long after started_at (spec 8.7)
ACTION_TYPES = frozenset({"tool_call", "approval_granted", "approval_denied", "deal_accept", "contract_award"})
NB_CTX, NS_CTX = b"vernot-nb-v1", b"vernot-ns-v1"
ALG_BYTE = {ML_DSA_44: 0x01, COMPOSITE: 0x02}
BYTE_ALG = {0x01: ML_DSA_44, 0x02: COMPOSITE}
SIG_SIZE = {ML_DSA_44: mldsa44.SIG_SIZE, COMPOSITE: composite.SIG_SIZE}
HDR = 99


def _h(*a: bytes) -> bytes:
    return hashlib.sha256(b"".join(a)).digest()


def _u32(n: int) -> bytes:
    return struct.pack(">I", n)


def _u64(n: int) -> bytes:
    return struct.pack(">Q", n)


def _now_ms() -> int:
    return int(time.time() * 1000)


@dataclass
class Signer:
    alg: str  # "ML-DSA-44" or "MLDSA44-Ed25519"
    secret_key: bytes = field(repr=False)
    public_key: bytes


def _sign(s: Signer, msg: bytes, ctx: bytes) -> bytes:
    return mldsa44.sign(msg, s.secret_key, ctx) if s.alg == ML_DSA_44 else composite.sign(msg, s.secret_key, ctx)


def _verify(alg: str, sig: bytes, msg: bytes, pk: bytes, ctx: bytes) -> bool:
    try:
        return mldsa44.verify(sig, msg, pk, ctx) if alg == ML_DSA_44 else composite.verify(sig, msg, pk, ctx)
    except Exception:
        return False


def _body(msg: VernotJ, first: int) -> bytes:
    if msg["type"] in ACTION_TYPES:
        raise VernotError("format_not_allowed", f'{msg["type"]} is never batched or streamed')
    return encode_body(msg, first)


def _decode(p: bytes) -> VernotJ | str:
    try:
        return decode_body(p)
    except VernotError as e:
        return e.code


def _check_key(rec: Any, key_id: str, key_id_b: bytes, alg: str, fmt: str, now_ms: int) -> Optional[str]:
    if rec is UNAVAILABLE:
        return "unavailable"
    if rec is None or rec.key_id != key_id:
        return "key_unknown"
    if rec.algorithm != alg:
        return "key_unknown" if rec.algorithm == "X-Wing" else "key_mismatch"
    if not hmac.compare_digest(hashlib.sha256(rec.public_key).digest(), key_id_b):
        return "key_mismatch"
    if fmt not in (rec.formats or []):
        return "format_not_allowed"
    st = _key_status(rec, now_ms)
    return None if st == "active" else ("key_revoked" if st == "revoked" else "key_expired")


# ─── RFC 9162 Merkle tree ──────────────────────────────────────────────────


def _leaf(d: bytes) -> bytes:
    return _h(b"\x00", d)


def _node(l: bytes, r: bytes) -> bytes:
    return _h(b"\x01", l, r)


def _split(n: int) -> int:
    k = 1
    while k * 2 < n:
        k *= 2
    return k


class _Tree:
    """Subtree hashes over leaves[lo:lo + n], memoized so all n proofs cost O(n log n)."""

    def __init__(self, leaves: list[bytes]):
        self._l, self._memo = leaves, {}
        self.root = self._mth(0, len(leaves))

    def _mth(self, lo: int, n: int) -> bytes:
        if n == 1:
            return self._l[lo]
        h = self._memo.get((lo, n))
        if h is None:
            k = _split(n)
            h = self._memo[(lo, n)] = _node(self._mth(lo, k), self._mth(lo + k, n - k))
        return h

    def proof(self, m: int, lo: int = 0, n: Optional[int] = None) -> list[bytes]:
        n = len(self._l) if n is None else n
        if n == 1:
            return []
        k = _split(n)
        if m < k:
            return self.proof(m, lo, k) + [self._mth(lo + k, n - k)]
        return self.proof(m - k, lo + k, n - k) + [self._mth(lo, k)]


def proof_length(i: int, n: int) -> int:
    """The RFC 9162 inclusion proof length for leaf i of n."""
    if n <= 1:
        return 0
    k = _split(n)
    return 1 + (proof_length(i, k) if i < k else proof_length(i - k, n - k))


def _root_from_proof(i: int, n: int, leaf: bytes, path: list[bytes]) -> Optional[bytes]:
    """RFC 9162 2.1.3.2."""
    if i >= n:
        return None
    fn, sn, r = i, n - 1, leaf
    for p in path:
        if sn == 0:
            return None
        if fn & 1 or fn == sn:
            r = _node(p, r)
            if not fn & 1:
                while not fn & 1 and fn != 0:
                    fn >>= 1
                    sn >>= 1
        else:
            r = _node(r, p)
        fn >>= 1
        sn >>= 1
    return r if sn == 0 else None


# ─── Batch ─────────────────────────────────────────────────────────────────


def sign_batch(items: list[tuple[VernotJ, str]], signer: Signer, batch_id: Optional[bytes] = None,
               signed_at: Optional[int] = None) -> list[bytes]:
    """Signs up to 65,536 (message, to) pairs with one signature. Returns one wire per message, in order."""
    n = len(items)
    if n == 0 or n > MAX_BATCH:
        raise VernotError("invalid_message", f"batch of {n}")
    key_id = hashlib.sha256(signer.public_key).digest()
    bid = batch_id if batch_id is not None else os.urandom(16)
    at = signed_at if signed_at is not None else _now_ms()
    ps = [_body(m, NB) for m, _ in items]
    tos = [bytes.fromhex(to) for _, to in items]
    leaves = [_leaf(t + p) for t, p in zip(tos, ps)]
    tree = _Tree(leaves)
    root = tree.root
    alg = bytes([ALG_BYTE[signer.alg]])
    sig = _sign(signer, bytes([NB]) + alg + key_id + bid + _u32(n) + _u64(at) + root, NB_CTX)
    out = []
    for i, p in enumerate(ps):
        path = tree.proof(i)
        out.append(b"".join([bytes([NB]), alg, bytes([len(path)]), _u32(i), _u32(n), _u64(at), bid, key_id, tos[i],
                             *path, sig, p[1:]]))
    return out


@dataclass
class BatchResult:
    verified: bool
    key_id: str = ""
    msg: Optional[VernotJ] = None
    reject_reason: Optional[str] = None
    batch_id: str = ""
    index: int = 0
    size: int = 0


def verify_batch_message(wire: bytes, resolver: KeyResolver, recipient_key_ids: list[str],
                         replay_guard: Optional[ReplayGuard], allow_batch: bool = False, accept_broadcast: bool = False,
                         now=None, cache: Optional[set[str]] = None) -> BatchResult:
    """Spec 8.6, live mode: verifies one message of a batch. `cache` skips the signature check for a known root."""
    def fail(r: str, kid: str = "") -> BatchResult:
        return BatchResult(False, kid, None, r)

    if len(wire) < 1 or wire[0] != NB:
        return fail("unknown_version")
    if len(wire) < HDR:
        return fail("truncated")
    alg = BYTE_ALG.get(wire[1])
    k = wire[2]
    i, n = struct.unpack(">II", wire[3:11])
    if not alg or n == 0 or n > MAX_BATCH or i >= n or k != proof_length(i, n):
        return fail("invalid_message")
    S = SIG_SIZE[alg]
    if len(wire) < HDR + 32 * k + S + 3:
        return fail("truncated")
    signed_at, bid, kid_b, to = wire[11:19], wire[19:35], wire[35:67], wire[67:99]
    kid = kid_b.hex()
    if not allow_batch:
        return fail("format_not_allowed", kid)
    now_ms = now() if now else _now_ms()
    rec = resolve_key(resolver, kid)
    bad = _check_key(rec, kid, kid_b, alg, "NB", now_ms)
    if bad:
        return fail(bad, kid)
    assert rec is not None
    path = [wire[HDR + 32 * j:HDR + 32 * (j + 1)] for j in range(k)]
    sig = wire[HDR + 32 * k:HDR + 32 * k + S]
    p = bytes([NB]) + wire[HDR + 32 * k + S:]
    root = _root_from_proof(i, n, _leaf(to + p), path)
    if root is None:
        return fail("invalid_message", kid)
    ck = f"{kid}:{bid.hex()}:{root.hex()}"
    if cache is None or ck not in cache:
        bh = bytes([NB]) + wire[1:2] + kid_b + bid + wire[7:11] + signed_at + root
        if not _verify(alg, sig, bh, rec.public_key, NB_CTX):
            return fail("bad_signature", kid)
        if cache is not None:
            cache.add(ck)
    th = to.hex()
    if not (th in recipient_key_ids or (th == BROADCAST and accept_broadcast)):
        return fail("recipient_mismatch", kid)
    msg = _decode(p)
    if isinstance(msg, str):
        return fail(msg, kid)
    if msg["type"] in ACTION_TYPES:
        return fail("format_not_allowed", kid)
    if replay_guard is None:
        raise TypeError("verify_batch_message: live mode needs a replay_guard")
    r = replay_guard.check(kid, msg["id"], parse_ts(msg["timestamp"]), "nq")
    if r:
        return fail(r, kid)
    return BatchResult(True, kid, msg, None, bid.hex(), i, n)


# ─── Stream ────────────────────────────────────────────────────────────────


def _chain_start(alg: int, key_id: bytes, to: bytes, stream_id: bytes, started_at: int) -> bytes:
    return _h(NS_CTX, b"\x00", bytes([alg]), key_id, to, stream_id, _u64(started_at))


class StreamSigner:
    """Signs a stream to one recipient. `frame()` returns the frame and, when due, a checkpoint."""

    def __init__(self, signer: Signer, to: str, stream_id: Optional[bytes] = None, started_at: Optional[int] = None,
                 now=None):
        self._s = signer
        self._now = now or _now_ms
        self.key_id = hashlib.sha256(signer.public_key).digest()
        self.to = bytes.fromhex(to)
        self.stream_id = stream_id if stream_id is not None else os.urandom(16)
        self.started_at = started_at if started_at is not None else self._now()
        self._c = _chain_start(ALG_BYTE[signer.alg], self.key_id, self.to, self.stream_id, self.started_at)
        self._j = self._pending = self._since = 0
        self._ended = False

    def open(self) -> bytes:
        """The opening checkpoint (j = 0). Send it first."""
        return self._checkpoint(False)

    def frame(self, msg: VernotJ) -> list[bytes]:
        if self._ended:
            raise VernotError("invalid_message", "stream ended")
        p = _body(msg, NS)
        self._j += 1
        self._c = _h(self._c, _u32(self._j), hashlib.sha256(p).digest())
        if self._pending == 0:
            self._since = self._now()
        self._pending += 1
        out = [bytes([NS, 0x02]) + self.stream_id + _u32(self._j) + _u32(len(p)) + p]
        if self._pending >= STREAM_MAX_PENDING or self._now() - self._since >= STREAM_CHECKPOINT_MS:
            out.append(self._checkpoint(False))
        return out

    def flush(self) -> Optional[bytes]:
        """A checkpoint now if frames are pending (call from a timer at least every second)."""
        return self._checkpoint(False) if self._pending else None

    def end(self) -> bytes:
        r = self._checkpoint(True)
        self._ended = True
        return r

    def _checkpoint(self, end: bool) -> bytes:
        unsigned = b"".join([bytes([NS, 0x03, 1 if end else 0, ALG_BYTE[self._s.alg]]), self.key_id, self.to,
                             self.stream_id, _u64(self.started_at), _u32(self._j), self._c])
        self._pending = 0
        return unsigned + _sign(self._s, unsigned, NS_CTX)


@dataclass
class StreamStep:
    delivered: list[VernotJ] = field(default_factory=list)
    error: Optional[str] = None
    ended: bool = False


class StreamReceiver:
    """Receives one stream in order. Frames are handed out only once a checkpoint covers them."""

    def __init__(self, resolver: KeyResolver, recipient_key_ids: list[str], replay_guard: ReplayGuard,
                 allow_stream: bool = False, skew_ms: int = 30_000, now=None):
        self._resolver, self._me, self._guard = resolver, recipient_key_ids, replay_guard
        self._allow, self._skew, self._now = allow_stream, skew_ms, now or _now_ms
        self._rec: Optional[KeyRecord] = None
        self._alg = ML_DSA_44
        self._hdr: Optional[bytes] = None
        self._sid: Optional[bytes] = None
        self._started = 0
        self._c = b""
        self._j = 0
        self._pending: list[tuple[VernotJ, int]] = []
        self._error: Optional[str] = None
        self._ended = False
        self.key_id = ""

    def _fail(self, code: str) -> StreamStep:
        self._error = code
        self._pending = []
        return StreamStep([], code)

    def tick(self) -> Optional[StreamStep]:
        """Checks pending limits; call from a timer too."""
        if self._error or not self._pending:
            return None
        if len(self._pending) > STREAM_MAX_PENDING or self._now() - self._pending[0][1] > STREAM_MAX_PENDING_MS:
            return self._fail("truncated")
        return None

    def push(self, record: bytes) -> StreamStep:
        if self._error:
            return StreamStep([], self._error)
        if self._ended:
            return self._fail("invalid_message")
        t = self.tick()
        if t:
            return t
        if len(record) < 2 or record[0] != NS:
            return self._fail("invalid_message")
        if record[1] == 0x02:
            return self._on_frame(record)
        if record[1] == 0x03:
            return self._on_checkpoint(record)
        return self._fail("invalid_message")

    def close(self) -> StreamStep:
        """The transport closed. Without a verified end checkpoint the stream is truncated."""
        if self._error:
            return StreamStep([], self._error)
        return StreamStep([], None, True) if self._ended else self._fail("truncated")

    def _on_frame(self, r: bytes) -> StreamStep:
        if self._sid is None or len(r) < 26:
            return self._fail("truncated" if self._sid is not None else "invalid_message")
        j, ln = struct.unpack(">II", r[18:26])
        if r[2:18] != self._sid or j != self._j + 1:
            return self._fail("invalid_message")
        if len(r) != 26 + ln:
            return self._fail("truncated" if len(r) < 26 + ln else "invalid_message")
        p = r[26:]
        if p[0] != NS:
            return self._fail("invalid_message")
        msg = _decode(p)
        if isinstance(msg, str):
            return self._fail(msg)
        if msg["type"] in ACTION_TYPES:
            return self._fail("format_not_allowed")
        ts = parse_ts(msg["timestamp"])
        if ts < self._started - self._skew or ts > self._now() + self._skew:
            return self._fail("invalid_message")
        self._j += 1
        self._c = _h(self._c, _u32(self._j), hashlib.sha256(p).digest())
        self._pending.append((msg, self._now()))
        if len(self._pending) > STREAM_MAX_PENDING:
            return self._fail("truncated")
        return StreamStep()

    def _on_checkpoint(self, r: bytes) -> StreamStep:
        if len(r) < 4:
            return self._fail("truncated")
        flags, alg = r[2], BYTE_ALG.get(r[3])
        if flags & 0xFE or not alg:
            return self._fail("invalid_message")
        size = 128 + SIG_SIZE[alg]
        if len(r) != size:
            return self._fail("truncated" if len(r) < size else "invalid_message")
        unsigned, sig = r[:128], r[128:]
        kid_b, to, sid = r[4:36], r[36:68], r[68:84]
        started, = struct.unpack(">Q", r[84:92])
        j, = struct.unpack(">I", r[92:96])
        c, hdr = r[96:128], r[3:92]
        ended = bool(flags & 1)
        if self._hdr is None:
            if j != 0:
                return self._fail("invalid_message")
            self.key_id = kid_b.hex()
            if not self._allow:
                return self._fail("format_not_allowed")
            rec = resolve_key(self._resolver, self.key_id)
            bad = _check_key(rec, self.key_id, kid_b, alg, "NS", self._now())
            if bad:
                return self._fail(bad)
            assert rec is not None
            c0 = _chain_start(r[3], kid_b, to, sid, started)
            if c != c0 or not _verify(alg, sig, unsigned, rec.public_key, NS_CTX):
                return self._fail("bad_signature")
            if to.hex() not in self._me:
                return self._fail("recipient_mismatch")
            fr = self._guard.check(self.key_id, sid.hex(), started, "ns")
            if fr:
                return self._fail(fr)
            self._rec, self._alg, self._hdr, self._sid, self._started, self._c = rec, alg, hdr, sid, started, c0
            self._ended = ended
            return StreamStep([], None, ended)
        if hdr != self._hdr or j != self._j:
            return self._fail("invalid_message")
        assert self._rec is not None
        if c != self._c or not _verify(self._alg, sig, unsigned, self._rec.public_key, NS_CTX):
            return self._fail("bad_signature")
        # The key must still be good when a checkpoint releases frames (spec 8.7).
        if self._now() - self._started > STREAM_MAX_LIFETIME_MS:
            return self._fail("stale")
        rec = resolve_key(self._resolver, self.key_id)
        bad = _check_key(rec, self.key_id, kid_b, alg, "NS", self._now())
        if bad:
            return self._fail(bad)
        assert rec is not None
        if rec.public_key != self._rec.public_key:
            return self._fail("key_mismatch")
        delivered = [m for m, _ in self._pending]
        self._pending = []
        self._ended = ended
        return StreamStep(delivered, None, ended)


NS_STAMP = 0x04
_CP_FIXED = 128


def stream_stamp_wires(records: list[bytes]) -> list[bytes]:
    """One stamp wire (0x15 0x04, spec 10.4.4) per frame of a recorded stream, each under the first
    checkpoint that covers it. Raises ValueError("invalid_message") for frames out of order, from another
    stream or not matching a checkpoint, and ValueError("truncated") for frames no checkpoint covers."""
    frames: list[bytes] = []
    chain: list[bytes] = []  # chain[j] = c(j); chain[0] from the opening checkpoint
    out: list[bytes] = []
    covered, stream_id = 0, None
    for r in records:
        if len(r) < 2 or r[0] != 0x15:
            raise ValueError("invalid_message")
        if r[1] == 0x02:
            j = int.from_bytes(r[18:22], "big")
            if stream_id is None or r[2:18] != stream_id or j != len(frames) + 1:
                raise ValueError("invalid_message")
            n = int.from_bytes(r[22:26], "big")
            if len(r) != 26 + n:
                raise ValueError("invalid_message")
            frames.append(r[26:])
            chain.append(_h(chain[j - 1], _u32(j), hashlib.sha256(r[26:]).digest()))
        elif r[1] == 0x03:
            big_j = int.from_bytes(r[92:96], "big")
            if stream_id is None:
                if big_j != 0:
                    raise ValueError("invalid_message")
                stream_id, chain = r[68:84], [r[96:128]]
                continue
            if big_j != len(frames) or r[96:128] != chain[big_j] or r[68:84] != stream_id:
                raise ValueError("invalid_message")
            for j in range(covered + 1, big_j + 1):
                if big_j - j > STREAM_MAX_PENDING:
                    raise ValueError("invalid_message")
                later = b"".join(hashlib.sha256(f).digest() for f in frames[j:big_j])
                out.append(bytes([0x15, NS_STAMP]) + r + _u32(j) + chain[j - 1] + _u32(len(frames[j - 1])) + frames[j - 1] + later)
            covered = big_j
        else:
            raise ValueError("invalid_message")
    if covered != len(frames):
        raise ValueError("truncated")
    return out
