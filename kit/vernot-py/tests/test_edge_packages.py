"""Edge cases: two processes on one queue, files cut short or damaged, a clock put back, slow answers, forks, odd arguments."""
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time

import pytest

from vernot import create_identity, public_record, Vernot
from vernot.identity_file import load_or_create_identity
from vernot.sdk import new_message
from vernot.spend_limit import SpendLimit, SpendLimitError
from vernot.stamp import JsonFileStampStore, QueuedStamp, Stamper
from vernot.trail import Trail, load_trail, verify_trail
from vernot.verify import from_envelope

ME = create_identity(seed=b"\1" * 32)
PEERS = [public_record(ME)]
V = Vernot(ME, PEERS)


def wire(i):
    return from_envelope(V.sign(new_message("task_update", f"m{i}"), ME.key_id))


def down(*a):
    raise ConnectionError("down")


def ok(url, headers, body, timeout):
    return 200, json.dumps({"stamped": True, "receipt": {"x": 1}}).encode()


def stamper(**kw):
    kw.setdefault("post", down)
    s = Stamper("http://x", "k", signer_public_key=ME.public_key, **kw)
    s._start_retries = lambda: None  # flush() by hand only
    return s


def qs(i):
    return QueuedStamp(f"{i}", "AAAA", 1.0, 1, 2.0, "down")


# ─── the queue file ─────────────────────────────────────────────────────────

ADD = """
import sys
from vernot.stamp import JsonFileStampStore, Stamper
s = Stamper("http://x", "k", store=JsonFileStampStore(sys.argv[1]), blind=False, post=lambda *a: (503, b""), base_delay_s=100)
s._start_retries = lambda: None
print("ready", flush=True); sys.stdin.readline()
for i in range(40):
    s.stamp(f"{sys.argv[2]}-{i}".encode())
"""


def test_two_processes_share_a_queue_file_and_lose_nothing(tmp_path):
    q = str(tmp_path / "q.json")
    ps = [subprocess.Popen([sys.executable, "-c", ADD, q, n], stdin=subprocess.PIPE, stdout=subprocess.PIPE) for n in "abc"]
    for p in ps:
        p.stdout.readline()
    for p in ps:
        p.stdin.write(b"\n")
        p.stdin.flush()
    assert [p.wait(60) for p in ps] == [0, 0, 0]
    assert len(JsonFileStampStore(q).load()) == 120


def test_a_run_does_not_bring_back_what_another_process_finished(tmp_path):
    q = str(tmp_path / "q.json")
    a, b = stamper(store=JsonFileStampStore(q), base_delay_s=100), stamper(store=JsonFileStampStore(q), post=ok)
    a.stamp(wire(1))
    a._post = lambda *x: (b.flush(force=True), (503, b""))[1]  # the other process gets the receipt while this one waits
    a.flush(force=True)
    assert JsonFileStampStore(q).load() == []


def test_a_damaged_queue_file_is_put_aside(tmp_path):
    q = tmp_path / "q.json"
    for bad in ('[{"id": "x"', "[1]", "{}x", '[{"id":"x","wire":"AAAA","queued_at":"a","attempts":1,"next_attempt_at":"b","last_error":""}]'):
        q.write_text(bad)
        s = stamper(store=JsonFileStampStore(str(q)))
        assert s.stamp(wire(1)).status == "pending"
        assert s.stats()["pending"] == 1
    kept = sorted(p.read_text() for p in tmp_path.glob("q.json.damaged-*"))
    assert len(kept) == 4


def test_a_queue_that_cannot_be_saved_stays_in_memory_until_it_can(tmp_path):
    q = tmp_path / "gone" / "q.json"
    s = stamper(store=JsonFileStampStore(str(q)))
    assert s.stamp(wire(1)).status == s.stamp(wire(2)).status == "pending"
    assert len(s.pending()) == 2
    q.parent.mkdir()
    s.stamp(wire(3))
    assert len(JsonFileStampStore(str(q)).load()) == 3


