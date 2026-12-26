# SPDX-License-Identifier: Apache-2.0
"""Every call the SDK makes names itself. Cloudflare answers Python's default name with 403 (error 1010)."""
import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

import vernot
from vernot import Stamper, Trail, create_identity, register_agent_key, registry_grant_status
from vernot.cli import _default_fetch as cli_fetch
from vernot.owner import _default_fetch as owner_fetch
from vernot.stamp import _default_post


@pytest.fixture()
def server():
    seen = []

    class H(BaseHTTPRequestHandler):
        def _answer(self):
            self.rfile.read(int(self.headers.get("content-length") or 0))
            ua = self.headers.get("User-Agent", "")
            seen.append((self.command, self.path, ua))
            body = json.dumps({"company_id": "co_1", "status": "active"}).encode()
            self.send_response(403 if ua.startswith("Python-urllib") else 201 if self.command == "POST" else 200)
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        do_GET = do_POST = _answer
        def log_message(self, *a): pass

    s = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{s.server_port}", seen
    s.shutdown()
    s.server_close()


def _named(seen, count):
    assert len(seen) >= count
    assert {ua for _, _, ua in seen} == {f"vernot-python/{vernot.__version__}"}


def test_register_agent_key(server):
    url, seen = server
    assert register_agent_key(url, "k", create_identity(), "a")["status"] == "registered"
    _named(seen, 2)


def test_stamping(server):
    url, seen = server
    s = Stamper(url, "k", blind=False)
    s.stamp(b"any signed bytes")
    s.close()
    _named(seen, 1)


def test_stamping_says_whether_calls_wait_for_stop(server):
    """So the dashboard shows "Stop works" only for calls that really wait."""
    url, seen = server

    def said(use, **opts):
        me = create_identity()
        s = Stamper(url, "k", signer_public_key=me.public_key)
        t = Trail(vernot.Vernot(me, []), stamper=s, **opts)
        try:
            use(t)
        except Exception:
            pass
        t.flush()
        s.close()
        return seen[-1][2].replace(f"vernot-python/{vernot.__version__}", "")

    def call(t):
        t.call("1", "pay", {})

    def seen_only(t):
        t.call("1", "pay", {}, observed=True)

    def both(t):
        seen_only(t)
        t.call("2", "pay", {})

    def reverse(t):
        call(t)
        t.call("2", "pay", {}, observed=True)

    def on_loop(t):
        async def go():
            t.call("1", "pay", {})  # not awaited, so it can't wait for the answer
        asyncio.run(go())

    def awaited(t):
        asyncio.run(t.acall("1", "pay", {}))

    assert said(lambda t: t.output("hello")) == ""
    assert [said(reverse), said(on_loop), said(awaited)] == [" records", " records", " stop"]
    assert said(call) == " stop"
    assert [said(seen_only), said(call, stop_check=False), said(call, stamp="ends"), said(both)] == [" records"] * 4


def test_fetches(server):
    url, seen = server
    assert cli_fetch(url + "/snapshot", {"accept": "application/json"})[0] == 200
    assert owner_fetch(url + "/owner", 5)[0] == 200
    registry_grant_status(url, b"")("issuer", "grant", True)
    _named(seen, 3)


def test_caller_name_is_kept(server):
    url, seen = server
    _default_post(url, {"user-agent": "my-app/1"}, b"{}", 5)
    assert seen[0][2] == "my-app/1"
