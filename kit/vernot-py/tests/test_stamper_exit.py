"""A short program that ends on its own must not leave its queued stamps unsent. Each case runs in a real process."""
import json
import os
import signal
import subprocess
import sys
import threading
import time
import weakref
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

SCRIPT = """
import atexit, sys
got = []
atexit.register(lambda: print("receipts", len(got)))  # registered first, so it runs last
from vernot.stamp import Stamper
s = Stamper(sys.argv[1], "k", mode="background", blind=False, on_receipt=lambda i, r: got.append(i))
s.stamp(b"\\x09\\x01"); s.stamp(b"\\x09\\x02")
"""


@pytest.fixture
def server(request):
    class H(BaseHTTPRequestHandler):
        def do_POST(self):
            self.rfile.read(int(self.headers["content-length"]))
            time.sleep(0.03)
            body = json.dumps({"stamped": True, "receipt": {"n": 1}} if request.param == 200 else {}).encode()
            self.send_response(request.param)
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    s = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{s.server_port}"
    s.shutdown()


def run(url, extra=""):
    p = subprocess.run([sys.executable, "-c", SCRIPT + extra, url], capture_output=True, text=True, timeout=30)
    assert p.returncode == 0 and p.stderr == "", p.stderr
    return p.stdout.strip()


@pytest.mark.parametrize("server", [200], indirect=True)
def test_queued_stamps_are_sent_before_the_program_ends(server):
    for _ in range(3):
        assert run(server) == "receipts 2"
    assert run(server, "s.close()") == "receipts 2"


@pytest.mark.parametrize("server", [503], indirect=True)
def test_a_service_that_is_down_does_not_hold_the_program(server):
    t = time.time()
    assert run(server) == "receipts 0"
    assert time.time() - t < 10


def test_a_service_that_never_answers_costs_one_timeout_not_two():
    code = """
import time
from vernot.stamp import Stamper
def post(url, headers, body, timeout):
    time.sleep(2)
    raise TimeoutError
s = Stamper("http://x", "k", mode="background", blind=False, post=post)
s.stamp(b"\\x09\\x01"); s.stamp(b"\\x09\\x02")
time.sleep(0.2)
"""
    t = time.time()
    subprocess.run([sys.executable, "-c", code], check=True, timeout=30)
    assert time.time() - t < 3.5


def test_a_stamp_made_by_a_later_exit_handler_is_sent():
    code = """
import atexit
got = []
atexit.register(lambda: print("receipts", len(got)))
atexit.register(lambda: s.stamp(b"\\x09\\x03"))  # runs after the Stamper's own hook
from vernot.stamp import Stamper
s = Stamper("http://x", "k", mode="background", blind=False, on_receipt=lambda i, r: got.append(i),
            post=lambda *a: (200, b'{"stamped": true, "receipt": {"n": 1}}'))
s.stamp(b"\\x09\\x01")
"""
    p = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=30)
    assert (p.stdout.strip(), p.stderr) == ("receipts 2", "")


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs os.fork")
@pytest.mark.parametrize("child_stamps", [False, True])
def test_a_forked_child_ends_and_sends_its_own_stamps(child_stamps):
    code = """
import os, sys, time, warnings
warnings.simplefilter("ignore")
from vernot.stamp import Stamper
def post(url, headers, body, timeout):
    if os.getpid() == parent:
        time.sleep(1)
    elif body == b"\\x09\\x02":
        os.write(1, b"child sent\\n")
    return 200, b'{"stamped": true, "receipt": {"n": 1}}'
parent = os.getpid()
s = Stamper("http://x", "k", mode="background", blind=False, post=post)
s.stamp(b"\\x09\\x01")
time.sleep(0.2)  # the worker is now sending, and holds the flush lock
pid = os.fork()
if pid == 0:
    if CHILD: s.stamp(b"\\x09\\x02")
else:
    end = time.time() + 5
    while time.time() < end:
        done, status = os.waitpid(pid, os.WNOHANG)
        if done:
            break
        time.sleep(0.05)
    else:
        os.kill(pid, 9)
        os.write(1, b"child hung\\n")
""".replace("CHILD", str(child_stamps))
    p = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=30)
    assert p.stdout == ("child sent\n" if child_stamps else ""), p.stderr


def printed(code):
    p = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=20)
    assert p.stderr == ""
    return p.stdout.split()


