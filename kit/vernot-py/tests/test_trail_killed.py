# SPDX-License-Identifier: Apache-2.0
"""A program killed while a stamp is on its way must not take the signed record with it."""
import json
import os
import signal
import subprocess
import sys
import time
import warnings

import pytest

from vernot import AgentStoppedError, Vernot, create_identity, public_record
from vernot.hooks import HookRecorder
from vernot.stamp import StampOutcome
from vernot.trail import Trail, load_trail, verify_trail

SEED = bytes([9]) * 32
ME = create_identity(seed=SEED)
PEERS = [public_record(ME)]
V = Vernot(ME, PEERS)

CHILD = """
import pathlib, sys, time
from vernot import Vernot, create_identity, public_record
from vernot.stamp import StampOutcome
from vernot.trail import Trail
path, mode, before = sys.argv[1], sys.argv[2], int(sys.argv[3])
class S:
    n = 0
    def stamp(self, *a, **kw):
        S.n += 1
        if S.n > before:
            pathlib.Path(path + ".sending").touch()
            time.sleep(60)
        return StampOutcome("stamped", receipt={"id": S.n})
me = create_identity(seed=bytes([9]) * 32)
t = Trail(Vernot(me, [public_record(me)]), path=path, stamper=S(), stamp=mode)
t.call("a", "pay", {"amount": 1200})
t.result("a", "paid")
t.call("b", "email", {})
pathlib.Path(path + ".done").touch()
time.sleep(60)
"""


class Stamps:
    def stamp(self, *a, **kw):
        return StampOutcome("stamped", receipt={"id": "r"})


class SlowStamps:
    def stamp(self, *a, **kw):
        time.sleep(0.3)
        return StampOutcome("stamped", receipt={"id": "r"})


def pending(path):
    d = os.path.dirname(path)
    return [os.path.join(d, n) for n in os.listdir(d) if n.endswith(".pending")]


def lines(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(x) for x in f]


def run_and_kill(path, mode, before=0):
    p = subprocess.Popen([sys.executable, "-c", CHILD, path, mode, str(before)])
    try:
        wait_for = [path + ".sending"] + ([] if mode == "required" else [path + ".done"])
        end = time.monotonic() + 30
        while not all(map(os.path.exists, wait_for)):
            assert p.poll() is None and time.monotonic() < end
            time.sleep(0.02)
    finally:
        p.send_signal(signal.SIGKILL if hasattr(signal, "SIGKILL") else signal.SIGTERM)
        p.wait()


@pytest.mark.parametrize("mode,before,kinds", [
    ("best_effort", 0, ["tool_call", "tool_result", "tool_call"]),
    ("best_effort", 1, ["tool_call", "tool_result", "tool_call"]),
    ("ends", 0, ["tool_call", "tool_result", "tool_call"]),
    ("required", 0, ["tool_call"]),
    ("required", 1, ["tool_call", "tool_result"]),
])
def test_a_kill_mid_stamp_loses_no_signed_record(tmp_path, mode, before, kinds):
    path = str(tmp_path / "t.jsonl")
    run_and_kill(path, mode, before)
    recs = load_trail(path)
    assert [r["kind"] for r in recs] == kinds
    assert verify_trail(recs, PEERS).ok
    assert [r.get("stamp", {}).get("status") for r in recs[:before + 1]] == ["stamped"] * before + ["pending"]

    t = Trail.resume(V, path, stamper=Stamps(), stamp=mode)  # the next run carries on, and the file is whole again
    for c in t.open_calls:
        t.result(c, "late")
    t.seal()
    t.close()
    assert pending(path) == []
    assert lines(path) == load_trail(path)
    rep = verify_trail(lines(path), PEERS, require_sealed=True)
    assert rep.ok, rep.problems


