# SPDX-License-Identifier: Apache-2.0
"""SLH-DSA-SHAKE-128f (spec 8.9, NQ7): sizes, determinism, tamper, and the optional-dependency message."""
import builtins

import pytest

from vernot import create_identity
from vernot.mldsa_levels import LEVELS

ALG = "SLH-DSA-SHAKE-128f"


def test_sizes_and_determinism():
    seed = bytes(range(48))
    a, b = create_identity(alg=ALG, seed=seed), create_identity(alg=ALG, seed=seed)
    assert (a.key_id, a.public_key, a.secret_key) == (b.key_id, b.public_key, b.secret_key)
    assert len(a.public_key) == 32 and len(a.secret_key) == 48
    lv = LEVELS[ALG]
    sig = lv.sign(b"m", a.secret_key, b"vernot-nq-v7")
    assert len(sig) == lv.sig_size == 17088
    assert lv.verify(sig, b"m", a.public_key, b"vernot-nq-v7")


def test_wrong_message_context_or_key_fails():
    a, b = create_identity(alg=ALG), create_identity(alg=ALG)
    lv = LEVELS[ALG]
    sig = lv.sign(b"m", a.secret_key, b"c1")
    assert not lv.verify(sig, b"n", a.public_key, b"c1")
    assert not lv.verify(sig, b"m", a.public_key, b"c2")
    assert not lv.verify(sig, b"m", b.public_key, b"c1")
    assert not lv.verify(sig[:-1], b"m", a.public_key, b"c1")


def test_seed_must_be_48_bytes():
    with pytest.raises(ValueError, match="48 bytes"):
        create_identity(alg=ALG, seed=b"\x00" * 32)


def test_missing_package_says_how_to_install(monkeypatch):
    real = builtins.__import__

    def deny(name, *a, **k):
        if name.startswith("slhdsa"):
            raise ImportError(name)
        return real(name, *a, **k)

    monkeypatch.setattr(builtins, "__import__", deny)
    with pytest.raises(RuntimeError, match=r"vernot\[slh\]"):
        LEVELS[ALG].keygen(b"\x00" * 48)


def test_verify_without_the_package_refuses_instead_of_raising(monkeypatch):
    from vernot import Vernot, new_message, public_record
    me, them = create_identity(alg=ALG), create_identity()
    peers = [public_record(me), public_record(them)]
    nq7 = Vernot(me, peers).sign(new_message("tool_call", "x"), them.key_id)
    sj = Vernot(me, peers, format="json").sign(new_message("tool_call", "y"), them.key_id)
    real = builtins.__import__

    def deny(name, *a, **k):
        if name.startswith("slhdsa"):
            raise ImportError(name)
        return real(name, *a, **k)

    monkeypatch.setattr(builtins, "__import__", deny)
    for env in (nq7, sj):
        with pytest.warns(RuntimeWarning, match=r"vernot\[slh\]"):
            r = Vernot(them, peers).verify(env, me.key_id)
        assert not r.verified and r.reject_reason == "unknown_version"
    with pytest.raises(RuntimeError, match=r"vernot\[slh\]"):
        Vernot(me, peers).sign(new_message("tool_call", "z"), them.key_id)
