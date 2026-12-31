# SPDX-License-Identifier: Apache-2.0
"""A connection that goes silent, a longer outage, and an agent killed in the middle of one."""
import base64
import hashlib
import logging
import os
import signal
import socket
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from vernot import Stamper
from vernot.stamp import JsonFileStampStore, MemoryStampStore, QueuedStamp, queue_stamp


def W(n):
    return bytes([0x11, n, n + 1, n + 2])


def until(ok, s=5.0):
    end = time.time() + s
    while not ok() and time.time() < end:
        time.sleep(0.01)
    return ok()


@pytest.fixture
def cloud():
    """A server whose connections can go silent: they stay open and nothing comes back."""
    class Cloud(ThreadingHTTPServer):
        silent, daemon_threads, got, late = False, True, [], []
        url = property(lambda self: f"http://127.0.0.1:{self.server_port}")

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            if self.server.silent:
                time.sleep(30)
                return
            self.server.got.append(body)
            self.server.late.append(self.headers.get("Vernot-Late"))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"stamped": true, "receipt": {"n": 1}}')

        def log_message(self, *a):
            pass

    s = Cloud(("127.0.0.1", 0), Handler)
    s.got, s.late = [], []
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield s
    s.shutdown()


def test_an_outage_costs_one_timeout_is_told_once_each_way_and_all_goes_out_when_it_ends(cloud):
    said, skew = [], [0.0]
    st = Stamper(cloud.url, "k", blind=False, timeout_s=0.3, base_delay_s=0.2, max_delay_s=60, random=lambda: 1.0,
                 now=lambda: time.time() + skew[0], on_connection=said.append)
    assert st.stamp(W(1)).status == "stamped"
    assert st.connection.state == "up"
    cloud.silent = True
    out = st.stamp(W(2))
    assert (out.status, out.reason) == ("pending", "timeout")
    t = time.time()
    assert {st.stamp(W(n)).status for n in range(3, 9)} == {"pending"}
    assert time.time() - t < 0.2
    assert (st.connection.state, st.connection.reason) == ("down", "timeout")
    skew[0] = 90.0
    cloud.silent = False
    assert until(lambda: st.stats()["pending"] == 0)
    assert st.stats() == {"stamped": 8, "dropped": 0, "pending": 0}
    assert sorted(cloud.got) == [W(n) for n in range(1, 9)]
    assert [c.state for c in said] == ["down", "up"] and said[1].down_s >= 90
    assert cloud.late[0] is None and all(x.endswith(";timeout") and int(x.split(";")[0]) >= 89 for x in cloud.late[1:])
    st.close()


def test_a_host_that_never_answers_the_connection_attempt_is_a_timeout_too():
    with socket.socket() as s:  # takes the connection, then says nothing: no TLS hello
        s.bind(("127.0.0.1", 0))
        s.listen()
        st = Stamper(f"https://127.0.0.1:{s.getsockname()[1]}", "k", blind=False, timeout_s=0.3, base_delay_s=60, on_connection=lambda c: None)
        t = time.time()
        assert st.stamp(W(1)).reason == "timeout"
        assert time.time() - t < 1.5


def test_it_is_logged_when_nobody_listens_without_the_key(cloud, caplog):
    st = Stamper(cloud.url, "secret-key", blind=False, timeout_s=0.2, base_delay_s=0.05)
    cloud.silent = True
    with caplog.at_level(logging.WARNING, "vernot"):
        st.stamp(W(1))
        cloud.silent = False
        assert until(lambda: st.stats()["pending"] == 0)
        assert until(lambda: len(caplog.messages) == 2)
    assert "no answer from" in caplog.messages[0] and "in memory" in caplog.messages[0]
    assert "answers again after" in caplog.messages[1]
    assert "secret-key" not in caplog.text
    st.close()