class Watched:
    """Runs `look` while each stamp is on its way, then answers as Cloud would for a running or a stopped agent."""
    mode, blind = "inline", True

    def __init__(self, look):
        self.look, self.stopped, self.seen = look, False, []

    def stamp(self, *a, **kw):
        self.seen.append(self.look())
        return StampOutcome("rejected", reason="agent_stopped") if self.stopped else StampOutcome("stamped", receipt={"id": "r"})


def test_the_trail_file_keeps_its_shape_and_nothing_is_left_beside_it(tmp_path):
    path = str(tmp_path / "t.jsonl")

    def look():  # call() waits for its stamp, so this looks while the stamp is on its way
        [side] = pending(path)
        return os.stat(side).st_mode & 0o777, [r["seq"] for r in load_trail(path)]
    s = Watched(look)
    t = Trail(V, path=path, stamper=s)
    t.call("a", "pay", {})
    [(mode, seqs)] = s.seen
    assert os.name == "nt" or mode == 0o600  # it holds what the trail holds
    assert seqs == [0]  # a reader sees the record meanwhile
    t.result("a", "ok")
    t.close()
    assert os.listdir(tmp_path) == ["t.jsonl"]
    assert [(r["seq"], r["stamp"]["status"]) for r in lines(path)] == [(0, "stamped"), (1, "stamped")]


@pytest.mark.parametrize("mode", ["best_effort", "required", "ends"])
def test_a_stopped_agents_call_and_its_refusal_are_saved_before_their_stamps(tmp_path, mode):
    path = str(tmp_path / "t.jsonl")
    s = Watched(lambda: {r["seq"]: r.get("stamp", {}).get("status") for r in load_trail(path)})
    t = Trail(V, path=path, stamper=s, stamp=mode)
    s.stopped = True
    for key in "ab":  # with "ends", the second call is stamped only because the agent is stopped
        with pytest.raises(AgentStoppedError):
            t.call(key, "pay", {"amount": 5})
    t.close()
    stamped = [0, 2] if mode == "ends" else [0, 1, 2, 3]
    assert [on_disk.get(n) for n, on_disk in zip(stamped, s.seen, strict=True)] == ["pending"] * len(stamped)
    assert os.listdir(tmp_path) == ["t.jsonl"]
    recs = lines(path)
    assert [r["kind"] for r in recs] == ["tool_call", "tool_result"] * 2
    assert verify_trail(recs, PEERS).ok


@pytest.mark.parametrize("mode", ["best_effort", "required"])
def test_the_record_is_saved_before_the_summary_runs_and_survives_a_ctrl_c_in_it(tmp_path, mode):
    path, seen = str(tmp_path / "t.jsonl"), []

    def summary(step):
        seen.append([r["seq"] for r in load_trail(path)])
        if len(seen) == 1:
            raise KeyboardInterrupt
        return "ok"
    t = Trail(V, path=path, stamper=Stamps(), stamp=mode, summary=summary)
    with pytest.raises(KeyboardInterrupt):
        t.call("a", "pay", {})
    t.result("a", "not run", is_error=True)
    t.close()
    assert seen == [[0], [0, 1]]
    recs = lines(path)
    assert [r["kind"] for r in recs] == ["tool_call", "tool_result"]
    assert verify_trail(recs, PEERS).ok


def leave(path, recs, name="aa" * 8, torn=b""):
    with open(f"{path}.{name}.pending", "wb") as f:
        f.write(b"".join(json.dumps(r).encode() + b"\n" for r in recs) + torn)


def write(path, recs):
    with open(path, "w", encoding="utf-8") as f:
        f.writelines(json.dumps(r) + "\n" for r in recs)


def made(n=4, trail=None):
    t = Trail(V, trail_id=trail)
    for i in range(n):
        t.call(i, "t", {"i": i})
    return t.records


