# SPDX-License-Identifier: Apache-2.0
"""Optional ML-DSA-65, ML-DSA-87 and SLH-DSA-SHAKE-128f signing keys (spec 8.8, 8.9). ML-DSA-44 stays the default.

Each level signs its own NQ version (NQ5 = 0x16, NQ6 = 0x17, NQ7 = 0x18) and SJ1. ML-DSA secret keys are 32-byte
seeds; the SLH-DSA secret key is a 48-byte seed.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric import mldsa
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

SEED_SIZE = 32


@dataclass(frozen=True)
class Level:
    alg: str
    priv: Any
    pub: Any
    pk_size: int
    sig_size: int
    version: int
    format: str
    ctx: bytes

    def keygen(self, seed: bytes | None = None) -> tuple[bytes, bytes]:
        s = seed if seed is not None else os.urandom(SEED_SIZE)
        if len(s) != SEED_SIZE:
            raise ValueError(f"{self.alg}: seed must be 32 bytes")
        return self.priv.from_seed_bytes(s).public_key().public_bytes(Encoding.Raw, PublicFormat.Raw), bytes(s)

    def sign(self, msg: bytes, seed: bytes, ctx: bytes = b"") -> bytes:
        return self.priv.from_seed_bytes(seed).sign(msg, ctx)

    def verify(self, sig: bytes, msg: bytes, pk: bytes, ctx: bytes = b"") -> bool:
        if len(sig) != self.sig_size or len(pk) != self.pk_size:
            return False
        try:
            self.pub.from_public_bytes(pk).verify(sig, msg, ctx)
            return True
        except (InvalidSignature, ValueError):
            return False


LEVELS = {
    "ML-DSA-65": Level("ML-DSA-65", mldsa.MLDSA65PrivateKey, mldsa.MLDSA65PublicKey, 1952, 3309, 0x16, "NQ5", b"vernot-nq-v5"),
    "ML-DSA-87": Level("ML-DSA-87", mldsa.MLDSA87PrivateKey, mldsa.MLDSA87PublicKey, 2592, 4627, 0x17, "NQ6", b"vernot-nq-v6"),
}


class SlhDsaUnavailable(RuntimeError):
    """The optional slh-dsa package is not installed. Verifiers turn it into unknown_version."""


class SlhDsaLevel:
    """Optional SLH-DSA-SHAKE-128f key (FIPS 205, NQ version 7, spec 8.9): the hash-based backup if lattice
    signatures were ever broken. Category 1, 17,088-byte signatures. The secret key is a 48-byte seed
    (sk_seed || sk_prf || pk_seed). Needs the optional `slh-dsa` package (pip install "vernot[slh]"); it is
    imported on first use, so a verifier that never sees NQ7 does not need it."""

    alg = "SLH-DSA-SHAKE-128f"
    pk_size = 32
    sig_size = 17088
    version = 0x18
    format = "NQ7"
    ctx = b"vernot-nq-v7"

    @staticmethod
    def _lib():
        try:
            import slhdsa  # noqa: PLC0415
            from slhdsa.lowlevel.addresses import Address  # noqa: PLC0415
            from slhdsa.lowlevel.xmss import XMSS  # noqa: PLC0415
        except ImportError as e:
            raise SlhDsaUnavailable('SLH-DSA needs the optional slh-dsa package: pip install "vernot[slh]"') from e
        return slhdsa, slhdsa.shake_128f, Address, XMSS

    def _root(self, seed: bytes) -> bytes:
        _, par, Address, XMSS = self._lib()
        n = par.n
        return XMSS(par).node(seed[:n], 0, par.h_m, seed[2 * n:3 * n], Address(par.d - 1, 0))

    def keygen(self, seed: bytes | None = None) -> tuple[bytes, bytes]:
        s = seed if seed is not None else os.urandom(48)
        if len(s) != 48:
            raise ValueError(f"{self.alg}: seed must be 48 bytes")
        return bytes(s[32:48]) + self._root(s), bytes(s)

    def sign(self, msg: bytes, seed: bytes, ctx: bytes = b"") -> bytes:
        slhdsa, par, _, _ = self._lib()
        key = slhdsa.SecretKey((seed[:16], seed[16:32], seed[32:48], self._root(seed)), par)
        return key.sign_pure(msg, randomize=True, ctx=ctx)

    def verify(self, sig: bytes, msg: bytes, pk: bytes, ctx: bytes = b"") -> bool:
        if len(sig) != self.sig_size or len(pk) != self.pk_size:
            return False
        slhdsa, par, _, _ = self._lib()
        try:
            return bool(slhdsa.PublicKey.from_digest(pk, par).verify_pure(msg, sig, ctx=ctx))
        except slhdsa.SLHDSAException:
            return False


LEVELS["SLH-DSA-SHAKE-128f"] = SlhDsaLevel()  # type: ignore[assignment]
BY_VERSION = {lv.version: lv for lv in LEVELS.values()}