@pytest.mark.skipif(os.name == "nt", reason="SIGKILL")
def test_a_killed_agent_loses_no_stamp_and_the_next_one_sends_them_on_its_own(cloud, tmp_path):
    path, cloud.silent = str(tmp_path / "stamps.json"), True
    p = subprocess.Popen([sys.executable, "-c", f"""
import time
from vernot.stamp import JsonFileStampStore, Stamper
s = Stamper({cloud.url!r}, "k", blind=False, timeout_s=1.5, store=JsonFileStampStore({path!r}))
for n in range(1, 5):
    s.stamp(bytes([0x11, n, n + 1, n + 2]))
print("ready", flush=True)
time.sleep(60)
"""], stdout=subprocess.PIPE)
    try:
        assert until(lambda: os.path.exists(path) and len(JsonFileStampStore(path).load()) == 1)  # saved during its first call
        assert os.stat(path).st_mode & 0o007 == 0
        p.stdout.readline()
    finally:
        p.send_signal(signal.SIGKILL)
        p.wait()
    cloud.silent = False
    st = Stamper(cloud.url, "k", blind=False, store=JsonFileStampStore(path))  # no start(), no stamp()
    assert until(lambda: st.stats()["pending"] == 0)
    assert sorted(cloud.got) == [W(n) for n in range(1, 5)]
    assert st.stamp(W(9)).status == "stamped" and JsonFileStampStore(path).load() == []
    st.close()


class Kept(MemoryStampStore):
    """A durable store in memory."""
    durable, loads = True, 0

    def load(self):
        self.loads += 1
        return super().load()


def old(n, due_in):
    return QueuedStamp(str(n) * 64, base64.b64encode(W(n)).decode(), time.time() - 60 + n, 5, time.time() + due_in, "timeout")


def test_stamps_not_due_yet_go_too_when_the_service_comes_back_in_the_middle_of_a_run(cloud):
    store, cloud.silent = MemoryStampStore(), True
    st = Stamper(cloud.url, "k", blind=False, timeout_s=0.2, base_delay_s=60, store=store, on_connection=lambda c: None)
    st.stamp(W(5))
    cloud.silent = False
    with st._store_lock():
        store.save([old(1, 240), old(2, -1)])  # the oldest waits longest
    st._wake.set()
    assert until(lambda: st.stats()["pending"] == 0)
    st.close()


def test_the_queue_does_not_spin_while_a_first_call_is_slow(cloud):
    store, cloud.silent = Kept(), True
    st = Stamper(cloud.url, "k", blind=False, timeout_s=0.6, base_delay_s=0.05, max_delay_s=0.1, store=store, on_connection=lambda c: None)
    threading.Thread(target=st.stamp, args=(W(3),), daemon=True).start()
    assert until(lambda: st.stats()["pending"] == 1)
    st._start_retries()  # as another stamp would
    time.sleep(0.4)
    assert store.loads < 30
    cloud.silent = False
    assert until(lambda: st.stats()["pending"] == 0)
    st.close()


def test_a_stamp_the_caller_got_the_receipt_for_is_not_sent_again_by_a_run_that_started_before():
    gate, sent, told = threading.Event(), [], []

    def post(url, headers, body, timeout):
        sent.append(body[1])
        gate.wait(5) if body[1] == 1 else time.sleep(0.1)
        return 200, b'{"stamped": true, "receipt": {}}'

    store = Kept()
    st = Stamper("https://api.test", "k", blind=False, store=store, post=post, on_receipt=lambda i, r: told.append(i))
    store.save([old(1, 100)])
    out = []
    a = threading.Thread(target=lambda: out.append(st.stamp(W(3)).status))
    a.start()
    assert until(lambda: 3 in sent)
    b = threading.Thread(target=lambda: st.flush(force=True))
    b.start()
    a.join(5)
    gate.set()
    b.join(5)
    assert out == ["stamped"] and sent == [3, 1] and len(told) == 1
    assert st.stats()["stamped"] == 2
    st.close()


def test_a_caller_that_needs_the_receipt_asks_again_at_once_after_a_dropped_call():
    drop, n = [True], []

    def post(url, headers, body, timeout):
        n.append(1)
        if drop:
            drop.pop()
            raise TimeoutError()
        return 200, b'{"stamped": true, "receipt": {}}'

    st = Stamper("https://api.test", "k", blind=False, base_delay_s=60, post=post, on_connection=lambda c: None)
    assert queue_stamp(st, W(1), even_if_down=True)().status == "pending"
    assert st.stamp(W(2)).status == "pending" and len(n) == 1
    assert queue_stamp(st, W(3), even_if_down=True)().status == "stamped"
    st.close()