def test_what_was_left_is_used_only_where_it_continues_the_file(tmp_path):
    path = str(tmp_path / "t.jsonl")
    recs = made()
    write(path, recs[:2])
    leave(path, recs[1:3], torn=json.dumps(recs[3]).encode()[:50])  # killed mid write, after one record had moved
    assert load_trail(path) == recs[:3]

    write(path, recs)  # killed after the last record moved, before the .pending file went
    assert load_trail(path) == recs

    other = made(3)  # another trail's leftovers, in a file that has moved on
    leave(path, other)
    assert load_trail(path) == recs

    fork = Trail.resume(V, recs[:1])  # an older version went on without the records left behind
    fork.call("x", "t", {})
    write(path, fork.records)
    leave(path, recs[1:])
    assert load_trail(path) == fork.records and verify_trail(load_trail(path), PEERS).ok

    write(path, recs[:1])  # a gap is not papered over
    leave(path, recs[2:])
    assert "expected seq 1" in verify_trail(load_trail(path), PEERS).problems[0]

    write(path, [recs[0], recs[2]])  # a record written past one whose stamp was still on its way
    leave(path, recs[1:3])
    assert verify_trail(load_trail(path), PEERS).ok and len(load_trail(path)) == 3


def test_only_this_trails_leftovers_move_into_the_file(tmp_path):
    path = str(tmp_path / "t.jsonl")
    recs, other = made(3), made(3)
    write(path, recs[:1] + other[:1])
    leave(path, recs[1:])
    leave(path, other[1:], name="bb" * 8)
    t = Trail.resume(V, recs, path=path)
    t.seal()
    assert lines(path) == recs[:1] + other[:1] + recs[1:] + t.records[3:]
    assert [os.path.basename(p) for p in pending(path)] == ["t.jsonl." + "bb" * 8 + ".pending"]

    write(path, recs[:1])
    leave(path, recs[1:])
    t = Trail.resume(V, recs[:1], path=path)  # resumed without what was left: it stays where it is
    t.seal()
    assert lines(path) == recs[:1] + t.records[1:] and len(pending(path)) == 2


def test_two_runs_killed_on_one_path_load_as_the_newest(tmp_path):
    path = str(tmp_path / "t.jsonl")
    old = made(2)
    time.sleep(0.005)
    new = made(2)
    leave(path, old)
    leave(path, new, name="bb" * 8)
    assert load_trail(path) == new
    assert load_trail(path + "." + "aa" * 8 + ".pending") == old


def test_another_files_leftovers_are_not_this_files(tmp_path):
    path = str(tmp_path / "a.jsonl")
    leave(path + ".b.jsonl", made(2))
    with pytest.raises(FileNotFoundError):
        load_trail(path)


def test_a_line_the_kill_cut_short_in_the_trail_file_is_made_whole(tmp_path):
    path = str(tmp_path / "t.jsonl")
    recs = made(3)
    write(path, recs[:2])
    with open(path, "ab") as f:
        f.write(json.dumps(recs[2], ensure_ascii=False).encode()[:90])
    leave(path, recs[2:])
    assert load_trail(path) == recs
    t = Trail.resume(V, path)
    t.seal()
    assert lines(path)[:3] == recs and verify_trail(lines(path), PEERS, require_sealed=True).ok

    write(path, recs[:2])  # with nothing beside it, and with a whole last record that only lacks its newline
    with open(path, "rb+") as f:
        f.truncate(os.path.getsize(path) - 1)
    t = Trail.resume(V, path)
    t.seal()
    assert len(lines(path)) == 3
    with open(path, "wb") as f:  # damage anywhere else is still an error
        f.write(b'{"x\n' + json.dumps(recs[0]).encode() + b"\n")
    with pytest.raises(ValueError):
        load_trail(path)


def test_nothing_is_written_after_a_gap_while_the_leftovers_are_out_of_reach(tmp_path):
    d = tmp_path / "d"
    d.mkdir()
    path = str(d / "t.jsonl")
    recs = made(2)
    write(path, recs[:1])
    leave(path, recs[1:])
    t = Trail.resume(V, path)
    os.rename(d, tmp_path / "gone")
    with pytest.raises(OSError):
        t.output("x")
    os.rename(tmp_path / "gone", d)
    t.seal()
    assert [r["seq"] for r in lines(path)] == [0, 1, 2, 3] and verify_trail(lines(path), PEERS).ok


