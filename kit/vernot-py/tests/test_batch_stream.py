# SPDX-License-Identifier: Apache-2.0
"""Batch (spec 8.6) and stream (spec 8.7) signing against test-vectors/vernot-batch-stream.json."""
import hashlib
import json
from datetime import datetime
from pathlib import Path

import pytest

from vernot import create_identity, public_record
from vernot.batch_stream import (Signer, StreamReceiver, StreamSigner, proof_length, sign_batch,
                                 verify_batch_message)
from vernot.composite import keygen as composite_keygen
from vernot.message import VernotError, iso_ms
from vernot.mldsa44 import keygen as mldsa_keygen
from vernot.sdk import Vernot
from vernot.verify import KeyRecord, ReplayGuard, StaticKeyResolver

DOC = json.loads((Path(__file__).resolve().parents[3] / "test-vectors" / "vernot-batch-stream.json").read_text())
NOW = int(datetime.fromisoformat("2026-12-03T12:00:01.000+00:00").timestamp() * 1000)


def now():
    return NOW


def rec(key_id, pk, alg="ML-DSA-44", formats=("NQ", "NB", "NS")):
    return KeyRecord(key_id, pk, alg, registered_at="2026-01-01T00:00:00Z", formats=list(formats))


def vec_resolver(**kw):
    return StaticKeyResolver([rec(DOC["signer_key_id"], bytes.fromhex(DOC["signer_public_key_hex"]), **kw)])


@pytest.mark.parametrize("v", DOC["batch"]["vectors"], ids=lambda v: v["description"])
def test_batch_vectors(v):
    r = verify_batch_message(bytes.fromhex(v["wire"]), vec_resolver(), [DOC["to"]], ReplayGuard(now=now), True, now=now)
    assert ("verified" if r.verified else r.reject_reason) == v["expect"]


def test_batch_policy_and_key_formats():
    w = bytes.fromhex(DOC["batch"]["vectors"][0]["wire"])
    assert verify_batch_message(w, vec_resolver(), [DOC["to"]], ReplayGuard(now=now), now=now).reject_reason == "format_not_allowed"
    r = verify_batch_message(w, vec_resolver(formats=["NQ"]), [DOC["to"]], ReplayGuard(now=now), True, now=now)
    assert r.reject_reason == "format_not_allowed"


def test_proof_lengths():
    assert [proof_length(0, 1), proof_length(2, 5), proof_length(4, 5), proof_length(6, 7), proof_length(0, 8)] == [0, 3, 1, 2, 3]


@pytest.mark.parametrize("v", DOC["stream"]["vectors"], ids=lambda v: v["description"])
def test_stream_vectors(v):
    rx = StreamReceiver(vec_resolver(), [DOC["to"]], ReplayGuard(now=now), allow_stream=True, now=now)
    got, err, ended = [], None, False
    for r in v["records"]:
        s = rx.push(bytes.fromhex(r))
        got += [m["id"] for m in s.delivered]
        ended = ended or s.ended
        if s.error:
            err = s.error
            break
    if err is None:
        s = rx.close()
        err = s.error
    assert got == [f"tel-000{j}" for j in v["delivered"]]
    assert (err or "ok") == v["result"]
    if v["result"] == "ok":
        assert ended


def msg(i, typ="agent_output", ts=NOW - 500):
    return {"id": i, "type": typ, "content": i, "confidence": None, "metadata": {}, "timestamp": iso_ms(ts), "signature": ""}


def signers():
    pk, sk = mldsa_keygen(bytes([7]) * 32)
    cpk, csk = composite_keygen(bytes([9]) * 64)
    return [("ML-DSA-44", Signer("ML-DSA-44", sk, pk)), ("composite", Signer("MLDSA44-Ed25519", csk, cpk))]


@pytest.mark.parametrize("name,signer", signers())
def test_batch_roundtrip(name, signer):
    kid = hashlib.sha256(signer.public_key).hexdigest()
    res = StaticKeyResolver([rec(kid, signer.public_key, signer.alg)])
    wires = sign_batch([(msg(f"l{i}"), kid) for i in range(37)], signer, signed_at=NOW - 500)
    cache, guard = set(), ReplayGuard(now=now)
    for i, w in enumerate(wires):
        r = verify_batch_message(w, res, [kid], guard, True, now=now, cache=cache)
        assert r.verified, r.reject_reason
        assert r.msg["id"] == f"l{i}"
    assert len(cache) == 1
    assert verify_batch_message(wires[3], res, [kid], guard, True, now=now, cache=cache).reject_reason == "replay"


