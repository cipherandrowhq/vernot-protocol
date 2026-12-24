# SPDX-License-Identifier: Apache-2.0
"""HookRecorder with the documented Claude Code and Cursor hook inputs, and the loopback daemon over real HTTP."""
import json
import threading
import urllib.request

from vernot import Vernot, create_identity, public_record
from vernot.hooks import HookRecorder, serve
from vernot.trail import load_trail, verify_trail

ME = create_identity()
PEERS = [public_record(ME)]


def rec(tmp_path, **kw):
    return HookRecorder(Vernot(ME, PEERS, format="json"), str(tmp_path), **kw)


def cc(ev, **kw):
    return {"session_id": "s1", "hook_event_name": ev, **kw}


def test_claude_code_session_is_one_signed_sealed_trail(tmp_path):
    r = rec(tmp_path)
    assert r.claude_code(cc("PreToolUse", tool_name="Bash", tool_input={"command": "npm test"}, tool_use_id="t1")) == {}
    r.claude_code(cc("PostToolUse", tool_name="Bash", tool_input={}, tool_response="ok", tool_use_id="t1"))
    r.claude_code(cc("PreToolUse", tool_name="Read", tool_input={"file_path": "/x"}, tool_use_id="t2"))
    r.claude_code(cc("PostToolUseFailure", tool_name="Read", tool_input={}, error="ENOENT", tool_use_id="t2"))
    assert r.end("s1") and not r.end("s1")
    recs = load_trail(str(tmp_path / "s1.jsonl"))
    rep = verify_trail(recs, PEERS, require_sealed=True)
    assert rep.ok, rep.problems
    assert [x["kind"] for x in recs].count("tool_call") == 2 and rep.unanswered_calls == []


def test_cursor_events_and_never_blocks(tmp_path):
    r = rec(tmp_path)
    assert r.cursor({"hook_event_name": "beforeShellExecution", "conversation_id": "c1", "command": "ls"}) == {}
    r.cursor({"hook_event_name": "afterShellExecution", "conversation_id": "c1", "command": "ls", "output": "a", "duration": 5})
    r.cursor({"hook_event_name": "afterFileEdit", "conversation_id": "c1", "file_path": "/a.py", "edits": [{"old_string": "a", "new_string": "b"}]})
    r.cursor({"hook_event_name": "stop", "conversation_id": "c1"})
    rep = verify_trail(load_trail(str(tmp_path / "c1.jsonl")), PEERS, require_sealed=True)
    assert rep.ok, rep.problems


def test_events_without_a_session_are_ignored_and_session_names_are_safe(tmp_path):
    r = rec(tmp_path)
    assert r.claude_code({"hook_event_name": "PreToolUse", "tool_name": "x"}) == {}
    r.claude_code(cc("PreToolUse", tool_name="x", tool_input={}, tool_use_id="a", session_id="../../etc/evil"))
    assert [p.name for p in tmp_path.iterdir()] == [".._.._etc_evil.jsonl"]


def test_daemon_over_http_with_token(tmp_path):
    r = rec(tmp_path)
    srv = serve(r, 0, token="tok")
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"

    def post(path, body, tok="tok"):
        req = urllib.request.Request(base + path, json.dumps(body).encode(), {"Content-Type": "application/json", "Authorization": f"Bearer {tok}"})
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as e:
            return e.code, None

    assert post("/claude-code", cc("PreToolUse", tool_name="Bash", tool_input={}, tool_use_id="t"), "bad")[0] == 401
    assert post("/claude-code", cc("PreToolUse", tool_name="Bash", tool_input={}, tool_use_id="t")) == (200, {})
    assert post("/claude-code", cc("PostToolUse", tool_response="ok", tool_use_id="t")) == (200, {})
    assert post("/nope", {})[0] == 404
    assert post("/claude-code", cc("SessionEnd"))[0] == 200
    srv.shutdown()
    assert verify_trail(load_trail(str(tmp_path / "s1.jsonl")), PEERS, require_sealed=True).ok


TP = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"


def _metas(path, peers=PEERS):
    v = Vernot(ME, peers, format="json")
    return [v.verify(r["envelope"], ME.key_id).msg["metadata"] for r in load_trail(path)]