def test_a_stamp_sent_while_the_file_cannot_be_written_is_not_sent_again(tmp_path, monkeypatch):
    st = JsonFileStampStore(str(tmp_path / "q.json"))
    st.save([qs(1), qs(2)])

    def full(items):
        raise OSError("disk full")
    monkeypatch.setattr(st, "_write", full)
    items = st.load()
    st.save(items[1:])
    assert [x.id for x in st.load()] == ["2"]
    st.save([])
    assert st.load() == []
    monkeypatch.undo()
    st.save(st.load() + [qs(3)])
    assert [x.id for x in JsonFileStampStore(st.path).load()] == ["3"]


# ─── sending ────────────────────────────────────────────────────────────────


def test_a_clock_put_back_does_not_freeze_the_queue():
    t = [1_000_000.0]
    s = stamper(now=lambda: t[0])
    s.stamp(wire(1))
    t[0] -= 86_400
    s._post = ok
    assert s.flush() == 0


@pytest.mark.parametrize("status", [408, 425])
def test_a_request_the_server_timed_out_is_sent_again(status):
    s = stamper(post=lambda *a: (status, b""))
    assert s.stamp(wire(1)).status == "pending"


def drip(head, gap):
    srv = socket.create_server(("127.0.0.1", 0))

    def serve():
        c, _ = srv.accept()
        try:
            c.recv(65536)
            c.sendall(head)
            for _ in range(200):
                c.sendall(b" ")
                time.sleep(gap)
        except OSError:
            pass
    threading.Thread(target=serve, daemon=True).start()
    return f"http://127.0.0.1:{srv.getsockname()[1]}"


