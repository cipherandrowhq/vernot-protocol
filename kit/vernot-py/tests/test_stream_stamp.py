# SPDX-License-Identifier: Apache-2.0
"""Stream stamp wires (spec 10.4.4) against test-vectors/vernot-stream-stamp.json, and Stamper.stamp_many."""
import json
from pathlib import Path

import pytest

from vernot import STAMP_MANY_MAX, Stamper, stream_stamp_wires

DOC = json.loads((Path(__file__).resolve().parents[3] / "test-vectors" / "vernot-stream-stamp.json").read_text())


@pytest.mark.parametrize("v", DOC["vectors"], ids=lambda v: v["description"])
def test_stamp_wires_match_the_reference(v):
    records = [bytes.fromhex(r) for r in v["records"]]
    if "error" in v:
        with pytest.raises(ValueError, match=v["error"]):
            stream_stamp_wires(records)
    else:
        assert [w.hex() for w in stream_stamp_wires(records)] == v["wires"]


def fake(status, body, calls=None):
    def post(url, headers, data, timeout):
        if calls is not None:
            calls.append((url, json.loads(data)))
        if isinstance(body, Exception):
            raise body
        return status, json.dumps(body).encode()
    return post


def test_stamp_many_stamped_and_counts_every_message():
    calls = []
    s = Stamper("https://api.test", "k", post=fake(200, {"stamped": True, "receipts": [{"receipt": 1}, {"receipt": 2}], "stamps_this_month": 9}, calls))
    r = s.stamp_many([b"a", b"b"])
    assert (r.status, r.stamps_this_month, len(r.receipts)) == ("stamped", 9, 2)
    assert calls[0][0].endswith("/api/vernot/stamp-many") and len(calls[0][1]["wires"]) == 2


def test_stamp_many_rejected_and_cap_are_whole_request_answers():
    r = Stamper("https://x", "k", post=fake(422, {"stamped": False, "reject_reason": "batch_rejected", "failures": [{"index": 1, "code": "bad_signature"}]})).stamp_many([b"a", b"b"])
    assert (r.status, r.failures) == ("rejected", [{"index": 1, "code": "bad_signature"}])
    assert Stamper("https://x", "k", post=fake(402, {"message": "cap"})).stamp_many([b"a"]).status == "cap_reached"


def test_stamp_many_outage_reports_what_was_logged():
    r = Stamper("https://x", "k", post=fake(503, {"stamped_items": [{"index": 0, "receipt": "r0"}]})).stamp_many([b"a", b"b"])
    assert (r.status, r.stamped) == ("unavailable", [{"index": 0, "receipt": "r0"}])
    assert Stamper("https://x", "k", post=fake(0, OSError("down"))).stamp_many([b"a"]).status == "unavailable"


def test_stamp_many_splits_over_100_and_stops_at_the_first_failure():
    calls = []
    s = Stamper("https://x", "k", post=fake(200, {"stamped": True, "receipts": [{"receipt": 0}] * STAMP_MANY_MAX, "stamps_this_month": 1}, calls))
    assert s.stamp_many([b"w"] * 250).status == "stamped"
    assert [len(c[1]["wires"]) for c in calls] == [100, 100, 50]
    stopped = Stamper("https://x", "k", post=fake(402, {})).stamp_many([b"w"] * 250)
    assert stopped.status == "cap_reached"
    with pytest.raises(ValueError):
        s.stamp_many([])
