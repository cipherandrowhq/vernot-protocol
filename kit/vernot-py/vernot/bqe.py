# SPDX-License-Identifier: Apache-2.0
"""VERNOT-BQE suites 0x03, 0x04 and 0x05 (spec 9.5, 9.7, 9.8): signed, then encrypted to one recipient.

X-Wing (draft-connolly-cfrg-xwing-kem -11) is ML-KEM-768 + X25519, so encryption is hybrid in both
suites. Suite 0x04 signs with HashML-DSA-44 (SHA-256 pre-hash); suite 0x05 with the composite
ML-DSA-44 + Ed25519 key. Port of the receive and send sides of the TypeScript SDK (suite 0x02 is not built).
"""
from __future__ import annotations

import hashlib
import hmac
import os
import struct
from dataclasses import dataclass
from typing import Any, Optional

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import mlkem
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from . import composite, mldsa44
from .jcs import IJsonError, jcs, parse_ijson
from .n import _conf_u16
from .message import CODEBOOK, VernotError, VernotJ, assert_signable, parse_ts

BQE = 0x08
HEADER, XWING_CT, CT_M = 126, 1120, 1088
A_LEN = HEADER + XWING_CT
XWING_PK = 1216
AES_NONCE, TAG, BUCKET, MAX_E = 12, 16, 256, 1_048_576
XWING_LABEL = b"\\.//^\\"
INNER_MAX_AGE_MS, INNER_MAX_SKEW_MS = 24 * 3600_000, 30_000


@dataclass(frozen=True)
class Suite:
    suite: int
    name: str
    alg: str
    ctx: bytes
    commit: bytes
    sig: int
    pk: int
    prehash: bool = False


SUITES = {
    0x03: Suite(0x03, "BQE3", "ML-DSA-44", b"vernot-bqe-v3", b"vernot-bqe-v3-commit\x00", mldsa44.SIG_SIZE, mldsa44.PK_SIZE),
    0x04: Suite(0x04, "BQE4", "ML-DSA-44", b"vernot-bqe-v4", b"vernot-bqe-v4-commit\x00", mldsa44.SIG_SIZE, mldsa44.PK_SIZE, True),
    0x05: Suite(0x05, "BQE5", "MLDSA44-Ed25519", b"vernot-bqe-v5", b"vernot-bqe-v5-commit\x00", composite.SIG_SIZE, composite.PK_SIZE),
}
# Assigned but not built in Python: 0x01 (legacy), 0x02 (by policy only).
NOT_BUILT = {0x01: "legacy_suite", 0x02: "legacy_suite"}
_REVERSE_TYPE = {v: k for k, v in CODEBOOK["types"].items()}


# ─── X-Wing ─────────────────────────────────────────────────────────────────


class XWingKey:
    """An X-Wing recipient key from its 32-byte seed."""

    def __init__(self, seed: bytes):
        if len(seed) != 32:
            raise ValueError("X-Wing secret key must be 32 bytes")
        x = hashlib.shake_256(seed).digest(96)
        self._m = mlkem.MLKEM768PrivateKey.from_seed_bytes(x[:64])
        self._x = X25519PrivateKey.from_private_bytes(x[64:96])
        self.pk_x = self._x.public_key().public_bytes_raw()
        self.public_key = self._m.public_key().public_bytes_raw() + self.pk_x
        self.key_id = hashlib.sha256(self.public_key).digest()

    @staticmethod
    def encapsulate(public_key: bytes) -> tuple[bytes, bytes]:
        """To an X-Wing public key (1,216 bytes): returns (shared secret, 1,120-byte ciphertext)."""
        if len(public_key) != XWING_PK:
            raise ValueError("X-Wing public key must be 1216 bytes")
        pk_m, pk_x = public_key[:1184], public_key[1184:]
        ss_m, ct_m = mlkem.MLKEM768PublicKey.from_public_bytes(pk_m).encapsulate()
        e = X25519PrivateKey.generate()
        ct_x = e.public_key().public_bytes_raw()
        ss_x = e.exchange(X25519PublicKey.from_public_bytes(pk_x))
        return hashlib.sha3_256(ss_m + ss_x + ct_x + pk_x + XWING_LABEL).digest(), ct_m + ct_x

    def decapsulate(self, ct: bytes) -> bytes:
        if len(ct) != XWING_CT:
            raise ValueError("X-Wing ciphertext must be 1120 bytes")
        ss_m = self._m.decapsulate(ct[:CT_M])
        ct_x = ct[CT_M:]
        ss_x = self._x.exchange(X25519PublicKey.from_public_bytes(ct_x))
        return hashlib.sha3_256(ss_m + ss_x + ct_x + self.pk_x + XWING_LABEL).digest()