def test_an_answer_that_never_ends_is_given_up_on():
    url = drip(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n", 0.05)
    s = Stamper(url, "k", signer_public_key=ME.public_key, timeout_s=0.5)
    s._start_retries = lambda: None
    start = time.monotonic()
    out = s.stamp(wire(1))
    assert (out.status, out.reason) == ("pending", "timeout") and time.monotonic() - start < 3


def test_close_sends_the_rest_when_one_message_always_fails():
    bad = {"first": None}

    def post(url, headers, body, timeout):
        bad["first"] = bad["first"] or body
        return (500, b"") if body == bad["first"] else ok(url, headers, body, timeout)
    s = stamper(post=down, base_delay_s=0.01)
    for i in range(5):
        s.stamp(wire(i))
    s._post = post
    assert s.close(timeout_s=0.5) == 1


@pytest.mark.parametrize("status,said", [(402, "cap_reached"), (422, "rejected")])
def test_stamp_many_hands_over_the_receipts_of_earlier_requests(status, said):
    def post(url, headers, body, timeout):
        n = len(json.loads(body)["wires"])
        if n < 100:
            return status, b"{}"
        return 200, json.dumps({"stamped": True, "receipts": [{"receipt": {"n": i}} for i in range(n)]}).encode()
    r = stamper(post=post).stamp_many([bytes([i]) for i in range(130)])
    assert r.status == said and [x["index"] for x in r.stamped] == list(range(100)) and r.stamped[7]["receipt"] == {"n": 7}


# ─── the trail ──────────────────────────────────────────────────────────────


def test_running_twice_with_one_path_keeps_both_trails(tmp_path):
    p, paths = str(tmp_path / "trail.jsonl"), []
    for _ in range(3):
        with Trail(V, path=p) as t:
            t.call("a", "t", {})
            t.result("a", 1)
            t.seal()
        paths.append(os.path.basename(t.path))
    assert paths == ["trail.jsonl", "trail~2.jsonl", "trail~3.jsonl"]
    for name in paths:
        assert verify_trail(load_trail(str(tmp_path / name)), PEERS, require_sealed=True).ok


def test_two_trails_open_on_one_path_at_once(tmp_path):
    a, b = Trail(V, path=str(tmp_path / "t.jsonl")), Trail(V, path=str(tmp_path / "t.jsonl"))
    for t in (a, b, a, b):
        t.output("x")
    assert a.path != b.path
    assert verify_trail(load_trail(a.path), PEERS).ok and verify_trail(load_trail(b.path), PEERS).ok


def test_an_empty_file_made_beforehand_is_used(tmp_path):
    p = tmp_path / "t.jsonl"
    p.touch()
    t = Trail(V, path=str(p))
    t.output("x")
    assert t.path == str(p) and len(load_trail(str(p))) == 1


@pytest.mark.parametrize("args", [{"id": 1234567890123456789, "to": "Ann"}, {"x": float("nan"), "to": "Ann"},
                                  {"x": "\ud83d", "to": "Ann"}, {"x": [float("inf")], "to": "Ann"}])
def test_an_argument_with_no_json_form_is_signed_as_text(args):
    t = Trail(V)
    t.call("a", "send", args)
    t.result("a", "ok")
    rep = verify_trail(t.records, PEERS)
    assert rep.ok and not rep.unanswered_calls and len(t.records) == 2


def test_the_other_arguments_stay_as_they_are():
    t = Trail(V, redactable=True)
    rec = t.call("a", "send", {"id": 1234567890123456789, "to": "Ann", "n": 3})
    assert rec["values"]["arguments"] == {"id": "1234567890123456789", "to": "Ann", "n": 3}
    assert verify_trail(t.records, PEERS).ok


CHILD = """
import json, os, sys, warnings
warnings.simplefilter("ignore")
from vernot import create_identity, public_record, Vernot
from vernot.stamp import Stamper
from vernot.trail import Trail, load_trail, verify_trail
me = create_identity(); v = Vernot(me, [public_record(me)])
ok = lambda *a: (200, json.dumps({"stamped": True, "receipt": {"x": 1}}).encode())
t = Trail(v, path=sys.argv[1], stamper=Stamper("http://x", "k", post=ok))
t.call("a", "t", {}); t.flush()
pid = os.fork()
who = "child" if pid == 0 else "parent"
t.call("b", "t", {}); t.result("b", 2); t.flush(20)
recs = load_trail(t.path)
good = verify_trail(recs, [public_record(me)]).ok and all(r["stamp"]["status"] == "stamped" for r in recs)
if pid == 0:
    os._exit(0 if good and len(recs) == 2 else 1)
sys.exit(0 if os.waitpid(pid, 0)[1] == 0 and good and len(recs) == 3 else 1)
"""


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")
def test_a_trail_used_before_a_fork_records_in_both_processes(tmp_path):
    r = subprocess.run([sys.executable, "-c", CHILD, str(tmp_path / "t.jsonl")], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr


# ─── the spending limit and the key file ────────────────────────────────────


def limit():
    return SpendLimit(name="edge", tools={"buy": "price"}, per_month=100)


def test_a_line_cut_short_does_not_block_the_month(tmp_path, monkeypatch):
    monkeypatch.setenv("VERNOT_HOME", str(tmp_path))
    limit().check("buy", {"price": 10})
    f = next((tmp_path / "spend").iterdir())
    f.write_bytes(f.read_bytes() + b'{"id":"abc","at":"20')
    limit().check("buy", {"price": 20})
    limit().check("buy", {"price": 30})
    assert limit().status()["month"]["spent"] == 60


def test_a_damaged_line_still_blocks(tmp_path, monkeypatch):
    monkeypatch.setenv("VERNOT_HOME", str(tmp_path))
    limit().check("buy", {"price": 10})
    f = next((tmp_path / "spend").iterdir())
    f.write_bytes(f.read_bytes().replace(b'"amount"', b'amount"'))
    with pytest.raises(SpendLimitError, match="damaged"):
        limit().check("buy", {"price": 1})


def test_processes_starting_together_agree_on_one_key(tmp_path):
    code = "import sys; from vernot import load_or_create_identity as f; print('r', flush=True); sys.stdin.readline(); print(f(sys.argv[1]).key_id)"
    ps = [subprocess.Popen([sys.executable, "-c", code, str(tmp_path / "id.json")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) for _ in range(4)]
    for p in ps:
        p.stdout.readline()
    for p in ps:
        p.stdin.write("\n")
        p.stdin.flush()
    assert len({p.communicate(timeout=30)[0] for p in ps}) == 1
    assert os.listdir(tmp_path) == ["id.json"]


def test_a_key_file_is_never_seen_half_written(tmp_path, monkeypatch):
    p, seen = tmp_path / "id.json", []
    real = os.link
    monkeypatch.setattr(os, "link", lambda a, b, **kw: (seen.append(p.exists()), real(a, b, **kw))[1])
    load_or_create_identity(p)
    assert seen == [False] and p.stat().st_mode & 0o777 == 0o600


def test_an_empty_key_file_is_replaced(tmp_path):
    p = tmp_path / "id.json"
    p.touch()
    a = load_or_create_identity(p)
    assert load_or_create_identity(p).key_id == a.key_id and p.stat().st_size > 0


def test_a_folder_without_hard_links(tmp_path, monkeypatch):
    def no(*a, **kw):
        raise PermissionError("not here")
    monkeypatch.setattr(os, "link", no)
    a = load_or_create_identity(tmp_path / "id.json")
    assert load_or_create_identity(tmp_path / "id.json").key_id == a.key_id


# ─── found by review ────────────────────────────────────────────────────────

needs_fork = pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")


@needs_fork
@pytest.mark.filterwarnings("ignore::DeprecationWarning")
def test_a_fork_while_the_queue_is_locked_does_not_keep_the_lock(tmp_path):
    st = JsonFileStampStore(str(tmp_path / "q.json"))
    with st.locked():
        pid = os.fork()
        if pid == 0:
            time.sleep(6)
            os._exit(0)
    done = threading.Event()

    def use():
        with st.locked():
            done.set()
    threading.Thread(target=use, daemon=True).start()
    try:
        assert done.wait(3)
    finally:
        os.kill(pid, 9)
        os.waitpid(pid, 0)


@pytest.mark.skipif(os.name == "nt", reason="needs POSIX file modes")
def test_the_lock_file_is_never_writable_by_everyone(tmp_path):
    st, old = JsonFileStampStore(str(tmp_path / "q.json")), os.umask(0)
    try:
        with st.locked():
            pass
    finally:
        os.umask(old)
    assert (tmp_path / "q.json.lock").stat().st_mode & 0o777 == 0o664


def test_the_lock_file_follows_the_umask_and_a_read_only_one_still_locks(tmp_path, monkeypatch):
    st, old = JsonFileStampStore(str(tmp_path / "q.json")), os.umask(0o002)
    try:
        with st.locked():
            pass
    finally:
        os.umask(old)
    assert (tmp_path / "q.json.lock").stat().st_mode & 0o777 == 0o664
    real = os.open

    def another_users(p, flags, *a, **kw):
        if str(p).endswith(".lock") and flags & os.O_RDWR:
            raise PermissionError(13, "not yours")
        return real(p, flags, *a, **kw)
    monkeypatch.setattr(os, "open", another_users)
    fcntl = pytest.importorskip("fcntl")
    fd = real(tmp_path / "q.json.lock", os.O_RDONLY)
    with st.locked():
        with pytest.raises(BlockingIOError):
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    os.close(fd)


def unreadable(monkeypatch, path):
    """open() of this one file fails, whoever runs the test."""
    import builtins
    real = builtins.open
    monkeypatch.setattr(builtins, "open", lambda p, *a, **kw: (_ for _ in ()).throw(PermissionError(13, "no")) if str(p) == str(path) else real(p, *a, **kw))


def test_a_queue_file_that_cannot_be_read_is_not_replaced(tmp_path, monkeypatch):
    q = tmp_path / "q.json"
    JsonFileStampStore(str(q)).save([qs(1), qs(2)])
    unreadable(monkeypatch, q)
    s = stamper(store=JsonFileStampStore(str(q)))  # reads the file at once, for stamps the last process left
    assert s.stamp(wire(1)).status == "pending"
    assert s.stats()["pending"] == 1
    monkeypatch.undo()
    assert len(json.loads(q.read_text())) == 2
    s.stamp(wire(2))
    assert len(JsonFileStampStore(str(q)).load()) == 4


def test_a_queue_file_that_stops_being_readable_is_not_replaced(tmp_path, monkeypatch):
    q = tmp_path / "q.json"
    JsonFileStampStore(str(q)).save([qs(1), qs(2)])
    store = JsonFileStampStore(str(q))
    assert len(store.load()) == 2
    unreadable(monkeypatch, q)
    s = stamper(store=store)
    assert s.stamp(wire(1)).status == "pending"
    assert s.stats()["pending"] == 3  # the two it read before still count
    monkeypatch.undo()
    assert len(json.loads(q.read_text())) == 2
    s.stamp(wire(2))
    assert len(JsonFileStampStore(str(q)).load()) == 4


def test_a_stamp_another_process_finished_is_not_brought_back_after_a_full_disk(tmp_path, monkeypatch):
    q = str(tmp_path / "q.json")
    a, b = JsonFileStampStore(q), JsonFileStampStore(q)
    a.save([qs(1), qs(2)])
    items = a.load()
    monkeypatch.setattr(a, "_write", lambda items: (_ for _ in ()).throw(OSError(28, "disk full")))
    changed = QueuedStamp("2", "AAAA", 1.0, 5, 9.0, "down")
    a.save([items[0], changed, qs(3)])
    assert [(x.id, x.attempts) for x in a.load()] == [("1", 1), ("2", 5), ("3", 1)]
    monkeypatch.undo()
    b.load()
    b.save([])
    assert [x.id for x in a.load()] == ["3"]


@pytest.mark.parametrize("answer,status", [(ok, "stamped"), (down, "pending")])
def test_submit_gets_its_receipt_when_another_process_sent_the_stamp(tmp_path, answer, status):
    q = str(tmp_path / "q.json")
    a = stamper(store=JsonFileStampStore(q), mode="background", base_delay_s=100)
    b = stamper(store=JsonFileStampStore(q), post=ok)
    f = a.submit(wire(1), reference="A-1")
    b.flush(force=True)
    sent = []
    a._post = lambda u, h, body, t: (sent.append(body), answer(u, h, body, t))[1]
    a.flush()
    out = f.result(5)
    assert out.status == status and len(sent) == 1
    assert out.receipt == ({"x": 1} if status == "stamped" else None)
    assert a.stats() == {"stamped": 0, "dropped": 0, "pending": 0}  # counted where it was sent


def test_two_trails_whose_first_record_is_late_do_not_share_an_empty_file(tmp_path):
    p, go = str(tmp_path / "t.jsonl"), threading.Event()

    def slow(*a):
        go.wait(10)
        return ok(*a)
    ts = []
    for _ in range(2):  # the second starts while the first one's record waits for its stamp
        ts.append(Trail(V, path=p, stamper=Stamper("http://x", "k", post=slow, signer_public_key=ME.public_key)))
        ts[-1].call("a", "send", {})
    go.set()
    for t in ts:
        t.result("a", 1)
        t.close()
    assert sorted(os.path.basename(t.path) for t in ts) == ["t.jsonl", "t~2.jsonl"]
    for t in ts:
        recs = load_trail(t.path)
        assert len(recs) == 2 and verify_trail(recs, PEERS).ok


def test_a_path_given_later_is_used(tmp_path):
    t = Trail(V)
    t.path = str(tmp_path / "t.jsonl")
    (tmp_path / "t.jsonl").touch()
    t.output("x")
    assert len(load_trail(str(tmp_path / "t.jsonl"))) == 1


def test_a_link_to_a_file_not_made_yet(tmp_path):
    (tmp_path / "t.jsonl").symlink_to(tmp_path / "real.jsonl")
    code = "import sys\nfrom vernot import create_identity, public_record, Vernot\nfrom vernot.trail import Trail\nme = create_identity()\nTrail(Vernot(me, [public_record(me)]), path=sys.argv[1]).output('x')"
    subprocess.run([sys.executable, "-c", code, str(tmp_path / "t.jsonl")], check=True, timeout=20)
    assert len(load_trail(str(tmp_path / "real.jsonl"))) == 1


def test_a_line_cut_inside_a_letter_does_not_block_the_month(tmp_path, monkeypatch):
    monkeypatch.setenv("VERNOT_HOME", str(tmp_path))
    limit().check("buy", {"price": 10})
    f = next((tmp_path / "spend").iterdir())
    f.write_bytes(f.read_bytes() + '{"id":"é'.encode()[:-1])
    limit().check("buy", {"price": 20})
    assert limit().status()["month"]["spent"] == 30


def test_a_key_another_process_is_still_writing_is_waited_for(tmp_path, monkeypatch):
    """No hard links: the other process has made the file, empty, and writes it a moment later."""
    p, other = tmp_path / "id.json", tmp_path / "other.json"
    key = load_or_create_identity(other).key_id

    def no(*a, **kw):
        p.touch()
        threading.Timer(0.15, lambda: p.write_bytes(other.read_bytes())).start()
        raise PermissionError("not here")
    monkeypatch.setattr(os, "link", no)
    assert load_or_create_identity(p).key_id == key


def test_a_queue_file_caught_in_the_middle_of_a_write_is_read_again(tmp_path):
    q = tmp_path / "q.json"
    JsonFileStampStore(str(q)).save([qs(1)])
    whole = q.read_text()
    q.write_text("")
    threading.Timer(0.03, lambda: q.write_text(whole)).start()
    assert [x.id for x in JsonFileStampStore(str(q)).load()] == ["1"]
    assert not list(tmp_path.glob("*.damaged-*"))


def test_a_run_that_changes_nothing_does_not_write_the_file(tmp_path, monkeypatch):
    s = stamper(store=JsonFileStampStore(str(tmp_path / "q.json")), base_delay_s=100)
    s.stamp(wire(1))
    monkeypatch.setattr(s.store, "_write", lambda items: pytest.fail("written"))
    assert s.flush() == 1


@needs_fork
@pytest.mark.filterwarnings("ignore::DeprecationWarning")
def test_an_inline_stamper_works_in_a_forked_child(tmp_path):
    s = Stamper("http://x", "k", signer_public_key=ME.public_key, post=down, base_delay_s=100)
    s.start(100)
    with s._flush_lock, s._store_lock():  # a run of its retry thread is under way
        pid = os.fork()
        if pid == 0:
            code = 1
            try:
                s.stamp(wire(1))
                s.start(100)
                code = 0 if s.flush(force=True) == 1 and s._timer is not None else 2
            finally:
                os._exit(code)
    try:
        for _ in range(100):
            done, status = os.waitpid(pid, os.WNOHANG)
            if done:
                assert os.waitstatus_to_exitcode(status) == 0
                return
            time.sleep(0.05)
        os.kill(pid, 9)
        os.waitpid(pid, 0)
        pytest.fail("the child hangs")
    finally:
        s.stop()


def test_pending_waits_for_a_change_to_the_queue_that_is_under_way(tmp_path):
    s = stamper(store=JsonFileStampStore(str(tmp_path / "q.json")))
    s.stamp(wire(1))
    got = []
    t = threading.Thread(target=lambda: got.append(len(s.pending())))
    with s._store_lock():
        t.start()
        t.join(0.3)
        assert got == []
    t.join(5)
    assert got == [1]


@pytest.mark.parametrize("code,status", [(402, "cap_reached"), (422, "rejected")])
def test_submit_says_why_when_another_process_sent_the_stamp_and_it_was_refused(tmp_path, code, status):
    q = str(tmp_path / "q.json")

    def no(*a):
        return code, b'{"reject_reason":"key_unknown","next":"register","message":"limit"}'
    a = stamper(store=JsonFileStampStore(q), mode="background", post=no)
    f = a.submit(wire(1))
    stamper(store=JsonFileStampStore(q), post=no).flush(force=True)
    a.flush()
    out = f.result(5)
    assert out.status == status
    if code == 422:
        assert (out.reason, out.http_status, out.next) == ("key_unknown", 422, "register")
    assert a.stats()["dropped"] == 0  # counted where it was sent


def test_submit_does_not_call_a_stamp_refused_because_its_own_key_is(tmp_path):
    q = str(tmp_path / "q.json")
    a = stamper(store=JsonFileStampStore(q), mode="background", post=lambda *x: (401, b'{"error":"invalid key"}'))
    f = a.submit(wire(1))
    stamper(store=JsonFileStampStore(q), post=ok).flush(force=True)
    a.flush()
    assert (f.result(5).status, f.result(5).reason) == ("pending", "already_sent")


def test_flush_from_a_callback_counts_what_the_callback_queued():
    s = stamper(mode="background", post=ok)
    said = []

    def cb(i, r):
        if not said:
            s.stamp(wire(2))
            s.stamp(wire(3))
            said.append((s.flush(), len(s.pending())))
    s.on_receipt = cb
    s.stamp(wire(1))
    s.flush()
    assert said == [(3, 3)]


HANDLER = """
import os, signal, sys, threading, time
from vernot.stamp import JsonFileStampStore, Stamper


hit = []


class Store(JsonFileStampStore):
    def save(self, items):
        if not hit:
            hit.append(1)
            if sys.argv[2] == "flush while another thread's run waits":
                threading.Thread(target=lambda: s.flush(), daemon=True).start()
                time.sleep(0.3)
            os.kill(os.getpid(), signal.SIGUSR1)  # the signal lands while the queue is being saved
        super().save(items)


def down(*a):
    raise ConnectionError("down")


s = Stamper("http://x", "k", blind=False, store=Store(sys.argv[1]), post=down, base_delay_s=100)
calls = {"pending": lambda: len(s.pending()), "stats": lambda: s.stats()["pending"], "flush": lambda: s.flush(force=True)}
signal.signal(signal.SIGUSR1, lambda *a: print("handled", calls[sys.argv[2].split()[0]](), flush=True))
print(s.stamp(b"one").status, flush=True)
signal.signal(signal.SIGUSR1, signal.SIG_IGN)
print(len(s.pending()), flush=True)
os._exit(0)
"""


@pytest.mark.skipif(not hasattr(signal, "SIGUSR1"), reason="needs POSIX signals")
@pytest.mark.parametrize("call", ["pending", "stats", "flush", "flush while another thread's run waits"])
def test_a_signal_handler_can_use_the_stamper_it_interrupted(tmp_path, call):
    r = subprocess.run([sys.executable, "-c", HANDLER, str(tmp_path / "q.json"), call], capture_output=True, text=True, timeout=10)
    assert r.stdout.split("\n")[:3] == ["handled 0", "pending", "1"], r.stderr


STORM = """
import signal, time
from vernot.stamp import Stamper
s = Stamper("http://x", "k", blind=False, post=lambda *a: (200, b"{}"))
signal.signal(signal.SIGALRM, lambda *a: s._wake.set())
signal.setitimer(signal.ITIMER_REAL, 0.0002, 0.0002)
end = time.monotonic() + 1
while time.monotonic() < end:
    s._wake.set()
    s._wake.clear()
signal.setitimer(signal.ITIMER_REAL, 0)
print("fine")
"""


@pytest.mark.skipif(not hasattr(signal, "setitimer"), reason="needs POSIX timers")
def test_a_signal_handler_can_wake_the_worker_while_it_is_being_woken():
    r = subprocess.run([sys.executable, "-c", STORM], capture_output=True, text=True, timeout=10)
    assert r.stdout == "fine\n", r.stderr


def test_a_new_trail_leaves_one_that_was_killed_before_its_first_stamp_settled(tmp_path):
    p = str(tmp_path / "t.jsonl")
    code = ("import os, sys, time\nfrom vernot import create_identity, public_record, Vernot\nfrom vernot.stamp import Stamper\nfrom vernot.trail import Trail\n"
            "me = create_identity(seed=b'\\1' * 32)\n"
            "t = Trail(Vernot(me, [public_record(me)]), path=sys.argv[1], stamper=Stamper('http://x', 'k', signer_public_key=me.public_key, post=lambda *a: time.sleep(60)), stop_check=False)\n"
            "t.call('a', 'pay', {'n': 1})\nos._exit(9)\n")
    assert subprocess.run([sys.executable, "-c", code, p], timeout=20).returncode == 9
    t = Trail(V, path=p)
    t.call("b", "pay", {"n": 2})
    assert os.path.basename(t.path) == "t~2.jsonl"
    assert [len(load_trail(x)) for x in (p, t.path)] == [1, 1]