def test_claude_code_records_sign_otel_links(tmp_path):
    r = rec(tmp_path)
    r.claude_code(cc("PreToolUse", tool_name="Bash", tool_input={}, tool_use_id="toolu_1", prompt_id="p-1"), TP)
    r.claude_code(cc("PostToolUse", tool_response="ok", tool_use_id="toolu_1", prompt_id="p-1"), "00-garbage")
    r.end("s1")
    m = _metas(str(tmp_path / "s1.jsonl"))
    assert m[0]["vernot.tool_use_id"] == "toolu_1" and m[0]["vernot.prompt_id"] == "p-1"
    assert m[0]["vernot.trace_id"] == "4bf92f3577b34da6a3ce929d0e0e4736" and m[0]["vernot.span_id"] == "00f067aa0ba902b7"
    assert m[1]["vernot.tool_use_id"] == "toolu_1" and "vernot.trace_id" not in m[1]  # malformed header: no ids
    assert verify_trail(load_trail(str(tmp_path / "s1.jsonl")), PEERS, require_sealed=True).ok


def test_full_stamping_recorder_drops_trace_ids_unless_opted_in(tmp_path):
    from vernot.stamp import Stamper
    full = Stamper("https://cloud.test", "k", blind=False, post=lambda *a: (500, b""))
    r = HookRecorder(Vernot(ME, PEERS, format="json"), str(tmp_path), stamper=None)
    r.stamper = full  # only the policy check reads it here
    assert "vernot.trace_id" not in r.links({"tool_use_id": "t"}, TP)
    r.trace_to_cloud = True
    assert r.links({"tool_use_id": "t"}, TP)["vernot.trace_id"] == "4bf92f3577b34da6a3ce929d0e0e4736"