# ─── Framing ────────────────────────────────────────────────────────────────


@dataclass
class Parsed:
    suite: Suite
    key_id: str
    recipient_kid: bytes
    nonce16: bytes
    sent_at_ms: int
    kc: bytes
    ct: bytes
    a: bytes
    aes_nonce: bytes
    sealed: bytes
    u: bytes
    sig: bytes
    carried_pk: Optional[bytes]


def parse(buf: bytes) -> Parsed:
    """Exact framing (spec 13 step 4.1), before any key lookup. Raises VernotError."""
    if len(buf) < 5:
        raise VernotError("truncated")
    if buf[0] != BQE:
        raise VernotError("unknown_version")
    s = buf[4]
    if s in NOT_BUILT:
        raise VernotError(NOT_BUILT[s])
    if s not in SUITES:
        raise VernotError("unknown_suite")
    su = SUITES[s]
    if len(buf) < 6:
        raise VernotError("truncated")
    if buf[5] & 0xFE:
        raise VernotError("invalid_message", "reserved flag bits set")
    if len(buf) < A_LEN + AES_NONCE + 4 + TAG + 2:
        raise VernotError("truncated")
    (e,) = struct.unpack(">I", buf[A_LEN + AES_NONCE:A_LEN + AES_NONCE + 4])
    if e < BUCKET or e > MAX_E or e % BUCKET:
        raise VernotError("invalid_message", "bad ciphertext length")
    u_end = A_LEN + AES_NONCE + 4 + e + TAG
    if len(buf) < u_end + 2:
        raise VernotError("truncated")
    (sl,) = struct.unpack(">H", buf[u_end:u_end + 2])
    if sl != su.sig:
        raise VernotError("invalid_message", "signature length")
    expected = u_end + 2 + su.sig + (su.pk if buf[5] & 1 else 0)
    if len(buf) < expected:
        raise VernotError("truncated")
    if len(buf) > expected:
        raise VernotError("invalid_message", "trailing bytes")
    return Parsed(su, buf[6:38].hex(), buf[38:70], buf[70:86], struct.unpack(">Q", buf[86:94])[0], buf[94:126],
                  buf[HEADER:A_LEN], buf[:A_LEN], buf[A_LEN:A_LEN + AES_NONCE], buf[A_LEN + AES_NONCE + 4:u_end],
                  buf[:u_end], buf[u_end + 2:u_end + 2 + su.sig], buf[u_end + 2 + su.sig:] if buf[5] & 1 else None)


def verify_signature(p: Parsed, sender_pk: bytes) -> bool:
    if p.suite.suite == 0x05:
        return composite.verify(p.sig, p.u, sender_pk, p.suite.ctx)
    if p.suite.prehash:
        return mldsa44.verify_prehash(p.sig, p.u, sender_pk, p.suite.ctx)
    return mldsa44.verify(p.sig, p.u, sender_pk, p.suite.ctx)


def header_fault(buf: bytes) -> Optional[str]:
    if buf[1] not in _REVERSE_TYPE:
        return "unknown_type"
    conf = (buf[2] << 8) | buf[3]
    if conf != 0xFFFF and conf > 10000:
        return "invalid_message"
    return None


def _derive(su: Suite, ss: bytes, sender_kid: bytes, recipient_kid: bytes, nonce16: bytes) -> bytes:
    info = su.ctx + bytes([su.suite]) + sender_kid + recipient_kid + nonce16
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=info).derive(ss)


def message_key(p: Parsed, sender_kid: bytes, xw: XWingKey) -> bytes:
    return _derive(p.suite, xw.decapsulate(p.ct), sender_kid, p.recipient_kid, p.nonce16)


