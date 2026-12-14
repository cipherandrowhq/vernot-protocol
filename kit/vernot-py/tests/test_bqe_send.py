# SPDX-License-Identifier: Apache-2.0
"""Python sends BQE suites 0x03 and 0x05 (spec 9.5, 9.8) and opens what it sent."""
import pytest

from vernot import Vernot, create_identity, public_record
from vernot import bqe
from vernot.message import VernotError

NOW = lambda: 1796385601000  # noqa: E731


def msg():
    return {"id": "msg_bqe_send_1", "type": "deal_proposal", "content": "Rate CHI→DAL: $2.15/mi", "confidence": 0.875,
            "metadata": {"rate_per_mile": "2.15", "lane": "CHI-DAL"}, "timestamp": "2026-12-04T12:00:00.000Z", "signature": ""}


@pytest.mark.parametrize("hybrid,suite", [(False, 3), (True, 5)])
def test_round_trip(hybrid, suite):
    a, b = create_identity(hybrid), create_identity()
    seed = bytes(range(32))
    xw = bqe.XWingKey(seed)
    env = Vernot(a, [], now=NOW).encrypt(msg(), xw.public_key)
    assert env["format"] == "BQE"
    rx = Vernot(b, [public_record(a)], now=NOW, xwing_seeds=[seed])
    r = rx.verify(env, any_sender=True)
    assert r.verified, r.reject_reason
    assert {**r.msg, "signature": ""} == msg()
    assert rx.verify(env, any_sender=True).reject_reason == "replay"
    # Another recipient cannot open it.
    other = Vernot(b, [public_record(a)], now=NOW, xwing_seeds=[bytes(32)])
    assert other.verify(env, any_sender=True).reject_reason == "recipient_mismatch"


def test_suite_must_match_the_key():
    a = create_identity()
    xw = bqe.XWingKey(bytes(32))
    with pytest.raises(ValueError):
        Vernot(a, [], now=NOW).encrypt(msg(), xw.public_key, suite=5)
    with pytest.raises(ValueError):
        Vernot(create_identity(True), [], now=NOW).encrypt(msg(), xw.public_key, suite=3)


def test_refuses_an_unsignable_message():
    a = create_identity()
    with pytest.raises(VernotError):
        Vernot(a, [], now=NOW).encrypt({**msg(), "content": " "}, bqe.XWingKey(bytes(32)).public_key)