def test_a_store_that_fails_after_the_answer_does_not_cost_the_caller_the_receipt():
    class Shaky(Kept):
        saves = 0

        def save(self, items):
            self.saves += 1
            if self.saves == self.bad:
                raise OSError("lost the store")
            super().save(items)

    for bad in (1, 2):  # before the call, and after it
        store = Shaky()
        store.bad = bad
        st = Stamper("https://api.test", "k", blind=False, store=store, post=lambda *a: (200, b'{"stamped": true, "receipt": {}}'))
        assert st.stamp(W(1)).status == "stamped"
        assert st.stats()["stamped"] == 1
        st.close()


@pytest.mark.skipif(not hasattr(os, "fork"), reason="fork")
def test_a_forked_child_does_not_leave_out_a_stamp_the_parent_was_sending():
    st = Stamper("https://api.test", "k", blind=False, post=lambda *a: (200, b'{"stamped": true, "receipt": {}}'))
    st._calling.add("a")
    st._answered.add("b")
    st._after_fork()
    assert not st._calling and not st._answered
    st.close()


def test_what_waited_goes_once_a_stamp_is_taken_not_at_the_first_error_page():
    step, calls = ["none"], []

    def post(url, headers, body, timeout):
        calls.append(1)
        if step[0] == "none":
            raise ConnectionResetError("reset")
        return (503, b"{}") if step[0] == "busy" else (200, b'{"stamped": true, "receipt": {}}')

    store = MemoryStampStore()
    st = Stamper("https://api.test", "k", blind=False, base_delay_s=60, store=store, post=post, on_connection=lambda c: None)
    st.stamp(W(5))
    step[0] = "busy"
    with st._store_lock():
        store.save([old(1, 240), old(2, 240), old(3, 240)])
    st.stamp(W(6), even_if_down=True)
    assert st.connection.state == "up"
    calls.clear()
    time.sleep(0.15)
    assert not calls
    step[0] = "ok"
    assert st.stamp(W(7)).status == "stamped"
    assert until(lambda: st.stats()["pending"] == 0)
    st.close()


def stub(answer, **kw):
    """A Stamper whose calls get `answer(headers)`: (status, body), or an error it raises."""
    st = Stamper("https://api.test", "k", blind=False, base_delay_s=60, **kw)
    st._post_api = lambda path, headers, body, timeout, only=None: answer(headers)
    return st


def waiting(n, attempts=5, due_in=240.0):
    return QueuedStamp(str(n) * 64, base64.b64encode(W(n)).decode(), time.time() - 60, attempts, time.time() + due_in, "timeout")


def test_a_proxy_that_refuses_everyone_does_not_make_it_send_and_lose_every_stamp_that_waits():
    step = ["none"]

    def answer(h):
        if step[0] == "none":
            raise OSError("offline")
        return 403, b"{}"
    store = MemoryStampStore()
    st = stub(answer, store=store, on_connection=lambda c: None, on_error=lambda i, r: None)
    st.stamp(W(5))
    store.save([waiting(1), waiting(2), waiting(3)])
    step[0] = "proxy"
    assert st.stamp(W(6), even_if_down=True).status == "rejected"
    time.sleep(0.1)
    assert st.stats()["pending"] == 3


def test_stamps_an_earlier_process_queued_without_trying_survive_a_restart_with_a_wrong_key():
    store = Kept()
    store.save([waiting(1, 0, -1), waiting(2, 0, -1)])
    st = stub(lambda h: (401, b'{"error": "invalid_api_key"}'), store=store)
    assert st.flush(force=True) == 2
    assert st.stats()["dropped"] == 0
    assert stub(lambda h: (200, b'{"stamped": true, "receipt": {}}'), store=store).flush(force=True) == 0


def test_a_proxys_own_page_after_a_restart_keeps_what_waits_on_disk_and_counts_as_the_network():
    for code in (403, 404, 407):
        blocked, late, errors, store = [True], [], [], Kept()

        def answer(h, code=code, blocked=blocked, late=late):
            if blocked[0]:
                return code, b"<html>Blocked</html>"
            late.append(h.get("Vernot-Late"))
            return 200, b'{"stamped": true, "receipt": {}}'
        store.save([QueuedStamp(**{**vars(waiting(1, 0, -1)), "id": hashlib.sha256(W(1)).hexdigest(), "queued_at": time.time() - 60})])
        st = stub(answer, store=store, on_error=lambda i, r, errors=errors: errors.append(r))
        assert st.flush(force=True) == 1
        out = st.stamp(W(1))
        assert (out.status, out.reason) == ("pending", f"http {code}, not an answer from VERNOT")
        blocked[0] = False
        assert st.flush(force=True) == 0
        assert errors == [] and len(late) == 1 and late[0].startswith("6") and late[0].endswith(";network")