@pytest.mark.parametrize("mode", ["best_effort", "required"])
def test_an_interrupt_while_the_record_is_saved_keeps_the_record(tmp_path, monkeypatch, mode):
    path = str(tmp_path / "t.jsonl")
    t = Trail(V, path=path, stamper=Stamps(), stamp=mode)
    t.call("a", "pay", {})
    real = Trail._save_signed

    def ctrl_c(self, rec):
        raise KeyboardInterrupt
    monkeypatch.setattr(Trail, "_save_signed", ctrl_c)
    with pytest.raises(KeyboardInterrupt):
        t.result("a", "ok")
    monkeypatch.setattr(Trail, "_save_signed", real)
    t.seal()
    t.close()
    rep = verify_trail(lines(path), PEERS, require_sealed=True)
    assert rep.ok and rep.records == 3, rep.problems


def test_a_failed_save_beside_the_file_is_made_up_by_the_next(tmp_path, monkeypatch):
    path = str(tmp_path / "t.jsonl")
    t = Trail(V, path=path, stamper=SlowStamps())
    real = os.open
    monkeypatch.setattr(os, "open", lambda p, *a, **kw: (_ for _ in ()).throw(OSError("no room")))
    with pytest.warns(RuntimeWarning, match="no room"):
        t.call("a", "pay", {})
    monkeypatch.setattr(os, "open", real)
    t.result("a", "ok")
    assert [r["seq"] for r in load_trail(path)] == [0, 1]
    t.close()


def test_resuming_into_another_file_and_a_kill_leaves_the_record_to_find(tmp_path):
    recs, path = made(3), str(tmp_path / "b.jsonl")
    leave(path, recs[2:])
    assert load_trail(path) == recs[2:]


def test_files_from_older_versions_still_open_verify_and_resume(tmp_path):
    path = str(tmp_path / "t.jsonl")
    recs = made(3)
    recs[0]["stamp"] = {"status": "stamped", "receipt": {"id": "r"}}
    recs[1]["stamp"] = {"status": "error", "reason": "down"}
    write(path, recs)
    assert load_trail(path) == recs and verify_trail(load_trail(path), PEERS).ok
    t = Trail.resume(V, path, stamper=Stamps())
    t.seal()
    t.close()
    assert lines(path)[:3] == recs and verify_trail(lines(path), PEERS, require_sealed=True).ok
    with pytest.raises(FileNotFoundError):
        load_trail(str(tmp_path / "none.jsonl"))


def test_a_side_file_that_cannot_be_written_does_not_stop_the_agent(tmp_path, monkeypatch):
    path = str(tmp_path / "t.jsonl")
    real = os.open

    def no_side(p, *a, **kw):
        if str(p).endswith(".pending"):
            raise OSError("no room")
        return real(p, *a, **kw)
    monkeypatch.setattr(os, "open", no_side)
    t = Trail(V, path=path, stamper=Stamps())
    with pytest.warns(RuntimeWarning, match="no room"):
        t.call("a", "pay", {})
    t.close()
    assert [r["stamp"]["status"] for r in lines(path)] == ["stamped"]
    with warnings.catch_warnings():
        warnings.simplefilter("error")  # python -W error
        path = str(tmp_path / "strict.jsonl")
        t = Trail(V, path=path, stamper=Stamps())
        t.call("a", "pay", {})
        t.close()
    assert [r["stamp"]["status"] for r in lines(path)] == ["stamped"]


def test_hooks_continue_a_session_whose_only_record_was_left_behind(tmp_path):
    path = str(tmp_path / "s1.jsonl")
    recs = made(1)
    leave(path, recs)
    h = HookRecorder(V, str(tmp_path))
    t = h.trail("s1")
    assert t.trail_id == recs[0]["trail"] and len(t.records) == 1
    t.seal()
    assert [r["seq"] for r in lines(path)] == [0, 1] and pending(path) == []