SETUP = """
import atexit, os, signal, threading, time
from vernot.stamp import Stamper
sent = []
def post(url, headers, body, timeout):
    time.sleep(DELAY); sent.append(body[1]); os.write(1, b"%d\\n" % body[1])
    return 200, b'{"stamped": true, "receipt": {"n": 1}}'
def make(**kw):
    return Stamper("http://x", "k", mode="background", blind=False, **{"post": post, **kw})
"""


@pytest.mark.parametrize("wait", [0, 0.5])
def test_a_callback_that_stamps_during_exit_does_not_hang(wait):
    assert printed(SETUP.replace("DELAY", "0.3") + f"""
s = make(on_receipt=lambda i, r: len(sent) == 1 and s.stamp(b"\x09\x02"))
s.stamp(b"\x09\x01"); time.sleep({wait} / 2)
""") == ["1", "2"]


def test_the_first_stamp_can_come_from_an_exit_handler():
    assert printed(SETUP.replace("DELAY", "0.05") + """
s = make()
atexit.register(lambda: s.stamp(b"\x09\x01"))
""") == ["1"]


def test_a_stamp_made_after_the_service_came_back_is_sent():
    assert printed(SETUP.replace("DELAY", "0") + """
calls = []
def flaky(*a):
    calls.append(1)
    return (503, b"") if len(calls) == 1 else post(*a)
s = make(post=flaky, base_delay_s=60)
s.stamp(b"\x09\x01"); time.sleep(0.3)
s.stamp(b"\x09\x02")
""") == ["2"]


@pytest.mark.skipif(not hasattr(signal, "SIGALRM"), reason="needs SIGALRM")
def test_a_signal_handler_that_closes_during_the_exit_send_does_not_hang():
    out = printed(SETUP.replace("DELAY", "1") + """
s = make()
def stop(*a):
    s.close(0.5); os.write(1, b"closed\\n"); os._exit(0)
signal.signal(signal.SIGALRM, stop)
s._start_retries = lambda: None  # so the exit hook does the sending, on the main thread
signal.setitimer(signal.ITIMER_REAL, 0.5)
s.stamp(b"\x09\x01")
""")
    assert out[-1] == "closed"


def test_an_ephemeral_stamper_keeps_its_time_limit_at_exit():
    code = SETUP.replace("DELAY", "0.2") + """
from vernot import ephemeral_stamper
e = ephemeral_stamper("http://x", "k", blind=False, post=post, timeout_s=1)
e.stamper._exit_flush = lambda: os.write(1, b"hook\\n")
e.stamper.stamp(b"\x09\x01")
"""
    assert printed(code)[0] == "1"  # dispose() ran first, and closed the Stamper


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs os.fork")
def test_two_threads_can_stamp_first_in_a_forked_child():
    assert sorted(printed("import warnings; warnings.simplefilter('ignore')" + SETUP.replace("DELAY", "0.3") + """
s = make()
s.stamp(b"\x09\x01"); time.sleep(0.1)
pid = os.fork()
if pid == 0:
    fs = []
    ts = [threading.Thread(target=lambda n=n: fs.append(s.submit(bytes([9, n])))) for n in (2, 3)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert [f.result(5).status for f in fs] == ["stamped"] * 2
    os._exit(0)
os.waitpid(pid, 0)
"""))[-2:] == ["2", "3"]


@pytest.mark.parametrize("refuse", [False, True])  # some Python versions start no thread at exit
def test_an_exit_handler_can_wait_for_its_receipt(refuse):
    assert printed(SETUP.replace("DELAY", "0.05") + f"""
def no_thread(self):
    raise RuntimeError("can't create new thread at interpreter shutdown")
if {refuse}: threading.Thread.start = no_thread
""" + """
s = make()
atexit.register(lambda: os.write(1, s.submit(b"\\x09\\x01").result(5).status.encode()))
""") == ["1", "stamped"]


def test_stamps_made_at_exit_cost_one_timeout_when_the_service_is_hung():
    assert printed(SETUP.replace("DELAY", "0") + """
def hung(*a):
    os.write(1, b"call\\n"); raise TimeoutError
def late():
    print([s.submit(bytes([9, n])).result(5).status for n in (1, 2, 3)] == ["pending"] * 3)
atexit.register(late)
s = make(post=hung)
""") == ["call", "True"]


def test_a_closed_stamper_leaves_no_exit_hook_behind():
    from vernot.stamp import Stamper
    s = Stamper("http://x", "k", mode="background", blind=False)
    hook = weakref.ref(s._at_exit)
    s.close(0)
    del s
    assert hook() is None
