# SPDX-License-Identifier: Apache-2.0
"""Shared checks for the framework drop-in tests: decode a trail's records by kind."""
import json

from vernot import Stamper, Vernot, create_identity, public_record
from vernot.stamp import StampOutcome
from vernot.trail import Trail, verify_trail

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


class StampsOnce:
    """Stamps the first record (the call) and refuses every later one (its result)."""

    def __init__(self):
        self.left = 1

    def stamp(self, *a, **kw):
        self.left -= 1
        return StampOutcome("stamped", receipt={"id": "r"}) if self.left >= 0 else StampOutcome("rejected", reason="no")


def required_once():
    return Trail(Vernot(ME, PEERS), stamper=StampsOnce(), stamp="required")
