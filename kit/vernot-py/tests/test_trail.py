# SPDX-License-Identifier: Apache-2.0
"""The signed, chained agent trail behind the framework drop-ins."""
import copy
import json
import os
import threading
import time

import pytest

from vernot import Stamper, Vernot, create_identity, public_record
from vernot.message import VernotError
from vernot.stamp import StampOutcome
from vernot.trail import Trail, load_trail, verify_trail

from _framework_helpers import assert_ok, by_kind, json_v
from _trail_helpers import FakeStampService

ME = create_identity(seed=bytes(range(32)))
PEERS = [public_record(ME)]


def make_trail(**kw):
    return Trail(Vernot(ME, PEERS), **kw)


def sample(t):
    t.call("k1", "quote", {"lane": "CHI-DAL", "miles": 967.5})
    t.result("k1", "CHI-DAL: $2080.13")
    t.handoff("triage", "pricing")
    t.output({"answer": "Quoted"}, agent="pricing")
    return t.records


def test_a_trail_verifies_and_pairs_calls(tmp_path):
    path = str(tmp_path / "trail.jsonl")
    t = make_trail(path=path)
    sample(t)
    rep = verify_trail(load_trail(path), PEERS)
    assert rep.ok, rep.problems
    assert rep.records == 4 and rep.signer == ME.key_id and rep.unanswered_calls == []
    assert [r["kind"] for r in load_trail(path)] == ["tool_call", "tool_result", "handoff", "agent_output"]


@pytest.mark.parametrize("edit, why", [
    (lambda rs: rs.pop(1), "missing"),
    (lambda rs: rs.__setitem__(slice(1, 3), [rs[2], rs[1]]), "reordered"),
    (lambda rs: rs[0].__setitem__("signed_at", "2020-01-01T00:00:00.000Z"), "time edited"),
    (lambda rs: rs[2].__setitem__("kind", "tool_call"), "kind edited"),
])
def test_edits_are_caught(edit, why):
    rs = copy.deepcopy(sample(make_trail()))
    if why == "reordered":
        rs[1]["seq"], rs[2]["seq"] = 2, 1
    edit(rs)
    assert not verify_trail(rs, PEERS).ok, why


def test_a_changed_wire_is_caught():
    rs = copy.deepcopy(sample(make_trail()))
    w = rs[0]["envelope"]["wire"]
    rs[0]["envelope"]["wire"] = w[:40] + ("A" if w[40] != "A" else "B") + w[41:]
    rep = verify_trail(rs, PEERS)
    assert not rep.ok


def test_a_record_spliced_from_another_trail_is_caught():
    a, b = sample(make_trail()), sample(make_trail())
    rs = copy.deepcopy(a)
    rs[2] = copy.deepcopy(b[2])
    assert not verify_trail(rs, PEERS).ok


def test_another_signer_is_refused():
    other = create_identity()
    rs = sample(Trail(Vernot(other, [])))
    assert verify_trail(rs, PEERS).problems[0].endswith("key_unknown")


def test_an_auditor_recipient():
    auditor = create_identity()
    rs = sample(make_trail(to=auditor.key_id))
    assert verify_trail(rs, PEERS, to=auditor.key_id).ok
    assert not verify_trail(rs, PEERS).ok  # not addressed to the signer


def test_unanswered_calls_are_listed():
    t = make_trail()
    t.call("a", "slow_tool", {})
    rep = verify_trail(t.records, PEERS)
    assert rep.ok and len(rep.unanswered_calls) == 1


def test_parallel_calls_keep_one_chain():
    t = make_trail()

    def run(i):
        t.call(i, "tool", {"i": i})
        t.result(i, i * 2)

    ths = [threading.Thread(target=run, args=(i,)) for i in range(16)]
    for th in ths:
        th.start()
    for th in ths:
        th.join()
    rep = verify_trail(t.records, PEERS)
    assert rep.ok and rep.records == 32 and rep.unanswered_calls == []


