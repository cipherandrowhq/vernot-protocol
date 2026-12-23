# SPDX-License-Identifier: Apache-2.0
"""A stamp whose answer is cut off halfway is sent again: it never raises, and it is never taken for a refusal."""
import json
import socket
import threading
import time

import pytest

from vernot import Stamper

GOOD = json.dumps({"stamped": True, "receipt": {"n": 1}}).encode()
LOGIN_PAGE = b"<h1>Sign in to the wifi</h1>"


def http(body, status="200 OK", length=None):
    return b"HTTP/1.1 %s\r\ncontent-length: %d\r\nconnection: close\r\n\r\n" % (status.encode(), length or len(body)) + body


@pytest.fixture
def server():
    """Answers each connection with the next raw reply; the last one repeats."""
    sock, replies = socket.create_server(("127.0.0.1", 0)), []

    def run():
        while True:
            try:
                c, _ = sock.accept()
            except OSError:
                return
            with c:
                got = b""
                while b"\r\n\r\n" not in got or not got.endswith(b"wire"):
                    got += c.recv(65536)
                c.sendall(replies.pop(0) if len(replies) > 1 else replies[0])

    threading.Thread(target=run, daemon=True).start()
    yield f"http://127.0.0.1:{sock.getsockname()[1]}", replies
    sock.close()


@pytest.mark.parametrize("first", [
    http(GOOD[:9], length=len(GOOD)),
    http(b'{"err', "503 Service Unavailable", length=60),
    http(LOGIN_PAGE),
], ids=["cut 200", "cut 503", "a proxy's page"])
def test_an_answer_that_cannot_be_read_is_retried(server, first, monkeypatch):
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    url, replies = server
    replies += [first, http(GOOD)]
    got, refused = [], []
    st = Stamper(url, "k", blind=False, base_delay_s=0.01, max_delay_s=0.02, on_receipt=lambda i, r: got.append(r), on_rejected=lambda i, r: refused.append(r))
    assert st.stamp(b"\x11wire").status == "pending"
    end = time.time() + 3
    while not got and time.time() < end:
        time.sleep(0.01)
    assert got == [{"n": 1}] and refused == []


def test_a_refusal_is_still_final(server, monkeypatch):
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    url, replies = server
    replies.append(http(b'{"error":"key_unknown"}', "422 Unprocessable Entity"))
    out = Stamper(url, "k", blind=False).stamp(b"\x11wire")
    assert (out.status, out.reason) == ("rejected", "key_unknown")
