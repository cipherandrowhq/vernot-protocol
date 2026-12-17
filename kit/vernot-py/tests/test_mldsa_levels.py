# SPDX-License-Identifier: Apache-2.0
"""Optional ML-DSA-65, ML-DSA-87 and SLH-DSA-SHAKE-128f keys (spec 8.8, 8.9): own NQ version and SJ1 only."""
import base64

import pytest

from vernot import Vernot, create_identity, public_record
from vernot.verify import key_allows_format

LEVELS = [("ML-DSA-65", "NQ5", 0x16), ("ML-DSA-87", "NQ6", 0x17), ("SLH-DSA-SHAKE-128f", "NQ7", 0x18)]


def msg(i="req_0123456789ab"):
    from datetime import datetime, timezone
    ts = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    return {"id": i, "type": "agent_message", "content": "hi", "confidence": None, "metadata": {}, "timestamp": ts, "signature": ""}


def b64(w):
    return base64.urlsafe_b64encode(w).rstrip(b"=").decode()


def unb64(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


@pytest.mark.parametrize("alg,fmt,version", LEVELS)
def test_level_signs_own_format_and_sj1(alg, fmt, version):
    a, b = create_identity(alg=alg), create_identity()
    peers = [public_record(a), public_record(b)]
    for f, want in (("binary", fmt), ("json", "SJ1")):
        env = Vernot(a, peers, format=f).sign(msg(f"req_{f[:4]}56789abc"), b.key_id)
        r = Vernot(b, peers).verify(env, any_sender=True)
        assert r.verified, r.reject_reason
        if f == "binary":
            assert unb64(env["wire"])[0] == version


@pytest.mark.parametrize("alg,fmt,version", LEVELS)
def test_level_refuses_tamper_relabel_and_other_formats(alg, fmt, version):
    a, b = create_identity(alg=alg), create_identity()
    peers = [public_record(a), public_record(b)]
    env = Vernot(a, peers).sign(msg(), b.key_id)
    w = bytearray(unb64(env["wire"]))
    w[-1] ^= 1
    assert not Vernot(b, peers).verify({**env, "wire": b64(bytes(w))}, any_sender=True).verified
    # An ML-DSA-44 NQ2 relabelled as this level is refused.
    e44 = Vernot(b, peers).sign(msg("req_0123456789ac"), a.key_id)
    w44 = bytearray(unb64(e44["wire"]))
    w44[0] = version
    assert not Vernot(a, peers).verify({**e44, "format": fmt, "wire": b64(bytes(w44))}, any_sender=True).verified
    rec = public_record(a)
    assert key_allows_format(rec, fmt) and key_allows_format(rec, "SJ1")
    for f in ("NQ2", "NQ3", "NQ4", "BQE", *[x for x in ("NQ5", "NQ6", "NQ7") if x != fmt]):
        assert not key_allows_format(rec, f)
    assert not key_allows_format(public_record(b), fmt)


@pytest.mark.parametrize("alg", ["ML-DSA-65", "ML-DSA-87", "SLH-DSA-SHAKE-128f"])
def test_level_refuses_bqe_batch_stream(alg):
    a, b = create_identity(alg=alg), create_identity()
    v = Vernot(a, [public_record(b)])
    with pytest.raises(ValueError, match="not supported"):
        v.encrypt(msg(), b"\x00" * 1216)
    with pytest.raises(ValueError, match="not supported"):
        v.sign_batch([(msg(), b.key_id)])


def test_default_is_ml_dsa_44():
    assert create_identity().alg == "ML-DSA-44"
