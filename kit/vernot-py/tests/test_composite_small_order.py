# SPDX-License-Identifier: Apache-2.0
"""Hybrid signatures under a small-order Ed25519 key are refused, as in TypeScript."""
import json
import os
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric import ed25519

from vernot import composite, ed25519_strict

VEC = Path(__file__).resolve().parents[3] / "test-vectors" / "composite-small-order.json"


@pytest.mark.skipif(not VEC.exists(), reason="needs the repo's test-vectors/")
def test_small_order_vectors_refused():
    d = json.loads(VEC.read_text())
    for v in d["vectors"]:
        assert composite.verify(bytes.fromhex(v["signature_hex"]), d["message"].encode(), bytes.fromhex(v["public_key_hex"])) is v["expect"], v["name"]


def test_identity_key_refused():
    ident = bytes([1]) + bytes(31)
    assert not ed25519_strict.verify(ident + bytes(32), b"any message", ident)


def test_strict_matches_openssl_on_honest_signatures():
    for _ in range(20):
        sk = ed25519.Ed25519PrivateKey.generate()
        pk, m = sk.public_key().public_bytes_raw(), os.urandom(40)
        s = sk.sign(m)
        assert ed25519_strict.verify(s, m, pk)
        assert not ed25519_strict.verify(s, m + b"x", pk)


def test_hybrid_round_trip_still_verifies():
    pk, sk = composite.keygen()
    assert composite.verify(composite.sign(b"hello", sk), b"hello", pk)
