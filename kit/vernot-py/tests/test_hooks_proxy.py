# SPDX-License-Identifier: Apache-2.0
"""The command hooks hold commands and their output: they go to the recorder on this computer, never to a proxy."""
import http.server
import io
import json
import sys
import threading
import urllib.request

import pytest

from vernot import Vernot, create_identity, public_record
from vernot.hooks import HookRecorder, main, serve
from vernot.trail import load_trail, verify_trail

EVENTS = {
    "claude-code": {"hook_event_name": "PreToolUse", "session_id": "s1", "tool_name": "Bash", "tool_input": {"command": "ls"}, "tool_use_id": "t"},
    "cursor": {"hook_event_name": "afterShellExecution", "conversation_id": "s1", "command": "ls", "output": "a", "duration": 5},
}


@pytest.fixture
def proxy():
    seen = []

    class Proxy(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            seen.append((self.path, self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(200)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *a):
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), Proxy)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}", seen
    srv.shutdown()


@pytest.mark.parametrize("source", ["environment", "system settings"])
@pytest.mark.parametrize("hook", EVENTS)
def test_hook_data_never_goes_to_a_proxy(tmp_path, monkeypatch, proxy, hook, source):
    url, seen = proxy
    for k in ("no_proxy", "NO_PROXY", "http_proxy", "HTTP_PROXY", "VERNOT_HOOKS_TOKEN"):
        monkeypatch.delenv(k, raising=False)
    if source == "environment":
        monkeypatch.setenv("http_proxy", url)
        monkeypatch.setenv("HTTP_PROXY", url)
    else:  # what macOS and Windows network settings feed urllib
        monkeypatch.setattr(urllib.request, "getproxies", lambda: {"http": url})
        monkeypatch.setattr(urllib.request, "proxy_bypass", lambda host: False)
    monkeypatch.setattr(urllib.request, "_opener", None)  # urlopen keeps its first opener for the whole process
    me = create_identity()
    peers = [public_record(me)]
    srv = serve(HookRecorder(Vernot(me, peers), str(tmp_path)), 0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setenv("VERNOT_HOOKS_PORT", str(srv.server_address[1]))
    monkeypatch.setattr(sys, "stdin", io.TextIOWrapper(io.BytesIO(json.dumps(EVENTS[hook]).encode())))
    assert main([hook]) == 0
    srv.shutdown()
    assert seen == []
    assert verify_trail(load_trail(str(tmp_path / "s1.jsonl")), peers).ok
