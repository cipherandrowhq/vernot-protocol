# SPDX-License-Identifier: Apache-2.0
"""Trail.resume: a trail continues across processes with one unbroken chain."""
import json

import pytest

from vernot import Vernot, create_identity, public_record
from vernot.message import VernotError
from vernot.trail import Trail, load_trail, verify_trail

ME = create_identity(seed=bytes([9]) * 32)
PEERS = [public_record(ME)]


@pytest.mark.parametrize("fmt", ["binary", "json"])
def test_resume_from_file_keeps_one_chain_and_closes_open_calls(tmp_path, fmt):
    path = str(tmp_path / "t.jsonl")
    t1 = Trail(Vernot(ME, PEERS, format=fmt), path=path)
    t1.call("a", "Bash", {"command": "ls"})
    t1.result("a", "ok")
    t1.call("b", "Read", {"file_path": "/x"})  # still open when the process ends
    tid = t1.trail_id
    t1.close()

    t2 = Trail.resume(Vernot(ME, PEERS, format=fmt), path)  # a new process
    assert t2.trail_id == tid and len(t2.open_calls) == 1
    t2.result(t2.open_calls[0], "contents")
    t2.call("c", "Write", {"file_path": "/y"})
    t2.result("c", "done")
    t2.output("finished")
    t2.seal()
    t2.close()

    recs = load_trail(path)
    assert [r["seq"] for r in recs] == list(range(len(recs))) and len(recs) == 8
    rep = verify_trail(recs, PEERS, require_sealed=True)
    assert rep.ok, rep.problems
    assert rep.unanswered_calls == []


def test_resume_from_records_and_a_third_hop(tmp_path):
    v = Vernot(ME, PEERS, format="json")
    t = Trail(v)
    t.call("a", "x", {})
    t = Trail.resume(v, t.records)
    t.result(t.open_calls[0], "r")
    t = Trail.resume(v, t.records)
    t.seal()
    assert verify_trail(t.records, PEERS, require_sealed=True).ok


def test_resume_refuses_a_sealed_trail_a_tampered_one_and_an_empty_one(tmp_path):
    v = Vernot(ME, PEERS, format="json")
    t = Trail(v)
    t.call("a", "x", {"n": 1})
    t.seal()
    with pytest.raises(VernotError) as e:
        Trail.resume(v, t.records)
    assert e.value.code == "trail_sealed"
    u = Trail(v)
    u.call("a", "x", {"n": 1})
    u.result("a", "ok")
    bad = json.loads(json.dumps(u.records))
    bad[0]["envelope"]["message"]["content"] = bad[0]["envelope"]["message"]["content"].replace("1", "2")
    with pytest.raises(VernotError) as e2:
        Trail.resume(v, bad)
    assert e2.value.code == "resume_invalid"
    with pytest.raises(VernotError):
        Trail.resume(v, [])
    assert Trail.resume(v, bad, verify=False).trail_id  # explicit opt-out


def test_a_cut_chain_is_caught_by_the_verifier_not_hidden_by_resume():
    v = Vernot(ME, PEERS, format="json")
    t = Trail(v)
    for i in range(3):
        t.call(i, "x", {"i": i})
        t.result(i, "ok")
    t2 = Trail.resume(v, t.records)
    t2.call("z", "y", {})
    t2.result("z", "ok")
    cut = [r for r in t2.records if r["seq"] != 2]
    assert not verify_trail(cut, PEERS).ok
