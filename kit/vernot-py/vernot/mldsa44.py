# SPDX-License-Identifier: Apache-2.0
"""ML-DSA-44 (FIPS 204) with a context, over the `cryptography` package: pure, and the
HashML-DSA-44 pre-hash form with SHA-256 (FIPS 204 Algorithms 4 and 5) used by NQ3 and
BQE suite 0x04 (spec 8.4, 9.7).

The Python SDK keeps a 32-byte seed as the secret key. The TypeScript SDK keeps the
2,560-byte expanded key; signatures and public keys are the same either way.
"""
from __future__ import annotations

import hashlib
import os

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric import mldsa
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

PK_SIZE, SIG_SIZE, SEED_SIZE = 1312, 2420, 32
MU_SIZE = 64
# DER of the SHA-256 OID (2.16.840.1.101.3.4.2.1), FIPS 204 Algorithm 4 for SHA-256.
SHA256_OID = bytes.fromhex("0609608648016503040201")


def keygen(seed: bytes | None = None) -> tuple[bytes, bytes]:
    s = seed if seed is not None else os.urandom(32)
    if len(s) != SEED_SIZE:
        raise ValueError("ML-DSA-44: seed must be 32 bytes")
    k = mldsa.MLDSA44PrivateKey.from_seed_bytes(s)
    return k.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw), bytes(s)


def sign(msg: bytes, seed: bytes, ctx: bytes = b"") -> bytes:
    return mldsa.MLDSA44PrivateKey.from_seed_bytes(seed).sign(msg, ctx)


def verify(sig: bytes, msg: bytes, pk: bytes, ctx: bytes = b"") -> bool:
    if len(sig) != SIG_SIZE or len(pk) != PK_SIZE:
        return False
    try:
        mldsa.MLDSA44PublicKey.from_public_bytes(pk).verify(sig, msg, ctx)
        return True
    except (InvalidSignature, ValueError):
        return False


def prehash_message(msg: bytes, ctx: bytes = b"") -> bytes:
    """M' for HashML-DSA with SHA-256: 0x01 || len(ctx) || ctx || OID || SHA-256(msg)."""
    if len(ctx) > 255:
        raise ValueError("ML-DSA-44: context must be at most 255 bytes")
    return bytes([1, len(ctx)]) + ctx + SHA256_OID + hashlib.sha256(msg).digest()


def mu_of(public_key: bytes, m_prime: bytes) -> bytes:
    """mu = SHAKE256(SHAKE256(pk, 64) || M', 64), the FIPS 204 message representative."""
    tr = hashlib.shake_256(public_key).digest(64)
    return hashlib.shake_256(tr + m_prime).digest(MU_SIZE)


def sign_prehash(msg: bytes, seed: bytes, ctx: bytes = b"") -> bytes:
    """HashML-DSA-44 with SHA-256 (hedged), the same signature as the TypeScript SDK's NQ3 and BQE suite 0x04."""
    k = mldsa.MLDSA44PrivateKey.from_seed_bytes(seed)
    pk = k.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    return k.sign_mu(mu_of(pk, prehash_message(msg, ctx)))


def verify_prehash(sig: bytes, msg: bytes, pk: bytes, ctx: bytes = b"") -> bool:
    """Verifies HashML-DSA-44 with SHA-256. Never falls back to pure ML-DSA-44."""
    if len(sig) != SIG_SIZE or len(pk) != PK_SIZE or len(ctx) > 255:
        return False
    try:
        mldsa.MLDSA44PublicKey.from_public_bytes(pk).verify_mu(sig, mu_of(pk, prehash_message(msg, ctx)))
        return True
    except (InvalidSignature, ValueError):
        return False


def verify_mu(sig: bytes, mu: bytes, pk: bytes) -> bool:
    """Verifies a signature over a precomputed 64-byte mu (blind stamp requests, spec 10.4.1)."""
    if len(sig) != SIG_SIZE or len(pk) != PK_SIZE or len(mu) != MU_SIZE:
        return False
    try:
        mldsa.MLDSA44PublicKey.from_public_bytes(pk).verify_mu(sig, mu)
        return True
    except (InvalidSignature, ValueError):
        return False
