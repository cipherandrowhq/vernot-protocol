# SPDX-License-Identifier: Apache-2.0
"""Composite ML-DSA-44 + Ed25519 signatures, id-MLDSA44-Ed25519-SHA512 (RFC 10073). Port of src/vernot/composite.ts.

Keys interoperate with the TypeScript SDK: the secret key is ML-DSA seed (32) || Ed25519 private key (32).
"""
from __future__ import annotations

import hashlib
import os

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric import ed25519, mldsa
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from . import ed25519_strict

PREFIX = b"CompositeAlgorithmSignatures2025"
LABEL = b"COMPSIG-MLDSA44-Ed25519-SHA512"
OID = "1.3.6.1.5.5.7.6.39"
MLDSA44_PK, MLDSA44_SIG = 1312, 2420
PK_SIZE, SK_SIZE, SIG_SIZE = 1344, 64, 2484


def m_prime(msg: bytes, ctx: bytes = b"") -> bytes:
    if len(ctx) > 255:
        raise ValueError("composite: ctx longer than 255 bytes")
    return PREFIX + LABEL + bytes([len(ctx)]) + ctx + hashlib.sha512(msg).digest()


def _raw(pk) -> bytes:
    return pk.public_bytes(Encoding.Raw, PublicFormat.Raw)


def keygen(seed: bytes | None = None) -> tuple[bytes, bytes]:
    """(public key 1344, secret key 64) from an optional 64-byte seed."""
    s = seed if seed is not None else os.urandom(64)
    if len(s) != 64:
        raise ValueError("composite: seed must be 64 bytes")
    m = mldsa.MLDSA44PrivateKey.from_seed_bytes(s[:32])
    e = ed25519.Ed25519PrivateKey.from_private_bytes(s[32:])
    return _raw(m.public_key()) + _raw(e.public_key()), bytes(s)


def public_key(sk: bytes) -> bytes:
    if len(sk) != SK_SIZE:
        raise ValueError("composite: secret key must be 64 bytes")
    return keygen(sk)[0]


def sign(msg: bytes, sk: bytes, ctx: bytes = b"") -> bytes:
    if len(sk) != SK_SIZE:
        raise ValueError("composite: secret key must be 64 bytes")
    mp = m_prime(msg, ctx)
    m = mldsa.MLDSA44PrivateKey.from_seed_bytes(sk[:32])
    e = ed25519.Ed25519PrivateKey.from_private_bytes(sk[32:])
    return m.sign(mp, LABEL) + e.sign(mp)


def verify(sig: bytes, msg: bytes, pk: bytes, ctx: bytes = b"") -> bool:
    """True only when both components verify. Wrong lengths are False."""
    if len(sig) != SIG_SIZE or len(pk) != PK_SIZE:
        return False
    try:
        mp = m_prime(msg, ctx)
    except ValueError:
        return False
    ok = True
    try:
        mldsa.MLDSA44PublicKey.from_public_bytes(pk[:MLDSA44_PK]).verify(sig[:MLDSA44_SIG], mp, LABEL)
    except (InvalidSignature, ValueError):
        ok = False
    # Strict Ed25519, same rules as the TypeScript SDK (no small-order keys, cofactored check).
    if not ed25519_strict.verify(sig[MLDSA44_SIG:], mp, pk[MLDSA44_PK:]):
        ok = False
    return ok