@pytest.mark.parametrize("name,signer", signers())
def test_stream_roundtrip(name, signer):
    kid = hashlib.sha256(signer.public_key).hexdigest()
    res = StaticKeyResolver([rec(kid, signer.public_key, signer.alg)])
    tx = StreamSigner(signer, kid, started_at=NOW - 900, now=now)
    rx = StreamReceiver(res, [kid], ReplayGuard(now=now), allow_stream=True, now=now)
    got = []
    recs = [tx.open()]
    for j in range(1, 601):
        recs += tx.frame(msg(f"f{j}", "task_update", NOW))
    recs.append(tx.end())
    for r in recs:
        s = rx.push(r)
        assert s.error is None
        got += [m["id"] for m in s.delivered]
    assert len(got) == 600 and got[-1] == "f600"
    assert rx.close().error is None


def test_never_batches_an_action():
    _, s = signers()[0]
    with pytest.raises(VernotError, match="format_not_allowed"):
        sign_batch([(msg("c", "tool_call"), "00" * 32)], s)


def test_sdk_facade_opt_in():
    a, b = create_identity(), create_identity(hybrid=True)
    ra = public_record(a)
    ra.formats = ["NQ", "NQ2", "NB", "NS"]
    tx = Vernot(a, [])
    rx = Vernot(b, [ra], allow_batch=True, allow_stream=True)
    off = Vernot(b, [ra])
    t = tx.now_ms()
    wires = tx.sign_batch([(msg(i, ts=t), b.key_id) for i in ("a", "b", "c")])
    assert off.verify_batch(wires[0]).reject_reason == "format_not_allowed"
    assert all(rx.verify_batch(w).verified for w in wires)
    s, r = tx.open_stream(b.key_id), rx.receive_stream()
    got = []
    for x in [s.open(), *s.frame(msg("t1", "task_update", t)), *s.frame(msg("t2", "task_update", t)), s.end()]:
        got += [m["id"] for m in r.push(x).delivered]
    assert got == ["t1", "t2"]


def test_vector_signer_key_from_seed():
    """The vectors' signer key rebuilds from its published seed."""
    pk, sk = mldsa_keygen(bytes.fromhex(DOC["signer_seed_hex"]))
    assert pk.hex() == DOC["signer_public_key_hex"]


class _Live:
    """A resolver whose record can change while a stream is open."""

    def __init__(self, record):
        self.record = record

    def resolve(self, key_id):
        return self.record if key_id == self.record.key_id else None


@pytest.mark.parametrize("change,reason", [
    (lambda r, c: (setattr(r, "revoked_at", "2026-12-03T12:00:01.500Z"), c.__setitem__(0, c[0] + 2_000)), "key_revoked"),
    (lambda r, c: (setattr(r, "expires_at", "2026-12-03T12:00:02.000Z"), c.__setitem__(0, c[0] + 10_000)), "key_expired"),
    (lambda r, c: c.__setitem__(0, c[0] + 24 * 3_600_000 + 1), "stale"),
])
def test_open_stream_rechecks_its_key(change, reason):
    signer = signers()[0][1]
    kid = hashlib.sha256(signer.public_key).hexdigest()
    record = rec(kid, signer.public_key)
    clock = [NOW]
    tick = lambda: clock[0]  # noqa: E731
    tx = StreamSigner(signer, kid, now=tick)
    rx = StreamReceiver(_Live(record), [kid], ReplayGuard(now=tick), allow_stream=True, now=tick)
    assert rx.push(tx.open()).error is None
    for r in tx.frame(msg("a", "task_update", clock[0])):
        assert rx.push(r).error is None
    assert [m["id"] for m in rx.push(tx.flush()).delivered] == ["a"]
    change(record, clock)
    for r in tx.frame(msg("b", "task_update", clock[0])):
        assert rx.push(r).error is None
    step = rx.push(tx.flush())
    assert step.error == reason and step.delivered == []
