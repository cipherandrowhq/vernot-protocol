# SPDX-License-Identifier: Apache-2.0
"""Shared checks for the framework drop-in tests: decode a trail's records by kind."""
import json

from vernot import Stamper, Vernot, create_identity, public_record
from vernot.trail import verify_trail

from _trail_helpers import FakeStampService

ME = create_identity()
PEERS = [public_record(ME)]


def json_v():
    """JSON envelopes so tests can read the signed content."""
    return Vernot(ME, PEERS, format="json")


def failing_stamper():
    return Stamper("https://stamp.test", "test-key", post=FakeStampService(status=403))


def by_kind(records):
    out: dict[str, list] = {}
    for r in records:
        out.setdefault(r["kind"], []).append(json.loads(r["envelope"]["message"]["content"]))
    return out


def assert_ok(records):
    rep = verify_trail(records, PEERS)
    assert rep.ok, rep.problems
    assert rep.unanswered_calls == []
    return rep