def encode(msg: VernotJ, sender_sk: bytes, sender_pk: bytes, recipient_pk: bytes, suite: int = 0x03,
           now_ms: Optional[int] = None) -> bytes:
    """Signs then encrypts msg to one X-Wing recipient (spec 9.5, 9.8). Suite 0x03 takes an ML-DSA-44
    key (32-byte seed), suite 0x04 the same key in pre-hash mode, suite 0x05 a composite key (64 bytes).
    The sender key is carried (flags bit 0)."""
    import time
    if suite not in SUITES:
        raise ValueError("BQE encode: suite must be 0x03, 0x04 or 0x05")
    su = SUITES[suite]
    if len(sender_pk) != su.pk:
        raise VernotError("invalid_message", "sender key does not fit the suite")
    assert_signable(msg)
    type_byte = CODEBOOK["types"][msg["type"]]
    conf = _conf_u16(msg.get("confidence"))
    sender_kid = hashlib.sha256(sender_pk).digest()
    recipient_kid = hashlib.sha256(recipient_pk).digest()
    nonce16 = os.urandom(16)
    ss, ct = XWingKey.encapsulate(recipient_pk)
    k = _derive(su, ss, sender_kid, recipient_kid, nonce16)
    sent_at = int(time.time() * 1000) if now_ms is None else int(now_ms)
    header = (bytes([BQE, type_byte]) + struct.pack(">H", conf) + bytes([su.suite, 0x01]) + sender_kid + recipient_kid
              + nonce16 + struct.pack(">Q", sent_at) + hashlib.sha256(su.commit + k).digest())
    a = header + ct
    t = ('{"id":' + jcs(msg["id"]) + ',"content":' + jcs(msg["content"]) + ',"metadata":' + jcs(msg["metadata"])
         + ',"timestamp":' + jcs(msg["timestamp"]) + "}").encode("utf-8")
    padded = -(-(4 + len(t)) // BUCKET) * BUCKET
    if padded > MAX_E:
        raise VernotError("invalid_message", "message too large for BQE")
    pt = struct.pack(">I", len(t)) + t + bytes(padded - 4 - len(t))
    aes_nonce = os.urandom(AES_NONCE)
    sealed = AESGCM(k).encrypt(aes_nonce, pt, a)
    u = a + aes_nonce + struct.pack(">I", len(sealed) - TAG) + sealed
    sig = (composite.sign(u, sender_sk, su.ctx) if suite == 0x05
           else mldsa44.sign_prehash(u, sender_sk, su.ctx) if su.prehash else mldsa44.sign(u, sender_sk, su.ctx))
    if len(sig) != su.sig:
        raise VernotError("invalid_message", "sender key does not fit the suite")
    return u + struct.pack(">H", su.sig) + sig + sender_pk


def open_message(buf: bytes, p: Parsed, k: bytes) -> Optional[VernotJ]:
    """Key commitment, decrypt, padding, T (spec 9.3 step 8) and the inner timestamp. None on failure."""
    if not hmac.compare_digest(hashlib.sha256(p.suite.commit + k).digest(), p.kc):
        return None
    try:
        pt = AESGCM(k).decrypt(p.aes_nonce, p.sealed, p.a)
    except Exception:
        return None
    (n,) = struct.unpack(">I", pt[:4])
    if n > len(pt) - 4 or any(pt[4 + n:]):
        return None
    try:
        t = parse_ijson(pt[4:4 + n].decode("utf-8"))
    except (IJsonError, UnicodeDecodeError, ValueError):
        return "invalid"  # type: ignore[return-value]
    if not isinstance(t, dict) or sorted(t) != ["content", "id", "metadata", "timestamp"]:
        return "invalid"  # type: ignore[return-value]
    conf = (buf[2] << 8) | buf[3]
    msg: VernotJ = {"id": t["id"], "type": _REVERSE_TYPE[buf[1]], "content": t["content"],
                    "confidence": None if conf == 0xFFFF else conf / 10000, "metadata": t["metadata"],
                    "timestamp": t["timestamp"], "signature": ""}
    try:
        assert_signable(msg)
        ts = parse_ts(msg["timestamp"])
    except (VernotError, ValueError, TypeError):
        return "invalid"  # type: ignore[return-value]
    if not (p.sent_at_ms - INNER_MAX_AGE_MS <= ts <= p.sent_at_ms + INNER_MAX_SKEW_MS):
        return "invalid"  # type: ignore[return-value]
    return msg


def verify_disclosure(buf: bytes, sender_pk: bytes, k: bytes) -> tuple[bool, Any]:
    """Third-party check of a disclosed message key (spec 9.6): (True, message) or (False, reason)."""
    if not isinstance(k, (bytes, bytearray)) or len(k) != 32:
        return False, "invalid_message"
    try:
        p = parse(buf)
    except VernotError:
        return False, "invalid_message"
    if hashlib.sha256(sender_pk).hexdigest() != p.key_id or (p.carried_pk is not None and p.carried_pk != sender_pk):
        return False, "key_mismatch"
    if not verify_signature(p, sender_pk):
        return False, "bad_signature"
    fault = header_fault(buf)
    if fault:
        return False, fault
    m = open_message(buf, p, bytes(k))
    if m is None:
        return False, "decrypt_failed"
    if m == "invalid":
        return False, "invalid_message"
    return True, m
