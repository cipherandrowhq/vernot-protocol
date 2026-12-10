# SPDX-License-Identifier: Apache-2.0
"""Algorithm-agile JOSE verification for the commerce bindings (AP2, UCP, ACP). Mirrors src/vernot/commerce/jose.ts.

VERNOT does not replace a protocol's own signatures: it verifies them and records the result. So this
verifier takes whatever the protocol signs with today (ES256, ES384, EdDSA) and what it is likely to add
next (ML-DSA in JOSE, `kty: "AKP"`, draft-ietf-cose-dilithium), selected by the JWK and the JWS `alg`.
"""
from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass, field
from typing import Any, Callable, Optional, Union

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, ed25519, mldsa
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature, encode_dss_signature
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from ..verify import b64url, from_b64url

__all__ = [
    "JOSE_ALGS", "QUANTUM_VULNERABLE", "b64url", "from_b64url", "jwk_can_verify", "verify_jose", "jwk_thumbprint", "CompactJws",
    "parse_compact_jws", "verify_jws", "sd_hash_fn", "hash_ascii", "sha256b64", "JoseSigner", "generate_jose_signer", "sign_compact_jws",
]

Jwk = dict
JOSE_ALGS = ("ES256", "ES384", "ES512", "EdDSA", "Ed25519", "ML-DSA-44", "ML-DSA-65", "ML-DSA-87")
# Classical algorithms a quantum computer breaks. Used to label evidence, never to refuse.
QUANTUM_VULNERABLE = frozenset({"ES256", "ES384", "ES512", "EdDSA", "Ed25519", "RS256", "PS256"})

_EC = {
    "ES256": ("P-256", ec.SECP256R1, hashes.SHA256, 32),
    "ES384": ("P-384", ec.SECP384R1, hashes.SHA384, 48),
    "ES512": ("P-521", ec.SECP521R1, hashes.SHA512, 66),
}
_MLDSA = {
    "ML-DSA-44": (mldsa.MLDSA44PrivateKey, mldsa.MLDSA44PublicKey),
    "ML-DSA-65": (mldsa.MLDSA65PrivateKey, mldsa.MLDSA65PublicKey),
    "ML-DSA-87": (mldsa.MLDSA87PrivateKey, mldsa.MLDSA87PublicKey),
}


def jwk_can_verify(k: Jwk) -> bool:
    """Is this JWK usable to verify a signature (RFC 7517 4.2, 4.3)?"""
    if k.get("use") == "enc":
        return False
    ops = k.get("key_ops")
    return not (isinstance(ops, list) and "verify" not in ops)


def verify_jose(alg: str, jwk: Jwk, data: bytes, sig: bytes) -> bool:
    """Verifies `sig` over `data` with `jwk` under `alg`. False on any key/algorithm mismatch (no algorithm
    confusion), on a bad signature, or on an algorithm this verifier does not support."""
    if not isinstance(jwk, dict) or not jwk_can_verify(jwk):
        return False
    ka = jwk.get("alg")
    if ka is not None and ka != alg and {ka, alg} != {"EdDSA", "Ed25519"}:
        return False
    try:
        if alg in _EC:
            crv, curve, h, size = _EC[alg]
            if jwk.get("kty") != "EC" or jwk.get("crv") != crv or not isinstance(jwk.get("x"), str) or not isinstance(jwk.get("y"), str):
                return False
            if len(sig) != 2 * size:
                return False
            x, y = int.from_bytes(from_b64url(jwk["x"]), "big"), int.from_bytes(from_b64url(jwk["y"]), "big")
            key = ec.EllipticCurvePublicNumbers(x, y, curve()).public_key()
            der = encode_dss_signature(int.from_bytes(sig[:size], "big"), int.from_bytes(sig[size:], "big"))
            key.verify(der, data, ec.ECDSA(h()))
            return True
        if alg in ("EdDSA", "Ed25519"):
            if jwk.get("kty") != "OKP" or jwk.get("crv") != "Ed25519" or not isinstance(jwk.get("x"), str):
                return False
            ed25519.Ed25519PublicKey.from_public_bytes(from_b64url(jwk["x"])).verify(sig, data)
            return True
        if alg in _MLDSA:
            if jwk.get("kty") != "AKP" or not isinstance(jwk.get("pub"), str):
                return False
            _MLDSA[alg][1].from_public_bytes(from_b64url(jwk["pub"])).verify(sig, data, b"")
            return True
    except (InvalidSignature, ValueError, TypeError, Exception):  # noqa: BLE001 - any failure is "does not verify"
        return False
    return False


