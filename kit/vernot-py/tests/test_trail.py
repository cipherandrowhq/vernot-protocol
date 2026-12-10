# SPDX-License-Identifier: Apache-2.0
"""The signed, chained agent trail behind the framework drop-ins."""
import copy
import json
import threading

import pytest

from vernot import Stamper, Vernot, create_identity, public_record
from vernot.message import VernotError
from vernot.trail import Trail, load_trail, verify_trail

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
