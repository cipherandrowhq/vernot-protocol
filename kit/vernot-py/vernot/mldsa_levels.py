# SPDX-License-Identifier: Apache-2.0
"""Optional ML-DSA-65 and ML-DSA-87 signing keys (spec 8.8). ML-DSA-44 stays the default.

Each level signs its own NQ version (NQ5 = 0x16, NQ6 = 0x17) and SJ1. Secret keys are 32-byte seeds.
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
BY_VERSION = {lv.version: lv for lv in LEVELS.values()}