def test_daemon_reads_traceparent_header(tmp_path):
    r = rec(tmp_path)
    srv = serve(r, 0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    body = json.dumps(cc("PreToolUse", tool_name="Bash", tool_input={}, tool_use_id="t")).encode()
    urllib.request.urlopen(urllib.request.Request(base + "/claude-code", body, {"Content-Type": "application/json", "traceparent": TP}), timeout=5).read()
    urllib.request.urlopen(urllib.request.Request(base + "/claude-code", json.dumps(cc("SessionEnd")).encode(), {"Content-Type": "application/json"}), timeout=5).read()
    srv.shutdown()
    assert _metas(str(tmp_path / "s1.jsonl"))[0]["vernot.trace_id"] == "4bf92f3577b34da6a3ce929d0e0e4736"


def test_command_hook_forwards_traceparent(monkeypatch):
    from vernot.hooks import _forward
    monkeypatch.setenv("TRACEPARENT", TP)
    monkeypatch.delenv("VERNOT_HOOKS_TOKEN", raising=False)
    assert _forward(4322, "/claude-code", b"{}").get_header("Traceparent") == TP
    monkeypatch.setenv("TRACEPARENT", "not-a-traceparent")
    assert _forward(4322, "/claude-code", b"{}").get_header("Traceparent") is None


def test_trail_meta_refuses_reserved_keys(tmp_path):
    import pytest
    from vernot.trail import Trail
    t = Trail(Vernot(ME, PEERS, format="json"))
    with pytest.raises(ValueError):
        t.call("k", "x", {}, {"vernot_trail": "x"})
    with pytest.raises(ValueError):
        t.call("k", "x", {}, {"a": 1})


# ─── never approves: Cursor gets no permission from the daemon or the down-daemon fallback ──────────────

def _run_cli(monkeypatch, capsys, port, event):
    import io
    import sys
    from vernot.hooks import main
    monkeypatch.setenv("VERNOT_HOOKS_PORT", str(port))
    monkeypatch.delenv("VERNOT_HOOKS_TOKEN", raising=False)
    monkeypatch.setattr(sys, "stdin", io.TextIOWrapper(io.BytesIO(json.dumps(event).encode())))
    code = main(["cursor"])
    return code, capsys.readouterr().out


def _free_port():
    import socket
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def test_cursor_before_shell_gets_no_permission_from_the_recorder(tmp_path):
    r = rec(tmp_path)
    assert r.cursor({"hook_event_name": "beforeShellExecution", "conversation_id": "c1", "command": "ls"}) == {}


def test_cursor_cli_never_answers_allow(tmp_path, monkeypatch, capsys):
    ev = {"hook_event_name": "beforeShellExecution", "conversation_id": "c1", "command": "rm -rf /"}
    code, out = _run_cli(monkeypatch, capsys, _free_port(), ev)  # daemon down
    assert "allow" not in out and out.strip() in ("", "{}") and code != 0
    r = rec(tmp_path)
    srv = serve(r, 0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    code, out = _run_cli(monkeypatch, capsys, srv.server_address[1], ev)  # daemon up: recorded, still no decision
    srv.shutdown()
    assert "allow" not in out and out.strip() in ("", "{}") and code != 0
    assert len(r.trail("c1").records) == 1
    code, out = _run_cli(monkeypatch, capsys, _free_port(), {"hook_event_name": "afterShellExecution", "conversation_id": "c1"})
    assert code == 0 and out.strip() == "{}"


# ─── a restarted daemon continues the session's chain; events after a seal go to a new file ─────────────

def test_restarted_daemon_resumes_the_session_trail(tmp_path):
    rec(tmp_path).claude_code(cc("PreToolUse", tool_name="Bash", tool_input={}, tool_use_id="t1"))
    r2 = rec(tmp_path)  # a new daemon process
    r2.claude_code(cc("PostToolUse", tool_response="ok", tool_use_id="t1"))
    r2.claude_code(cc("PreToolUse", tool_name="Read", tool_input={}, tool_use_id="t2"))
    r2.claude_code(cc("PostToolUse", tool_response="x", tool_use_id="t2"))
    assert r2.end("s1")
    recs = load_trail(str(tmp_path / "s1.jsonl"))
    rep = verify_trail(recs, PEERS, require_sealed=True)
    assert rep.ok, rep.problems
    assert len({x["trail"] for x in recs}) == 1 and rep.unanswered_calls == []


def test_session_end_after_restart_seals_the_existing_file(tmp_path):
    rec(tmp_path).claude_code(cc("PreToolUse", tool_name="Bash", tool_input={}, tool_use_id="t1"))
    assert rec(tmp_path).end("s1")
    assert verify_trail(load_trail(str(tmp_path / "s1.jsonl")), PEERS, require_sealed=True).ok
    assert not rec(tmp_path).end("s1") and sorted(p.name for p in tmp_path.iterdir()) == ["s1.jsonl"]


def test_events_after_a_sealed_trail_go_to_a_new_file(tmp_path):
    r = rec(tmp_path)
    r.claude_code(cc("PreToolUse", tool_name="Bash", tool_input={}, tool_use_id="t1"))
    r.claude_code(cc("PostToolUse", tool_response="ok", tool_use_id="t1"))
    r.claude_code(cc("SessionEnd"))
    first = (tmp_path / "s1.jsonl").read_bytes()
    r.claude_code(cc("PreToolUse", tool_name="Bash", tool_input={}, tool_use_id="t2"))
    r.claude_code(cc("PostToolUse", tool_response="ok", tool_use_id="t2"))
    r.end("s1")
    rec(tmp_path).claude_code(cc("PreToolUse", tool_name="Bash", tool_input={}, tool_use_id="t3"))  # restart, then more
    assert (tmp_path / "s1.jsonl").read_bytes() == first
    assert sorted(p.name for p in tmp_path.iterdir()) == ["s1.jsonl", "s1~2.jsonl", "s1~3.jsonl"]
    for name in ("s1.jsonl", "s1~2.jsonl"):
        assert verify_trail(load_trail(str(tmp_path / name)), PEERS, require_sealed=True).ok
    assert verify_trail(load_trail(str(tmp_path / "s1~3.jsonl")), PEERS).ok


def test_result_without_its_call_still_verifies(tmp_path):
    r = rec(tmp_path)  # daemon started mid-session: a PostToolUse whose PreToolUse it never saw
    r.claude_code(cc("PostToolUse", tool_name="Bash", tool_input={"command": "ls"}, tool_response="ok", tool_use_id="t9"))
    r.cursor({"hook_event_name": "afterShellExecution", "conversation_id": "c1", "command": "ls", "output": "a"})
    r.end("s1")
    r.end("c1")
    for name in ("s1.jsonl", "c1.jsonl"):
        rep = verify_trail(load_trail(str(tmp_path / name)), PEERS, require_sealed=True)
        assert rep.ok, rep.problems


def test_cursor_shell_call_pairs_across_a_restart(tmp_path):
    rec(tmp_path).cursor({"hook_event_name": "beforeShellExecution", "conversation_id": "c1", "command": "ls"})
    r2 = rec(tmp_path)
    r2.cursor({"hook_event_name": "afterShellExecution", "conversation_id": "c1", "command": "ls", "output": "a"})
    r2.cursor({"hook_event_name": "stop", "conversation_id": "c1"})
    rep = verify_trail(load_trail(str(tmp_path / "c1.jsonl")), PEERS, require_sealed=True)
    assert rep.ok and rep.unanswered_calls == [], rep.problems


def test_a_trail_signed_by_another_key_is_left_alone(tmp_path):
    other = create_identity()
    HookRecorder(Vernot(other, [public_record(other)], format="json"), str(tmp_path)).claude_code(
        cc("PreToolUse", tool_name="Bash", tool_input={}, tool_use_id="t1"))
    before = (tmp_path / "s1.jsonl").read_bytes()
    r = rec(tmp_path)
    r.claude_code(cc("PreToolUse", tool_name="Bash", tool_input={}, tool_use_id="t2"))
    r.end("s1")
    assert (tmp_path / "s1.jsonl").read_bytes() == before
    assert verify_trail(load_trail(str(tmp_path / "s1~2.jsonl")), PEERS, require_sealed=True).ok


# ─── the loopback endpoint refuses what a web page could send ───────────────────────────────────────────

def _raw(port, head, body=b"", timeout=5):
    import socket
    s = socket.create_connection(("127.0.0.1", port), timeout=timeout)
    s.sendall(head.encode() + b"\r\n" + body)
    data = s.recv(65536)
    s.close()
    return int(data.split(b" ", 2)[1])


def test_daemon_refuses_browser_shaped_requests(tmp_path):
    r = rec(tmp_path)
    srv = serve(r, 0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    port = srv.server_address[1]
    body = json.dumps(cc("PreToolUse", tool_name="Bash", tool_input={}, tool_use_id="t")).encode()

    def req(ctype="application/json", host=f"127.0.0.1:{port}", extra="", length=None):
        h = f"POST /claude-code HTTP/1.1\r\nHost: {host}\r\n"
        if ctype is not None:
            h += f"Content-Type: {ctype}\r\n"
        h += f"Content-Length: {len(body) if length is None else length}\r\n" if length != "none" else ""
        return _raw(port, h + extra + "Connection: close\r\n", body)

    assert req(ctype="text/plain") == 415
    assert req(ctype=None) == 415
    assert req(extra="Origin: https://evil.example\r\n") == 403
    assert req(extra="Origin: null\r\n") == 403
    assert req(host="evil.example") == 403
    assert req(host=f"rebind.evil.example:{port}") == 403
    assert req(length=-1) == 400
    assert req(length="none") == 411
    assert req(length=5_000_000) == 413
    assert list(tmp_path.iterdir()) == []  # nothing was signed
    assert req(ctype="application/json; charset=utf-8", host=f"localhost:{port}") == 200
    assert req() == 200
    srv.shutdown()


def test_large_values_stay_in_the_file_and_are_checked(tmp_path):
    r, big = rec(tmp_path), "x" * 100_000
    r.claude_code(cc("PreToolUse", tool_use_id="1", tool_name="Write", tool_input={"path": "/a", "text": big}))
    r.claude_code(cc("PostToolUse", tool_use_id="1", tool_name="Write", tool_input={"path": "/a", "text": big}, tool_response=big))
    r.claude_code(cc("SessionEnd"))
    path = next(tmp_path.glob("*.jsonl"))
    recs = load_trail(str(path))
    assert verify_trail(recs, PEERS).ok
    assert recs[0]["values"]["arguments"]["text"] == big and recs[1]["values"]["output"] == big
    recs[1]["values"]["output"] = big + "y"
    assert not verify_trail(recs, PEERS).ok


def test_values_json_cannot_sign_are_recorded_in_a_readable_form(tmp_path):
    srv = serve(rec(tmp_path), port=0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        call = cc("PostToolUse", tool_use_id="1", tool_name="t", tool_input={"n": 10**30, "far": 10**400, "ok": 5}, tool_response="abc\ud83d")
        for e in ({**call, "hook_event_name": "PreToolUse"}, call):
            urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{srv.server_address[1]}/claude-code", data=json.dumps(e).encode(),
                                                          headers={"Content-Type": "application/json"}), timeout=5).read()
    finally:
        srv.shutdown()
        srv.server_close()
    text = next(tmp_path.glob("*.jsonl")).read_text(encoding="utf-8")
    assert len(text.splitlines()) == 2 and str(10**30) in text and str(10**400) in text and "abc\ufffd" in text