def test_large_results_are_signed_as_a_digest():
    t = make_trail()
    t.call("k", "dump", {})
    t.result("k", "x" * 70_000)
    assert verify_trail(t.records, PEERS).ok


def test_best_effort_stamps_in_the_background():
    svc = FakeStampService()
    t = make_trail(stamper=Stamper("https://stamp.test", "test-key", post=svc, blind=False))
    sample(t)
    t.flush()
    assert len(svc.wires) == 4
    assert all(r["stamp"]["status"] == "stamped" for r in t.records)
    assert all(r["stamp"]["receipt"]["message_sha256"] == r["wire_sha256"] for r in t.records)
    assert verify_trail(t.records, PEERS).ok


def test_best_effort_never_raises_on_refusal():
    t = make_trail(stamper=Stamper("https://stamp.test", "test-key", post=FakeStampService(status=403)))
    sample(t)
    t.flush()
    assert {r["stamp"]["status"] for r in t.records} == {"rejected"}


def test_required_raises_when_a_stamp_fails():
    t = make_trail(stamper=Stamper("https://stamp.test", "test-key", post=FakeStampService(status=403)), stamp="required")
    with pytest.raises(VernotError) as e:
        t.call("k", "pay", {"amount": 10})
    assert e.value.code == "stamp_failed"


def test_stamping_needs_binary():
    with pytest.raises(ValueError):
        Trail(Vernot(ME, PEERS, format="json"), stamper=Stamper("https://s", "k"))


def test_json_format_trail_verifies():
    rs = sample(Trail(Vernot(ME, PEERS, format="json")))
    assert verify_trail(rs, PEERS).ok
    assert json.loads(rs[0]["envelope"]["message"]["content"])["name"] == "quote"


def test_a_revoked_key_fails_the_trail():
    import dataclasses
    rs = sample(make_trail())
    revoked = dataclasses.replace(PEERS[0], revoked_at="2026-01-01T00:00:00.000Z")
    assert verify_trail(rs, [revoked]).problems[0].endswith("key_revoked")


def test_an_old_trail_still_verifies():
    t = Trail(Vernot(ME, PEERS, now=lambda: 1_700_000_000_000))
    sample(t)
    assert verify_trail(t.records, PEERS).ok


@pytest.mark.parametrize("bad", [[None], [[1]], ["x"], [{"seq": "0"}], [{"seq": {"toString": []}}], [{"seq": True}], [{}],
                                 [{"seq": 0}, None]])
def test_a_trail_file_with_a_line_that_is_not_a_record_is_reported_not_raised(bad):
    rep = verify_trail(bad, PEERS, require_sealed=True)
    assert not rep.ok and "not a trail record" in rep.problems[0]


def test_an_output_with_no_json_form_is_signed_as_its_text():
    loop = []
    loop.append(loop)
    odd = [2**60, {"id": 2**60}, float("nan"), {(1, 2): 3}, "\ud800", loop]
    trail = Trail(json_v())
    for i, x in enumerate(odd):
        trail.call(i, "t", {})
        trail.result(i, x)
    trail.output({"id": 2**60})
    assert_ok(trail.records)
    assert [r["output"] for r in by_kind(trail.records)["tool_result"]] == [repr(x) for x in odd]


def test_a_failed_write_is_written_later_and_leaves_no_torn_line(tmp_path, monkeypatch):
    path = tmp_path / "t.jsonl"
    trail = Trail(json_v(), path=str(path))
    trail.call("a", "t", {})
    real = os.fsync

    def full(fd):
        raise OSError(28, "disk full")
    monkeypatch.setattr(os, "fsync", full)
    with pytest.raises(OSError):
        trail.result("a", "x")
    assert len(load_trail(str(path))) == 1  # nothing half written
    with pytest.raises(OSError):
        trail.save()
    monkeypatch.setattr(os, "fsync", real)
    trail.save()
    trail.seal()
    assert [r["kind"] for r in load_trail(str(path))] == ["tool_call", "tool_result", "task_result"]
    assert_ok(load_trail(str(path)))