def test_one_connection_reset_costs_one_stamp_its_answer():
    n = []

    def answer(h):
        n.append(1)
        if len(n) == 1:
            raise ConnectionResetError("reset")
        return 200, b'{"stamped": true, "receipt": {}}'
    st = stub(answer, on_connection=lambda c: None)
    assert st.stamp(W(1)).status == "pending"
    assert st.stamp(W(2)).status == "stamped"
    st.close(timeout_s=0)


def test_a_caller_told_pending_hears_of_it_when_the_same_message_is_answered_in_another_call():
    for code, body, status in ((200, b'{"stamped": true, "receipt": {}}', "stamped"), (422, b'{"stamped": false, "reject_reason": "stale"}', "rejected")):
        blocked, told = [True], []

        def answer(h, blocked=blocked, code=code, body=body):
            if blocked[0]:
                raise OSError("offline")
            return code, body
        st = stub(answer, store=Kept(), on_connection=lambda c: None, on_receipt=lambda i, r, told=told: told.append(i),
                  on_rejected=lambda i, r, told=told: told.append(i), on_error=lambda i, r: None)
        first = st.stamp(W(1))
        blocked[0] = False
        assert first.status == "pending" and st.stamp(W(1)).status == status
        assert until(lambda: told and st.stats()["pending"] == 0)
        assert told == [first.id]


def test_a_proxys_page_does_not_mean_that_the_service_answers_again():
    step, said = [None], []

    def answer(h):
        if step[0] is None:
            raise OSError("offline")
        return step[0]
    st = stub(answer, store=Kept(), on_connection=lambda c: said.append(c.state))
    st.stamp(W(1))
    step[0] = (403, b"<html>Log in</html>")
    st.flush(force=True)
    assert said == ["down"] and st.connection.state == "down"
    step[0] = (200, b'{"stamped": true, "receipt": {}}')
    st.flush(force=True)
    assert said == ["down", "up"]


def test_stamps_that_all_go_well_leave_nothing_behind_in_memory():
    st = stub(lambda h: (200, b'{"stamped": true, "receipt": {}}'), store=Kept())
    for i in range(1, 51):
        st.stamp(W(i))
    assert [k for k, v in vars(st).items() if isinstance(v, (set, dict, list)) and len(v) >= 50] == []


def test_a_refusal_on_another_thread_does_not_end_a_stamp_a_proxy_blocked():
    st = stub(lambda h: (200, b'{"stamped": true, "receipt": {}}'))
    st.stamp(W(1))
    real = st._send_once

    def send(wire, *a, **k):
        out = real(wire, *a, **k)
        if wire == W(2):  # another thread's stamp is refused before this one is looked at
            st._post_api = lambda *a, **k: (400, b'{"error": "bad_request"}')
            t = threading.Thread(target=st.stamp, args=(W(3),))
            t.start()
            t.join()
        return out
    st._send_once = send
    st._post_api = lambda *a, **k: (403, b"<html>Blocked</html>")
    assert st.stamp(W(2)).status == "pending"
    st.close(timeout_s=0)


def test_stamping_a_message_again_while_it_waits_on_disk_keeps_its_reference_and_a_refused_key_does_not_remove_it():
    step, refs = ["none"], []

    def answer(h):
        if step[0] == "none":
            raise OSError("offline")
        if step[0] == "key":
            return 401, b'{"error": "invalid_api_key"}'
        refs.append(h.get("Vernot-Reference"))
        return 200, b'{"stamped": true, "receipt": {}}'
    st = stub(answer, store=Kept(), on_connection=lambda c: None)
    st.stamp(W(1), reference="order 7")
    step[0] = "key"
    out = st.stamp(W(1), even_if_down=True)
    assert (out.status, out.reason) == ("pending", "invalid_api_key")
    step[0] = "ok"
    assert st.stamp(W(1), even_if_down=True).status == "stamped"
    assert refs == ["order 7"] and st.stats()["pending"] == 0


