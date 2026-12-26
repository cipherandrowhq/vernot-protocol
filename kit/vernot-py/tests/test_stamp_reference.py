"""An order number sent with a stamp: checked before anything is sent, kept through a retry."""
import json

import pytest

from vernot import JsonFileStampStore, Stamper, Vernot, create_identity, public_record
from vernot.trail import Trail

WIRE = bytes([0x11, 1, 2, 3])


def make(answers, seen, **kw):
    def post(url, headers, body, timeout):
        if url.endswith("/agent/stopped"):  # no stamp
            return 404, b"{}"
        seen.append((headers, body))
        status = answers.pop(0) if answers else 200
        return status, b'{"stamped": true, "receipt": {}, "receipts": []}' if status == 200 else b"{}"
    return Stamper("https://api.test", "k", post=post, blind=False, base_delay_s=0.001, **kw)


def test_sent_and_kept_through_a_retry(tmp_path):
    seen = []
    s = make([503, 200], seen, store=JsonFileStampStore(str(tmp_path / "q.json")))
    assert s.stamp(WIRE, reference=" ORD-1 ").status == "pending"
    assert s.close(5) == 0
    assert [h.get("Vernot-Reference") for h, _ in seen] == ["ORD-1", "ORD-1"]


def test_background_submit_sends_it():
    seen = []
    s = make([], seen, mode="background")
    assert s.submit(WIRE, reference="ORD-2").result(5).status == "stamped"
    s.close(1)
    assert seen[0][0]["Vernot-Reference"] == "ORD-2"


def test_no_header_without_one():
    seen = []
    make([], seen).stamp(WIRE)
    assert "Vernot-Reference" not in seen[0][0]


@pytest.mark.parametrize("bad", ["jo@example.com", "x" * 65, "a\nb", 12, "ORD-1\n\n!"])
def test_bad_one_raises_before_sending(bad):
    seen = []
    with pytest.raises(ValueError):
        make([], seen).stamp(WIRE, reference=bad)
    assert seen == []


def test_stamp_many():
    seen = []
    s = make([], seen)
    s.stamp_many([WIRE, WIRE], references=["ORD-1", None])
    assert json.loads(seen[0][1])["references"] == ["ORD-1", None]
    with pytest.raises(ValueError):
        s.stamp_many([WIRE], references=["a", "b"])


def test_queue_file_stays_readable_by_older_versions(tmp_path):
    path, seen = tmp_path / "q.json", []
    s = make([503, 503, 200], seen, store=JsonFileStampStore(str(path)))
    s.max_delay_s = s.base_delay_s = 60
    s.stamp(WIRE)
    row = json.loads(path.read_text())[0]
    assert "reference" not in row
    path.write_text(json.dumps([{**row, "from_a_later_version": 1}]))
    assert len(s.pending()) == 1
    # The same message again, now with its order number: the waiting stamp takes it.
    s.stamp(WIRE, reference="ORD-1")
    assert [x.reference for x in s.pending()] == ["ORD-1"]
    s.close(2)


def test_one_added_while_the_same_message_is_on_its_way_is_not_lost():
    """The first send has no reference yet: the message goes again with it (the service answers a repeat for free)."""
    seen, landed = [], []

    def post(url, headers, body, timeout):
        seen.append(headers.get("Vernot-Reference"))
        if len(seen) == 1:
            s._enqueue(wid, WIRE, "queued", 0.0, 0, reference="ORD-3")
        return 200, b'{"stamped": true, "receipt": {}}'
    s = Stamper("https://api.test", "k", post=post, blind=False, on_receipt=lambda i, r: landed.append(i))
    import hashlib
    wid = hashlib.sha256(WIRE).hexdigest()
    s._enqueue(wid, WIRE, "queued", 0.0, 0)
    assert s.flush() == 1
    assert s.flush() == 0
    assert seen == [None, "ORD-3"]
    assert s.stats()["stamped"] == 1 and landed == [wid]  # one receipt, told once


def test_one_added_during_a_send_that_fails_is_kept():
    seen = []

    def post(url, headers, body, timeout):
        seen.append(headers.get("Vernot-Reference"))
        if len(seen) == 1:
            s._enqueue("w", WIRE, "queued", 0.0, 0, reference="ORD-4")
            return 503, b"{}"
        return 200, b'{"stamped": true, "receipt": {}}'
    s = Stamper("https://api.test", "k", post=post, blind=False, base_delay_s=0.001)
    s._enqueue("w", WIRE, "queued", 0.0, 0)
    s.flush()
    assert s.flush(force=True) == 0 and seen == [None, "ORD-4"]


def agent():
    me = create_identity()
    return Vernot(me, [public_record(me)])


@pytest.mark.parametrize("mode", ["best_effort", "required", "ends"])
def test_a_trail_sends_its_reference_with_every_receipt(mode):
    seen = []
    s = Stamper("https://api.test", "k", post=lambda u, h, b, t: (404, b"{}") if u.endswith("/agent/stopped") else (seen.append(h.get("Vernot-Reference")), (200, b'{"stamped": true, "receipt": {}}'))[1])
    a, b = Trail(agent(), stamper=s, stamp=mode, reference=" INV-1042 "), Trail(agent(), stamper=s, stamp=mode)
    b.reference = "INV-1043"  # set later, as the ready code does so it runs on older versions too
    for t in (a, b):
        t.call("1", "pay", {})
        t.result("1", "ok")
        t.seal()
        t.close()
    each = 2 if mode == "ends" else 3
    assert sorted(seen) == ["INV-1042"] * each + ["INV-1043"] * each


def test_a_trail_refuses_a_bad_reference_at_once():
    with pytest.raises(ValueError):
        Trail(agent(), reference="jo@example.com")
    t = Trail(agent())
    with pytest.raises(ValueError):
        t.reference = "jo@example.com"
    t.reference = None
    assert t.reference is None