def test_a_stamp_attempt_that_raises_leaves_a_trail_that_still_verifies():
    class Cut:
        left = [KeyboardInterrupt(), RuntimeError("response cut off")]

        def stamp(self, *a, **kw):
            if self.left:
                raise self.left.pop()
            return StampOutcome("stamped", receipt={"id": "r"})
    trail = Trail(Vernot(ME, PEERS), stamper=Cut(), stamp="required")
    with pytest.raises(VernotError, match="response cut off"):
        trail.call("a", "t", {})
    with pytest.raises(KeyboardInterrupt):
        trail.call("b", "t", {})
    trail.call("c", "t", {})
    rep = verify_trail(trail.records, PEERS)
    assert rep.ok, rep.problems
    assert [r["stamp"]["status"] for r in trail.records] == ["error", "error", "stamped"]


def test_a_call_is_refused_while_a_background_trail_cannot_be_saved(tmp_path):
    trail = Trail(Vernot(ME, PEERS), path=str(tmp_path / "gone" / "t.jsonl"), stamper=Stamper("https://stamp.test", "k", post=FakeStampService()))
    with pytest.raises(OSError):
        trail.call("a", "t", {})
    assert trail.records == []


@pytest.mark.parametrize("background", [False, True])
def test_close_writes_what_an_earlier_failure_left_behind(tmp_path, monkeypatch, background):
    path = str(tmp_path / "t.jsonl")
    kw = {"stamper": Stamper("https://stamp.test", "k", post=FakeStampService())} if background else {}
    trail = Trail(Vernot(ME, PEERS), path=path, **kw)
    trail.call("a", "t", {})
    trail.flush()
    real = os.fsync

    def full(fd):
        raise OSError(28, "disk full")
    monkeypatch.setattr(os, "fsync", full)
    if background:
        trail.result("a", "x")
        trail._futures[-1].exception()
    else:
        with pytest.raises(OSError):
            trail.result("a", "x")
    monkeypatch.setattr(os, "fsync", real)
    trail.close()
    assert len(load_trail(path)) == 2


def test_an_output_with_no_text_form_is_still_signed():
    class Bad:
        def __str__(self):
            raise ValueError("no")
        __repr__ = __str__
    deep = []
    for _ in range(200_000):
        deep = [deep]
    trail = Trail(json_v())
    for x in (Bad(), deep):
        trail.call(1, "t", {})
        trail.result(1, x)
    assert_ok(trail.records)
    while deep:  # freed one level at a time
        deep = deep[0]


class SlowStamp:
    def stamp(self, *a, **kw):
        time.sleep(0.1)
        return StampOutcome("stamped", receipt={"id": "r"})


def test_flush_waits_only_for_what_was_recorded_before_it():
    trail, stop = Trail(Vernot(ME, PEERS), stamper=SlowStamp()), threading.Event()

    def work():
        while not stop.is_set():
            trail.call("k", "t", {})
            time.sleep(0.05)
    t = threading.Thread(target=work)
    t.start()
    time.sleep(0.2)
    began = time.monotonic()
    done = threading.Event()
    threading.Thread(target=lambda: (trail.flush(), done.set()), daemon=True).start()
    ok = done.wait(4)
    stop.set()
    t.join()
    assert ok and time.monotonic() - began < 4
    trail.close()
    assert verify_trail(trail.records, PEERS).ok


def test_a_flush_timeout_covers_the_whole_wait():
    trail = Trail(Vernot(ME, PEERS), stamper=SlowStamp(), stop_check=False)
    for i in range(10):
        trail.call(i, "t", {})
    with pytest.raises(TimeoutError):
        trail.flush(timeout=0.25)
    trail.close()
    assert len(trail.records) == 10


def test_a_result_after_close_is_still_recorded():
    trail = Trail(Vernot(ME, PEERS), stamper=SlowStamp())
    trail.call("a", "t", {})
    trail.close()
    trail.result("a", "late")
    rep = verify_trail(trail.records, PEERS)
    assert rep.ok and rep.unanswered_calls == [], rep.problems
    assert trail.records[1]["stamp"]["status"] == "error"