def test_a_reference_given_while_the_message_is_on_its_first_call_still_arrives():
    refs, store = [], Kept()

    def answer(h):
        refs.append(h.get("Vernot-Reference"))
        if len(refs) == 1:
            store.save([QueuedStamp(**{**vars(x), "reference": "order 8"}) for x in store.load()])  # from another process
        return 200, b'{"stamped": true, "receipt": {}}'
    st = stub(answer, store=store)
    assert st.stamp(W(1)).status == "stamped"
    assert until(lambda: len(refs) == 2 and st.stats()["pending"] == 0)
    assert refs == [None, "order 8"] and st.stats()["stamped"] == 1


def test_so_does_one_given_while_a_queue_run_holds_an_older_copy():
    refs, store, first, held = [], Kept(), threading.Event(), threading.Event()

    def post(path, headers, body, timeout, only=None):
        if body == W(3):
            held.wait(5)  # the run waits on this one
        else:
            refs.append(headers.get("Vernot-Reference"))
            if len(refs) == 1:
                first.wait(5)
        return 200, b'{"stamped": true, "receipt": {}}'
    st = stub(None, store=store)
    st._post_api = post
    store.save([waiting(3, due_in=-1)])
    call = threading.Thread(target=st.stamp, args=(W(1),))
    call.start()
    assert until(lambda: len(refs) == 1)
    run = threading.Thread(target=st.flush, kwargs={"force": True})
    run.start()
    time.sleep(0.1)
    store.save([x if x.id[0] == "3" and x.id == "3" * 64 else QueuedStamp(**{**vars(x), "reference": "order 8"}) for x in store.load()])
    first.set()
    call.join(5)
    held.set()
    run.join(5)
    assert until(lambda: "order 8" in refs and st.stats()["pending"] == 0)
    assert st.stats()["stamped"] == 2


def test_and_it_leaves_no_mark_that_hides_a_later_receipt():
    up, calls, got, store = [True], [], [], Kept()

    def answer(h):
        calls.append(1)
        if not up[0]:
            raise OSError("offline")
        if len(calls) == 1:
            store.save([QueuedStamp(**{**vars(x), "reference": "order 8"}) for x in store.load()])
        return 200, b'{"stamped": true, "receipt": {}}'
    st = stub(answer, store=store, on_connection=lambda c: None, on_receipt=lambda i, r: got.append(i))
    st._start_retries = lambda: None  # the run comes later than the calls below
    st.stamp(W(1))
    st.stamp(W(1))
    up[0] = False
    assert st.stamp(W(1)).status == "pending"
    up[0] = True
    assert st.flush(force=True) == 0
    assert len(got) == 1


def test_nor_from_a_caller_who_stamps_it_again_and_gets_no_answer():
    up, calls, got, store = [True], [], [], Kept()

    def answer(h):
        calls.append(1)
        if not up[0]:
            raise OSError("offline")
        if len(calls) == 1:
            store.save([QueuedStamp(**{**vars(x), "reference": "order 8"}) for x in store.load()])
        return 200, b'{"stamped": true, "receipt": {}}'
    st = stub(answer, store=store, on_connection=lambda c: None, on_receipt=lambda i, r: got.append(i))
    st._start_retries = lambda: None  # the run comes later than the calls below
    st.stamp(W(1))
    up[0] = False
    assert st.stamp(W(1)).status == "pending"
    up[0] = True
    assert st.flush(force=True) == 0
    assert len(got) == 1


def test_a_wrong_api_key_ends_only_the_stamps_this_process_queued():
    store, errors = Kept(), []
    st = stub(lambda h: (401, b'{"error": "invalid_api_key"}'), store=store, on_error=lambda i, r: errors.append(r))
    assert st.flush(force=True) == 0
    store.save([waiting(1, 0, -1)])  # from a process with a good key
    assert st.flush(force=True) == 1 and errors == []
    own = stub(lambda h: (401, b'{"error": "invalid_api_key"}'), store=Kept(), mode="background", on_error=lambda i, r: errors.append(r))
    own.stamp(W(2))
    assert until(lambda: errors == ["invalid_api_key"] and own.stats()["pending"] == 0)


def test_it_notices_an_outage_after_the_clock_was_put_back():
    now, up, said = [1e9], [True], []

    def answer(h):
        if not up[0]:
            raise OSError("offline")
        return 200, b'{"stamped": true, "receipt": {}}'
    st = stub(answer, on_connection=lambda c: said.append(c.state))
    st._now = lambda: now[0]
    st.stamp(W(1))
    now[0] -= 3600
    up[0] = False
    st.stamp(W(2))
    assert said == ["down"]
    st.close(timeout_s=0)