def jwk_thumbprint(k: Jwk) -> str:
    """RFC 7638 thumbprint (base64url SHA-256). AKP members follow draft-ietf-cose-dilithium."""
    kty = k.get("kty")
    if kty == "EC":
        req = {"crv": k.get("crv"), "kty": kty, "x": k.get("x"), "y": k.get("y")}
    elif kty == "OKP":
        req = {"crv": k.get("crv"), "kty": kty, "x": k.get("x")}
    elif kty == "AKP":
        req = {"alg": k.get("alg"), "kty": kty, "pub": k.get("pub")}
    else:
        raise ValueError("unsupported_key")
    if any(not isinstance(v, str) for v in req.values()):
        raise ValueError("invalid_key")
    return b64url(hashlib.sha256(json.dumps(req, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).digest())


@dataclass
class CompactJws:
    header: dict
    payload: Optional[dict]
    signing_input: bytes  # the exact bytes that were signed: ASCII(header "." payload)
    signature: bytes
    raw: str


def _json_obj(seg: str) -> dict:
    v = json.loads(from_b64url(seg).decode("utf-8"))
    if not isinstance(v, dict):
        raise ValueError("invalid_message: JOSE segment is not an object")
    return v


def parse_compact_jws(raw: str, detached_payload: Optional[bytes] = None) -> CompactJws:
    """Parses a compact JWS. A detached JWS (`h..s`) has payload None until the caller supplies one."""
    parts = raw.split(".")
    if len(parts) != 3:
        raise ValueError("invalid_message: JWS must have three parts")
    h, p, s = parts
    header = _json_obj(h)
    if "crit" in header:
        raise ValueError("invalid_message: crit not supported")
    seg = p
    if p == "":
        if detached_payload is None:
            raise ValueError("invalid_message: detached JWS needs its payload")
        seg = b64url(detached_payload)
    payload = None if detached_payload is not None else _json_obj(seg)
    return CompactJws(header, payload, f"{h}.{seg}".encode("ascii"), from_b64url(s), raw)


KeyResolverFn = Callable[[dict], Optional[Jwk]]


def verify_jws(jws: CompactJws, allowed: Union[list, tuple], resolve_key: KeyResolverFn) -> dict:
    """Verifies a parsed JWS. `allowed` is the protocol's algorithm policy; `resolve_key` maps the header (kid, jwk,
    x5c...) to a key the caller trusts. The header is never trusted on its own. Returns
    {"ok": True, "alg", "kid", "thumbprint", "quantum_safe"} or {"ok": False, "reason"}."""
    alg = jws.header.get("alg")
    if not isinstance(alg, str) or alg == "none":
        return {"ok": False, "reason": "invalid_message"}
    if alg not in allowed:
        return {"ok": False, "reason": "alg_not_allowed"}
    key = resolve_key(jws.header)
    if not key:
        return {"ok": False, "reason": "key_unknown"}
    if not verify_jose(alg, key, jws.signing_input, jws.signature):
        return {"ok": False, "reason": "bad_signature"}
    kid = jws.header.get("kid")
    return {"ok": True, "alg": alg, "kid": kid if isinstance(kid, str) else None, "thumbprint": jwk_thumbprint(key),
            "quantum_safe": alg not in QUANTUM_VULNERABLE}


def sd_hash_fn(sd_alg: Any) -> Callable[[bytes], bytes]:
    """Hash named by an SD-JWT `_sd_alg` (RFC 9901), sha-256 when absent."""
    if sd_alg is None or sd_alg == "sha-256":
        return lambda b: hashlib.sha256(b).digest()
    if sd_alg == "sha-384":
        return lambda b: hashlib.sha384(b).digest()
    if sd_alg == "sha-512":
        return lambda b: hashlib.sha512(b).digest()
    raise ValueError("invalid_message: unsupported _sd_alg")


def hash_ascii(value: str, sd_alg: Any = None) -> str:
    """base64url(hash(ASCII(value))): the form of sd_hash, checkout_hash and receipt references."""
    return b64url(sd_hash_fn(sd_alg)(value.encode("utf-8")))


def sha256b64(v: Union[bytes, str]) -> str:
    """b64url SHA-256 of bytes or UTF-8 text."""
    return b64url(hashlib.sha256(v.encode("utf-8") if isinstance(v, str) else v).digest())


# ─── Signing, for tests and for parties that use this module to sign ─────────

@dataclass
class JoseSigner:
    alg: str
    public_jwk: Jwk
    _sign: Callable[[bytes], bytes] = field(repr=False)
    kid: Optional[str] = None

    def sign(self, data: bytes) -> bytes:
        return self._sign(data)


def generate_jose_signer(alg: str, kid: Optional[str] = None) -> JoseSigner:
    extra = {"kid": kid} if kid else {}
    if alg in _EC:
        crv, curve, h, size = _EC[alg]
        sk = ec.generate_private_key(curve())
        n = sk.public_key().public_numbers()

        def sign_ec(m: bytes) -> bytes:
            r, s = decode_dss_signature(sk.sign(m, ec.ECDSA(h())))
            return r.to_bytes(size, "big") + s.to_bytes(size, "big")
        jwk = {"kty": "EC", "crv": crv, "x": b64url(n.x.to_bytes(size, "big")), "y": b64url(n.y.to_bytes(size, "big")), "alg": alg, **extra}
        return JoseSigner(alg, jwk, sign_ec, kid)
    if alg in ("EdDSA", "Ed25519"):
        sk2 = ed25519.Ed25519PrivateKey.generate()
        jwk = {"kty": "OKP", "crv": "Ed25519", "x": b64url(sk2.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)), "alg": alg, **extra}
        return JoseSigner(alg, jwk, sk2.sign, kid)
    if alg in _MLDSA:
        sk3 = _MLDSA[alg][0].from_seed_bytes(os.urandom(32))
        jwk = {"kty": "AKP", "alg": alg, "pub": b64url(sk3.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)), **extra}
        return JoseSigner(alg, jwk, lambda m: sk3.sign(m, b""), kid)
    raise ValueError(f"unsupported alg {alg}")


def sign_compact_jws(signer: JoseSigner, header: dict, payload: bytes, detached: bool = False) -> str:
    """Compact JWS over a payload (or detached over raw bytes when `detached` is set)."""
    hdr = {"alg": signer.alg, **({"kid": signer.kid} if signer.kid else {}), **header}
    h = b64url(json.dumps(hdr, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    p = b64url(payload)
    s = b64url(signer.sign(f"{h}.{p}".encode("ascii")))
    return f"{h}..{s}" if detached else f"{h}.{p}.{s}"
