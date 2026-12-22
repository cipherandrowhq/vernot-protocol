# SPDX-License-Identifier: Apache-2.0
"""Checking public time anchors of receipt log checkpoints (spec 10.6), offline.

Port of the verifying side of the TypeScript SDK's anchor code: RFC 3161 time-stamp tokens
under pinned TSA keys, the OpenTimestamps file shape, and Sigstore Rekor entries. Making
anchors (talking to TSAs, calendars and Rekor) is not ported: this module never uses the network.

An anchor record holds a statement {type: "vernot-anchor-v1", checkpoints: [...]}, the SHA-256
of its JCS form, two or more RFC 3161 tokens over that digest, an optional .ots file and an
optional Rekor entry. verify_anchor returns the earliest TSA time: the statement, and so every
checkpoint in it, existed by then.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Optional

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
from cryptography.hazmat.primitives.serialization import load_der_public_key

from .jcs import jcs
from .receipts import Checkpoint, verify_checkpoint, verify_consistency

__all__ = [
    "PINNED_ANCHOR_SPKI_B64",
    "ANCHOR_TYPE", "ANCHOR_MAX_AGE_MS", "DEFAULT_TSA_PINS", "REKOR_PUBLIC", "REKOR_KEYS",
    "TimestampError", "TsaToken", "verify_timestamp", "OtsSummary", "read_ots_file", "RekorCheck", "verify_rekor_entry",
    "AnchorCheck", "RekorTrust", "anchor_digest", "verify_anchor", "anchored_checkpoints", "anchored_checkpoint",
    "consistent_with_anchor",
]

ANCHOR_TYPE = "vernot-anchor-v1"
ANCHOR_MAX_AGE_MS = 2 * 3600_000  # anchors are made hourly; a client accepts one up to this old
_MAX_TOKEN_BYTES, _MAX_OTS_BYTES, _MAX_TSA, _MAX_CHECKPOINTS = 65_536, 16_384, 4, 8

# SHA-256 of the SPKI of each trusted TSA key (the signer's or its issuing CA's), as in the TypeScript SDK.
DEFAULT_TSA_PINS: tuple[tuple[str, str], ...] = (
    ("freetsa root CA", "52c54ba340885605314daa1857c8763b94087d05c636092938d4e2d1818e99b5"),
    ("DigiCert Trusted G4 TimeStamping RSA4096 SHA256 2025 CA1", "6806f8c7f9c356a294a28796c4db6425d132ca877bf4fded0c2bb00e38807c28"),
    ("Sectigo Public Time Stamping CA R41", "c42aa59c36d8b8f98a47939a22330ac964101cab91a2566c32d06a8214ce4465"),
)

REKOR_PUBLIC = "https://rekor.sigstore.dev"
REKOR_STAGING = "https://rekor.sigstage.dev"
# Rekor log keys (ECDSA P-256 SPKI, base64).
REKOR_KEYS = {
    REKOR_PUBLIC: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2G2Y+2tabdTV5BcGiBIx0a9fAFwrkBbmLSGtks4L3qX6yYY0zufBnhC8Ur/iy55GhWP/9A/bY2LhC30M9+RYtw==",
    REKOR_STAGING: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEDODRU688UYGuy54mNUlaEBiQdTE9nYLr0lg6RXowI/QV/RE1azBn4Eg5/2uTOMbhB1/gfcHzijzFi9Tk+g1Prg==",
}
# The production anchor key (ECDSA P-256 SPKI, base64), also pinned in the spec.
PINNED_ANCHOR_SPKI_B64 = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEzMfTycboen8APInBFwXX6/TNsD3OdcUd+CfWBHgu5Fqo9A+IgedEX1zRbc/Is/OyMvnrDRFHmZHFshyIX/M9hA=="


def _unb64(s: str) -> bytes:
    """Standard base64 (whitespace and missing padding allowed, like atob). Raises on anything else."""
    if not isinstance(s, str):
        raise ValueError("not a string")
    t = re.sub(r"[\t\n\f\r ]", "", s).rstrip("=")
    if len(t) % 4 == 1:
        raise ValueError("bad base64")
    t += "=" * (-len(t) % 4)
    return base64.b64decode(t, validate=True)


def _iso(ms: int) -> str:
    d = datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    return d.strftime("%Y-%m-%dT%H:%M:%S.") + f"{ms % 1000:03d}Z"


# ─── DER ────────────────────────────────────────────────────────────────────


@dataclass
class _Der:
    tag: int
    start: int
    hdr: int
    length: int
    end: int


def _der(buf: bytes, off: int = 0) -> _Der:
    if off + 2 > len(buf):
        raise ValueError("der: truncated")
    tag = buf[off]
    if tag & 0x1F == 0x1F:
        raise ValueError("der: high tag numbers not supported")
    ln, hdr = buf[off + 1], 2
    if ln & 0x80:
        n = ln & 0x7F
        if n == 0 or n > 4 or off + 2 + n > len(buf):
            raise ValueError("der: bad length")
        ln = int.from_bytes(buf[off + 2:off + 2 + n], "big")
        hdr += n
    end = off + hdr + ln
    if end > len(buf):
        raise ValueError("der: truncated")
    return _Der(tag, off, hdr, ln, end)


def _kids(buf: bytes, e: _Der) -> list[_Der]:
    out, p = [], e.start + e.hdr
    while p < e.end:
        c = _der(buf, p)
        out.append(c)
        p = c.end
    return out


def _body(buf: bytes, e: _Der) -> bytes:
    return buf[e.start + e.hdr:e.end]


def _raw(buf: bytes, e: _Der) -> bytes:
    return buf[e.start:e.end]


def _oid(buf: bytes, e: _Der) -> str:
    if e.tag != 0x06:
        raise ValueError("der: expected OID")
    b = _body(buf, e)
    parts, v = [b[0] // 40, b[0] % 40], 0
    for x in b[1:]:
        v = v * 128 + (x & 0x7F)
        if not x & 0x80:
            parts.append(v)
            v = 0
    return ".".join(str(p) for p in parts)


def _int_bytes(n: bytes) -> bytes:
    i = 0
    while i < len(n) - 1 and n[i] == 0:
        i += 1
    v = n[i:]
    return b"\x00" + v if v and v[0] & 0x80 else v


def _time(buf: bytes, e: _Der) -> int:
    """UTCTime or GeneralizedTime to milliseconds (fractions of a second dropped, as in the TS SDK)."""
    s = _body(buf, e).decode("ascii")
    if e.tag == 0x17:
        m = re.fullmatch(r"(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z", s)
    else:
        m = re.fullmatch(r"(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.\d+)?Z", s)
    if not m:
        raise ValueError("der: bad time")
    y = int(m.group(1))
    if e.tag == 0x17:
        y += 2000 if y < 50 else 1900
    d = datetime(y, int(m.group(2)), int(m.group(3)), int(m.group(4)), int(m.group(5)), int(m.group(6)), tzinfo=timezone.utc)
    return int(d.timestamp()) * 1000


_HASH = {"2.16.840.1.101.3.4.2.1": "SHA-256", "2.16.840.1.101.3.4.2.2": "SHA-384", "2.16.840.1.101.3.4.2.3": "SHA-512"}
_HASH_OBJ = {"SHA-256": hashes.SHA256, "SHA-384": hashes.SHA384, "SHA-512": hashes.SHA512}
_HASHLIB = {"SHA-256": "sha256", "SHA-384": "sha384", "SHA-512": "sha512"}
_SIG: dict[str, tuple[str, Optional[str]]] = {
    "1.2.840.113549.1.1.1": ("rsa", None),
    "1.2.840.113549.1.1.11": ("rsa", "SHA-256"), "1.2.840.113549.1.1.12": ("rsa", "SHA-384"),
    "1.2.840.113549.1.1.13": ("rsa", "SHA-512"),
    "1.2.840.10045.4.3.2": ("ecdsa", "SHA-256"), "1.2.840.10045.4.3.3": ("ecdsa", "SHA-384"),
    "1.2.840.10045.4.3.4": ("ecdsa", "SHA-512"),
}
_CURVES = ("secp256r1", "secp384r1", "secp521r1")
#: Checks a signature algorithm this module does not know: (spki, sig_alg, data, sig) -> True, False, or None for unknown.
ExtraSig = Callable[[bytes, str, bytes, bytes], Optional[bool]]


@dataclass
class _Cert:
    tbs: bytes
    issuer: bytes
    serial: bytes
    subject: bytes
    spki: bytes
    sig_alg: str
    sig: bytes
    not_before: int
    not_after: int
    eku: list[str]


def _parse_cert(raw: bytes) -> _Cert:
    top = _der(raw)
    tbs_e, alg_e, sig_e = _kids(raw, top)[:3]
    t = _kids(raw, tbs_e)
    if t[0].tag == 0xA0:
        t = t[1:]
    serial_e, _, issuer_e, validity_e, subject_e, spki_e = t[:6]
    nb, na = _kids(raw, validity_e)[:2]
    eku: list[str] = []
    exts = next((x for x in t if x.tag == 0xA3), None)
    if exts is not None:
        for ext in _kids(raw, _kids(raw, exts)[0]):
            f = _kids(raw, ext)
            if _oid(raw, f[0]) != "2.5.29.37":
                continue
            val = _body(raw, f[-1])
            for o in _kids(val, _der(val)):
                eku.append(_oid(val, o))
    return _Cert(_raw(raw, tbs_e), _raw(raw, issuer_e), _body(raw, serial_e), _raw(raw, subject_e), _raw(raw, spki_e),
                 _oid(raw, _kids(raw, alg_e)[0]), _body(raw, sig_e)[1:], _time(raw, nb), _time(raw, na), eku)


def _verify_sig(spki: bytes, sig_alg: str, digest_alg: Optional[str], data: bytes, sig: bytes, extra: Optional[ExtraSig] = None) -> bool:
    x = extra(spki, sig_alg, data, sig) if extra else None
    if x is not None:
        return x
    s = _SIG.get(sig_alg)
    h = (s[1] or digest_alg) if s else None
    if not s or not h or h not in _HASH_OBJ:
        return False
    try:
        pk = load_der_public_key(spki)
        if s[0] == "rsa":
            if not isinstance(pk, rsa.RSAPublicKey):
                return False
            pk.verify(sig, data, padding.PKCS1v15(), _HASH_OBJ[h]())
            return True
        if not isinstance(pk, ec.EllipticCurvePublicKey) or pk.curve.name not in _CURVES:
            return False
        pk.verify(sig, data, ec.ECDSA(_HASH_OBJ[h]()))
        return True
    except (InvalidSignature, ValueError, TypeError):
        return False


# ─── RFC 3161 ───────────────────────────────────────────────────────────────


class TimestampError(Exception):
    """code: malformed, not_granted, wrong_digest, wrong_nonce, bad_signature or untrusted."""

    def __init__(self, code: str, msg: Optional[str] = None):
        super().__init__(msg or code)
        self.code = code


@dataclass
class TsaToken:
    gen_time: str
    serial: str
    signer_spki_sha256: str
    anchor_spki_sha256: str


def verify_timestamp(resp: bytes, digest: bytes, pins: list[str], nonce: Optional[bytes] = None, extra_sig: Optional[ExtraSig] = None) -> TsaToken:
    """Verifies a TimeStampResp (or a bare token ContentInfo) over `digest`. `pins` are hex SHA-256
    hashes of SubjectPublicKeyInfo DER: the signer's, or an issuer's carried in the token.
    Raises TimestampError."""
    try:
        return _verify_ts(bytes(resp), bytes(digest), [p.lower() for p in pins], nonce, extra_sig)
    except TimestampError:
        raise
    except Exception as e:  # anything malformed
        raise TimestampError("malformed", str(e)) from None


def _verify_ts(resp: bytes, digest: bytes, pins: list[str], nonce: Optional[bytes], extra: Optional[ExtraSig]) -> TsaToken:
    top = _der(resp)
    if top.end != len(resp):
        raise TimestampError("malformed", "trailing bytes")
    parts = _kids(resp, top)
    if parts[0].tag == 0x30:  # TimeStampResp = SEQ { PKIStatusInfo, token? }
        status = _kids(resp, parts[0])[0]
        st = _body(resp, status)
        if status.tag != 0x02 or len(st) != 1 or st[0] > 1:
            raise TimestampError("not_granted")
        if len(parts) < 2:
            raise TimestampError("not_granted", "no token")
        top = parts[1]
        parts = _kids(resp, top)
    if _oid(resp, parts[0]) != "1.2.840.113549.1.7.2":
        raise TimestampError("malformed", "not SignedData")
    sd = _kids(resp, _kids(resp, parts[1])[0])
    eci = _kids(resp, sd[2])
    if _oid(resp, eci[0]) != "1.2.840.113549.1.9.16.1.4":
        raise TimestampError("malformed", "not TSTInfo")
    tst = _body(resp, _kids(resp, eci[1])[0])
    certs_e = next((x for x in sd if x.tag == 0xA0), None)
    certs = [_parse_cert(_raw(resp, c)) for c in _kids(resp, certs_e) if c.tag == 0x30] if certs_e else []
    signer_infos = _kids(resp, sd[-1])
    if len(signer_infos) != 1:
        raise TimestampError("malformed", "need exactly one signer")
    si = _kids(resp, signer_infos[0])
    sid = si[1]
    digest_alg = _HASH.get(_oid(resp, _kids(resp, si[2])[0]))
    attrs_e = si[3]
    if not digest_alg or attrs_e.tag != 0xA0:
        raise TimestampError("malformed", "signed attributes required")
    sig_alg = _oid(resp, _kids(resp, si[4])[0])
    signature = _body(resp, si[5])

    t = _kids(tst, _der(tst))
    imprint = _kids(tst, t[2])
    if _oid(tst, _kids(tst, imprint[0])[0]) != "2.16.840.1.101.3.4.2.1" or _body(tst, imprint[1]) != digest:
        raise TimestampError("wrong_digest")
    serial = _body(tst, t[3]).hex()
    gen_time = _time(tst, t[4])
    if nonce is not None:
        n = next((x for x in t[5:] if x.tag == 0x02), None)
        if n is None or _int_bytes(_body(tst, n)) != _int_bytes(nonce):
            raise TimestampError("wrong_nonce")

    md, ct = None, ""
    for a in _kids(resp, attrs_e):
        f = _kids(resp, a)
        oid = _oid(resp, f[0])
        v = _kids(resp, f[1])[0]
        if oid == "1.2.840.113549.1.9.4":
            md = _body(resp, v)
        if oid == "1.2.840.113549.1.9.3":
            ct = _oid(resp, v)
    if ct != "1.2.840.113549.1.9.16.1.4" or md is None or md != hashlib.new(_HASHLIB[digest_alg], tst).digest():
        raise TimestampError("bad_signature", "messageDigest")
    signed_attrs = b"\x31" + _raw(resp, attrs_e)[1:]

    if sid.tag != 0x30:
        raise TimestampError("malformed", "signer id must be issuerAndSerialNumber")
    sid_issuer, sid_serial = _kids(resp, sid)[:2]
    signer = next((c for c in certs if c.issuer == _raw(resp, sid_issuer) and c.serial == _body(resp, sid_serial)), None)
    if signer is None:
        raise TimestampError("untrusted", "signer certificate not in token")
    if not _verify_sig(signer.spki, sig_alg, digest_alg, signed_attrs, signature, extra):
        raise TimestampError("bad_signature")
    if "1.3.6.1.5.5.7.3.8" not in signer.eku:
        raise TimestampError("untrusted", "signer lacks timeStamping EKU")
    if gen_time < signer.not_before or gen_time > signer.not_after:
        raise TimestampError("untrusted", "genTime outside signer validity")

    signer_pin = hashlib.sha256(signer.spki).hexdigest()
    if signer_pin in pins:
        return TsaToken(_iso(gen_time), serial, signer_pin, signer_pin)
    for ca in certs:  # one level up: a pinned issuer in the token that signed the signer certificate
        if ca is signer or ca.subject != signer.issuer:
            continue
        ca_pin = hashlib.sha256(ca.spki).hexdigest()
        if ca_pin not in pins or gen_time < ca.not_before or gen_time > ca.not_after:
            continue
        if _verify_sig(ca.spki, signer.sig_alg, None, signer.tbs, signer.sig, extra):
            return TsaToken(_iso(gen_time), serial, signer_pin, ca_pin)
    raise TimestampError("untrusted", "no pinned key")


# ─── OpenTimestamps ─────────────────────────────────────────────────────────

_OTS_MAGIC = bytes([
    0x00, 0x4F, 0x70, 0x65, 0x6E, 0x54, 0x69, 0x6D, 0x65, 0x73, 0x74, 0x61, 0x6D, 0x70, 0x73, 0x00,
    0x00, 0x50, 0x72, 0x6F, 0x6F, 0x66, 0x00, 0xBF, 0x89, 0xE2, 0xE8, 0x84, 0xE8, 0x92, 0x94,
])
_OTS_PENDING = "83dfe30d2ef90c8e"
_OTS_BITCOIN = "0588960d73d71901"


@dataclass
class OtsSummary:
    pending: list[str] = field(default_factory=list)
    bitcoin: list[int] = field(default_factory=list)
    #: (height, merkle_root) for each Bitcoin attestation: the root that block must have, as block explorers write it.
    blocks: list[tuple[int, str]] = field(default_factory=list)


def read_ots_file(file: bytes, digest: bytes) -> OtsSummary:
    """Checks a .ots file is over `digest` and walks it, recomputing each commitment (sha256,
    append, prepend only). Returns the attestations found. A Bitcoin attestation still has to be
    checked against the block header with the OpenTimestamps client (`ots verify`). Raises ValueError."""
    p = 0
    steps = 0
    out = OtsSummary()

    def byte() -> int:
        nonlocal p
        if p + 1 > len(file):
            raise ValueError("ots: truncated")
        p += 1
        return file[p - 1]

    def varuint() -> int:
        v, s = 0, 1
        while True:
            b = byte()
            v += (b & 0x7F) * s
            s *= 128
            if not (b & 0x80 and s < 2 ** 49):
                return v

    def take(n: int) -> bytes:
        nonlocal p
        if p + n > len(file):
            raise ValueError("ots: truncated")
        p += n
        return file[p - n:p]

    if file[:len(_OTS_MAGIC)] != _OTS_MAGIC:
        raise ValueError("ots: bad magic")
    p = len(_OTS_MAGIC)
    if varuint() != 1 or byte() != 0x08:
        raise ValueError("ots: need version 1 and sha256")
    if take(32) != bytes(digest):
        raise ValueError("ots: wrong digest")

    def walk(msg: bytes, depth: int) -> None:
        nonlocal steps
        steps += 1
        if depth > 256 or steps > 10_000:
            raise ValueError("ots: too deep")
        while True:
            tag = byte()
            if tag == 0xFF:
                step(msg, byte(), depth)
                continue
            step(msg, tag, depth)
            return

    def step(msg: bytes, tag: int, depth: int) -> None:
        if tag == 0x00:
            kind = take(8).hex()
            payload = take(varuint())
            if kind == _OTS_PENDING:
                out.pending.append(payload[1:].decode("utf-8", errors="replace"))
            elif kind == _OTS_BITCOIN:
                h, s, i = 0, 1, 0
                while True:
                    b = payload[i]
                    i += 1
                    h += (b & 0x7F) * s
                    s *= 128
                    if not b & 0x80:
                        break
                out.bitcoin.append(h)
                out.blocks.append((h, msg[::-1].hex()))
            return
        if tag == 0x08:
            nxt = hashlib.sha256(msg).digest()
        elif tag in (0xF0, 0xF1):
            arg = take(varuint())
            nxt = msg + arg if tag == 0xF0 else arg + msg
        else:
            raise ValueError(f"ots: unsupported op 0x{tag:x}")
        walk(nxt, depth + 1)

    walk(bytes(digest), 0)
    if p != len(file):
        raise ValueError("ots: trailing bytes")
    return out


# ─── Sigstore Rekor ─────────────────────────────────────────────────────────


@dataclass
class RekorCheck:
    ok: bool
    reason: Optional[str] = None
    digest: Optional[str] = None
    integrated_time: Optional[int] = None


def _spki_pem(spki: bytes) -> str:
    s = base64.b64encode(spki).decode("ascii")
    return "-----BEGIN PUBLIC KEY-----\n" + "\n".join(s[i:i + 64] for i in range(0, len(s), 64)) + "\n-----END PUBLIC KEY-----\n"


def _verify_p256(spki: bytes, der_sig: bytes, data: bytes) -> bool:
    try:
        pk = load_der_public_key(spki)
        if not isinstance(pk, ec.EllipticCurvePublicKey) or pk.curve.name != "secp256r1":
            return False
        pk.verify(der_sig, data, ec.ECDSA(hashes.SHA256()))
        return True
    except (InvalidSignature, ValueError, TypeError):
        return False


def verify_rekor_entry(e: Any, anchor_spki: bytes, *, rekor_key: Optional[str] = None, artifact: Optional[bytes] = None) -> RekorCheck:
    """Checks one Rekor entry ({uuid, body, integratedTime, logID, logIndex, signedEntryTimestamp}):
    the signed entry timestamp under the pinned Rekor key, a hashedrekord body signed by
    `anchor_spki`, and (when given) that it covers `artifact`."""
    try:
        if not isinstance(e, dict):
            return RekorCheck(False, "malformed")
        st = jcs({"body": e["body"], "integratedTime": e["integratedTime"], "logID": e["logID"], "logIndex": e["logIndex"]}).encode("utf-8")
        rk = _unb64(rekor_key or REKOR_KEYS[REKOR_PUBLIC])
        if not _verify_p256(rk, _unb64(e["signedEntryTimestamp"]), st):
            return RekorCheck(False, "bad_set")
        body_bytes = _unb64(e["body"])
        uuid = e["uuid"]
        if not isinstance(uuid, str) or not re.fullmatch(r"([0-9a-f]{16})?[0-9a-f]{64}", uuid) or uuid[-64:] != hashlib.sha256(b"\x00" + body_bytes).hexdigest():
            return RekorCheck(False, "bad_uuid")
        body = json.loads(body_bytes.decode("utf-8"))
        if not isinstance(body, dict) or body.get("kind") != "hashedrekord" or body.get("apiVersion") != "0.0.1":
            return RekorCheck(False, "wrong_kind")
        spec = body.get("spec") if isinstance(body.get("spec"), dict) else {}
        sig = spec.get("signature") if isinstance(spec.get("signature"), dict) else {}
        pkc = sig.get("publicKey") if isinstance(sig.get("publicKey"), dict) else {}
        pem = _unb64(str(pkc.get("content", ""))).decode("utf-8")
        if re.sub(r"\s+", "", pem) != re.sub(r"\s+", "", _spki_pem(anchor_spki)):
            return RekorCheck(False, "other_key")
        data = spec.get("data") if isinstance(spec.get("data"), dict) else {}
        h = data.get("hash") if isinstance(data.get("hash"), dict) else {}
        digest = str(h.get("value", ""))
        if h.get("algorithm") != "sha256" or not re.fullmatch(r"[0-9a-f]{64}", digest):
            return RekorCheck(False, "bad_hash")
        if artifact is not None:
            if hashlib.sha256(artifact).hexdigest() != digest:
                return RekorCheck(False, "wrong_digest")
            if not _verify_p256(anchor_spki, _unb64(str(sig.get("content"))), artifact):
                return RekorCheck(False, "bad_signature")
        return RekorCheck(True, None, digest, e["integratedTime"])
    except Exception:
        return RekorCheck(False, "malformed")


# ─── Anchors ────────────────────────────────────────────────────────────────


@dataclass
class RekorTrust:
    anchor_spki: bytes
    rekor_key: Optional[str] = None


@dataclass
class AnchorCheck:
    ok: bool
    reason: Optional[str] = None
    anchored_at: Optional[str] = None  # earliest TSA time: the statement existed by then
    tsa: list[TsaToken] = field(default_factory=list)
    ots: Optional[OtsSummary] = None


def anchor_digest(statement: dict[str, Any]) -> bytes:
    return hashlib.sha256(jcs(statement).encode("utf-8")).digest()


def good_tokens(tsa: list[Any], digest: bytes, pins: list[str], extra_sig: Optional[ExtraSig] = None) -> list[TsaToken]:
    """The tokens over `digest` that verify, one for each pin. A bad token does not count."""
    good: list[TsaToken] = []
    seen: set[str] = set()
    for t in tsa:
        try:
            if not isinstance(t, dict) or not isinstance(t.get("token"), str) or not isinstance(t.get("nonce"), str):
                continue
            n = t["nonce"]
            if not re.fullmatch(r"[0-9a-f]{2,64}", n):
                continue
            tok = _unb64(t["token"])
            if len(tok) > _MAX_TOKEN_BYTES:
                continue
            v = verify_timestamp(tok, digest, pins, bytes.fromhex(n[:len(n) // 2 * 2]), extra_sig)
            if v.anchor_spki_sha256 in seen:
                continue
            seen.add(v.anchor_spki_sha256)
            good.append(v)
        except (TimestampError, ValueError, binascii.Error):
            continue  # a bad token does not count
    return good


def verify_anchor(rec: Any, pins: Optional[list[str]] = None, min_tsa: int = 2, rekor: Optional[RekorTrust] = None) -> AnchorCheck:
    """Verifies the digest, at least `min_tsa` TSA tokens under distinct pins, the .ots file if
    present, and the Rekor entry when `rekor` pins an anchor key. Never raises on a malformed record."""
    pins = [p[1] for p in DEFAULT_TSA_PINS] if pins is None else pins
    st = rec.get("statement") if isinstance(rec, dict) else None
    cps = st.get("checkpoints") if isinstance(st, dict) else None
    if (not isinstance(st, dict) or st.get("type") != ANCHOR_TYPE or not isinstance(cps, list) or len(cps) > _MAX_CHECKPOINTS
            or not all(isinstance(c, str) for c in cps)):
        return AnchorCheck(False, "bad_statement")
    assert isinstance(rec, dict)
    tsa = rec.get("tsa")
    if not isinstance(tsa, list) or len(tsa) > _MAX_TSA:
        return AnchorCheck(False, "bad_tsa_list")
    try:
        digest = anchor_digest(st)
    except Exception:
        return AnchorCheck(False, "bad_statement")
    if digest.hex() != rec.get("digest"):
        return AnchorCheck(False, "wrong_digest")
    good = good_tokens(tsa, digest, pins)
    if len(good) < min_tsa:
        return AnchorCheck(False, "too_few_tsa", tsa=good)
    ots: Optional[OtsSummary] = None
    if rec.get("ots") is not None:
        try:
            if not isinstance(rec["ots"], str):
                raise ValueError("ots: not a string")
            f = _unb64(rec["ots"])
            if len(f) > _MAX_OTS_BYTES:
                raise ValueError("ots: too large")
            ots = read_ots_file(f, digest)
        except Exception:
            return AnchorCheck(False, "bad_ots", tsa=good)
    if rekor is not None:  # with a pinned anchor key the record must be in Rekor
        if not rec.get("rekor"):
            return AnchorCheck(False, "not_in_rekor", tsa=good)
        r = verify_rekor_entry(rec["rekor"], rekor.anchor_spki, rekor_key=rekor.rekor_key, artifact=jcs(st).encode("utf-8"))
        if not r.ok:
            return AnchorCheck(False, f"rekor_{r.reason}", tsa=good)
    return AnchorCheck(True, None, sorted(g.gen_time for g in good)[0], good, ots)


def anchored_checkpoints(rec: Any, log_pk: bytes, origin: str) -> list[Checkpoint]:
    """Every checkpoint in an anchor for one log, verified under that log's key."""
    st = rec.get("statement") if isinstance(rec, dict) else None
    notes = st.get("checkpoints") if isinstance(st, dict) else None
    out = []
    for note in notes if isinstance(notes, list) else []:
        try:
            cp = verify_checkpoint(note, log_pk, origin)
        except Exception:
            cp = None
        if cp is not None:
            out.append(cp)
    return out


def anchored_checkpoint(rec: Any, log_pk: bytes, origin: str) -> Optional[Checkpoint]:
    """The checkpoint in an anchor for one log, or None (also None when two disagree)."""
    cps = anchored_checkpoints(rec, log_pk, origin)
    if not cps:
        return None
    return cps[0] if all(c.size == cps[0].size and c.root == cps[0].root for c in cps) else None


def consistent_with_anchor(anchored: Checkpoint, held: Checkpoint, proof: list[bytes]) -> bool:
    """Fork check: a checkpoint you hold must extend (or equal) the anchored one."""
    if held.size < anchored.size:
        return False
    if held.size == anchored.size:
        return held.root == anchored.root
    if anchored.size == 0:
        return True
    return verify_consistency(anchored.size, held.size, anchored.root, held.root, proof)