def test_a_store_that_fails_or_cannot_be_read_at_the_start_does_not_stop_the_app(monkeypatch):
    class Late(Kept):
        how = "fine"

        def load(self):
            if self.how == "raises":
                raise OSError("db down")
            self._unread = self.how == "unread"
            return [] if self._unread else super().load()

        def save(self, items):
            if self.how == "fine":  # as on disk: what could not be read is not replaced
                super().save(items)

    for how in ("raises", "unread"):
        store, sent = Late(), []
        store.save([waiting(1, 1, -1)])
        store.how = how
        # Stampers of earlier tests still retry in this process: count only this one's.
        monkeypatch.setattr(Stamper, "_post_api", lambda self, *a, sent=sent, mine=store, **k: (self.store is mine and sent.append(1), (200, b'{"stamped": true, "receipt": {}}'))[1])
        st = Stamper("https://api.test", "k", blind=False, base_delay_s=0.01, max_delay_s=0.05, store=store)
        time.sleep(0.02)
        assert sent == []
        store.how = "fine"
        assert until(lambda: sent == [1])
        st.close(timeout_s=0)


def test_it_asks_again_after_a_timeout_when_the_clock_was_put_back_meanwhile():
    now, up = [1e9], [False]

    def answer(h):
        if not up[0]:
            raise TimeoutError()
        return 200, b'{"stamped": true, "receipt": {}}'
    st = stub(answer, on_connection=lambda c: None)
    st._now = lambda: now[0]
    st.stamp(W(1))
    now[0] -= 3600
    up[0] = True
    assert st.stamp(W(2)).status == "stamped"
    st.close(timeout_s=0)


def test_a_forked_child_sends_what_the_last_process_left(monkeypatch):
    sent = []
    monkeypatch.setattr(Stamper, "_post_api", lambda self, path, headers, body, *a, **k: (sent.append(body), (200, b'{"stamped": true, "receipt": {}}'))[1])
    store = Kept()
    store.save([waiting(1, 1, 0.2)])
    st = Stamper("https://api.test", "k", blind=False, base_delay_s=0.01, store=store)
    st._closed = True  # ends the parent's worker, which a fork does not copy
    st._wake.set()
    st._worker.join(2)
    st._after_fork()
    st._closed = False
    assert st.stamp(W(2)).status == "stamped"
    assert until(lambda: W(1) in sent and st.stats()["pending"] == 0)
    st.close(timeout_s=0)


def test_the_store_is_read_under_its_lock_from_the_start():
    held = []

    class Locked(Kept):
        inside = False

        @contextmanager
        def locked(self):
            self.inside = True
            try:
                yield
            finally:
                self.inside = False

        def load(self):
            held.append(self.inside)
            return super().load()
    Stamper("https://api.test", "k", blind=False, store=Locked())
    assert held == [True]


def test_what_to_do_about_a_refusal_is_not_another_threads():
    st = stub(lambda h: (422, b'{"stamped": false, "reject_reason": "key_unknown", "next": "register the key"}'), on_error=lambda i, r: None)
    real = st._send_once

    def send(wire, *a, **k):
        out = real(wire, *a, **k)
        if wire == W(1):  # another thread's stamp is refused before this one is looked at
            st._post_api = lambda *a, **k: (422, b'{"stamped": false, "reject_reason": "stale"}')
            t = threading.Thread(target=st.stamp, args=(W(2),))
            t.start()
            t.join()
        return out
    st._send_once = send
    assert st.stamp(W(1)).next == "register the key"


def test_it_asks_for_a_stamp_made_after_close_as_nothing_would_send_it_later():
    up = [False]

    def answer(h):
        if not up[0]:
            raise TimeoutError()
        return 200, b'{"stamped": true, "receipt": {}}'
    st = stub(answer, on_connection=lambda c: None)
    st.stamp(W(1))
    st.close(timeout_s=0)
    up[0] = True
    assert st.stamp(W(2)).status == "stamped"


def test_an_entry_without_an_error_text_does_not_block_the_queue():
    store = Kept()
    store.save([QueuedStamp(**{**vars(waiting(1, 1, -1)), "last_error": None}), waiting(2, 1, -1)])
    assert stub(lambda h: (200, b'{"stamped": true, "receipt": {}}'), store=store).flush(force=True) == 0
