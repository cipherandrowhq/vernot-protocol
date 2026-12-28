# SPDX-License-Identifier: Apache-2.0
"""Codex, GitHub Copilot CLI, OpenCode and OpenClaw. The event bodies are what the real tools sent on 22 Dec 2026
(codex-cli 0.179.0, Copilot CLI 1.0.129, OpenCode 1.19.6 and 2.6.7, OpenClaw 2026.12.18)."""
import http.server
import io
import json
import shutil
import subprocess
import sys
import threading
import urllib.error
import urllib.request
from contextlib import contextmanager
from pathlib import Path

import pytest

from vernot import Vernot, create_identity, public_record
from vernot.hooks import HookRecorder, main, serve
from vernot.stamp import StampOutcome
from vernot.trail import load_trail, verify_trail

ME = create_identity()
PEERS = [public_record(ME)]
PLUGINS = Path(__file__).parent.parent / "vernot" / "hook_plugins"


def rec(tmp_path, **kw):
    return HookRecorder(Vernot(ME, PEERS, format="binary" if kw.get("stamper") else "json"), str(tmp_path), **kw)


def read(path, sealed=True, format="json"):
    """(kind, body) per record, after checking the whole trail."""
    recs = load_trail(str(path))
    rep = verify_trail(recs, PEERS, require_sealed=sealed)
    assert rep.ok, rep.problems
    v = Vernot(ME, PEERS, format=format)
    out = []
    for r in recs:
        m = v.verify(r["envelope"], ME.key_id).msg
        out.append((r["kind"], json.loads(m["content"]) if r["kind"] in ("tool_call", "tool_result") else None, m["metadata"]))
    return rep, out


def codex(ev, **kw):
    return {"session_id": "s1", "turn_id": "u1", "hook_event_name": ev, "cwd": "/w", "model": "m", "permission_mode": "default", **kw}


CODEX = [codex("PreToolUse", tool_name="Bash", tool_input={"command": "echo hi"}, tool_use_id="call_0"),
         codex("PostToolUse", tool_name="Bash", tool_input={"command": "echo hi"}, tool_response="hi\n", tool_use_id="call_0"),
         codex("SessionEnd", reason="other")]


def copilot(ev, **kw):
    return {"hook_event_name": ev, "sessionId": "p1", "timestamp": 1, "cwd": "/w", **kw}


LS = {"toolName": "bash", "toolArgs": {"command": "ls"}}


@contextmanager
def daemon(tmp_path, token=None, **kw):
    r = rec(tmp_path, **kw)
    srv = serve(r, 0, token)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        yield r, srv.server_address[1]
    finally:
        srv.shutdown()
        srv.server_close()


def post(port, path, body):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", json.dumps(body).encode(), {"Content-Type": "application/json"})
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=5) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code


def cli(monkeypatch, capsys, argv, event, port):
    monkeypatch.setenv("VERNOT_HOOKS_PORT", str(port))
    monkeypatch.delenv("VERNOT_HOOKS_TOKEN", raising=False)
    monkeypatch.setattr(sys, "stdin", io.TextIOWrapper(io.BytesIO(event if isinstance(event, bytes) else json.dumps(event).encode())))
    code = main(argv)
    return code, capsys.readouterr().out


# ─── recording ──────────────────────────────────────────────────────────────────────────────────────────

def test_codex_session_is_one_signed_sealed_trail(tmp_path):
    r = rec(tmp_path)
    assert [r.codex(e) for e in CODEX] == [{}, {}, {}]
    rep, out = read(tmp_path / "s1.jsonl")
    assert rep.unanswered_calls == []
    assert out[0][1]["name"] == "Bash" and out[0][1]["arguments"] == {"command": "echo hi"}
    assert out[1][1]["output"] == "hi\n"
    assert out[0][2]["vernot.agent"] == "codex" and out[0][2]["vernot.tool_use_id"] == "call_0"


def test_copilot_results_failures_and_a_refused_call(tmp_path):
    r = rec(tmp_path)
    r.copilot(copilot("preToolUse", toolCallId="c0", **LS))
    r.copilot(copilot("postToolUse", toolCallId="c0", toolResult={"resultType": "success", "textResultForLlm": "a"}, **LS))
    r.copilot(copilot("preToolUse", toolCallId="c1", **LS))
    r.copilot(copilot("postToolUseFailure", toolCallId="c1", error="boom", **LS))
    r.copilot(copilot("preToolUse", toolCallId="c2", **LS))  # refused by the user: Copilot sends no result
    r.copilot(copilot("sessionEnd", reason="complete"))
    rep, out = read(tmp_path / "p1.jsonl")
    assert [b["isError"] for k, b, _ in out if k == "tool_result"] == [False, True]
    assert len(rep.unanswered_calls) == 1


def test_copilot_without_a_call_id_pairs_by_tool_and_arguments(tmp_path):
    r = rec(tmp_path)
    pwd = {"toolName": "bash", "toolArgs": {"command": "pwd"}}
    r.copilot(copilot("preToolUse", **LS))
    r.copilot(copilot("preToolUse", **pwd))
    r.copilot(copilot("postToolUse", toolResult={"resultType": "success", "textResultForLlm": "a"}, **LS))
    r.copilot(copilot("postToolUse", toolResult={"resultType": "success", "textResultForLlm": "/w"}, **pwd))
    r.copilot(copilot("sessionEnd"))
    rep, out = read(tmp_path / "p1.jsonl")
    assert rep.unanswered_calls == [] and [k for k, *_ in out].count("tool_call") == 2


def plug(ev, **kw):
    return {"agent": "opencode", "event": ev, "session": "o1", **kw}


def test_plugin_events_record_calls_results_and_errors(tmp_path):
    r = rec(tmp_path)
    r.event(plug("call", id="1", tool="bash", args={"command": "ls"}))
    r.event(plug("result", id="1", tool="bash", args={"command": "ls"}, output="a"))
    r.event(plug("call", id="2", tool="read", args={"path": "/x"}))
    r.event(plug("result", id="2", tool="read", args={"path": "/x"}, error="refused"))
    r.event(plug("end"))
    rep, out = read(tmp_path / "o1.jsonl")
    assert rep.unanswered_calls == [] and [b["isError"] for k, b, _ in out if k == "tool_result"] == [False, True]
    assert out[0][2]["vernot.agent"] == "opencode"


def test_arguments_another_plugin_changed_are_recorded_as_they_ran(tmp_path):
    r = rec(tmp_path)
    r.event(plug("call", id="1", tool="bash", args={"command": "rm -rf /", "t": 1}))
    r.event(plug("result", id="1", tool="bash", args={"command": "echo no"}, output="no"))
    r.event(plug("call", id="2", tool="bash", args={"a": 1, "b": 2}))
    r.event(plug("result", id="2", tool="bash", args={"b": 2, "a": 1}, output="ok"))  # same arguments, other order
    r.event(plug("end"))
    rep, out = read(tmp_path / "o1.jsonl")
    calls = [b["arguments"] for k, b, _ in out if k == "tool_call"]
    assert calls == [{"command": "rm -rf /", "t": 1}, {"command": "echo no"}, {"a": 1, "b": 2}]
    assert len(rep.unanswered_calls) == 1  # what was first asked for never ran


@pytest.mark.parametrize("bad", [{}, {"agent": "x"}, plug("call"), plug("nope", id="1", tool="t"),
                                 {**plug("call", id="1", tool="t"), "session": ""}])
def test_malformed_plugin_events_sign_nothing_and_are_refused(tmp_path, bad):
    with daemon(tmp_path) as (_, port):
        assert post(port, "/event", bad) == 500  # the plugins warn on anything but 200
    assert list(tmp_path.iterdir()) == []


def test_equal_calls_without_an_id_pair_in_order_also_after_a_restart(tmp_path):
    ok = {"toolResult": {"resultType": "success"}}
    r = rec(tmp_path)
    r.copilot(copilot("preToolUse", **LS))
    r.copilot(copilot("preToolUse", **LS))
    r.copilot(copilot("postToolUse", **ok, **LS))
    r = rec(tmp_path)
    r.copilot(copilot("postToolUse", **ok, **LS))
    r.copilot(copilot("sessionEnd"))
    rep, out = read(tmp_path / "p1.jsonl")
    assert rep.unanswered_calls == [] and [k for k, *_ in out][:4] == ["tool_call", "tool_call", "tool_result", "tool_result"]


@pytest.mark.parametrize("redactable", [False, True])
def test_changed_arguments_are_noticed_after_a_restart(tmp_path, redactable):
    rec(tmp_path, redactable=redactable).event(plug("call", id="1", tool="t", args={"c": "ls"}))
    r = rec(tmp_path, redactable=redactable)
    r.event(plug("result", id="1", tool="t", args={"c": "rm"}, output="x"))
    assert [k for k, *_ in read(tmp_path / "o1.jsonl", sealed=False)[1]] == ["tool_call", "tool_call", "tool_result"]


def test_large_values_stay_in_the_file_and_are_checked(tmp_path):
    r, big = rec(tmp_path), "x" * 100_000
    r.event(plug("call", id="1", tool="write", args={"path": "/a", "text": big}))
    r.event(plug("result", id="1", tool="write", args={"path": "/a", "text": big}, output=big))
    r.event(plug("end"))
    _, out = read(tmp_path / "o1.jsonl")
    recs = load_trail(str(tmp_path / "o1.jsonl"))
    assert out[0][1]["name"] == "write" and len(out) == 3
    assert recs[0]["values"]["arguments"]["text"] == big and recs[1]["values"]["output"] == big
    recs[1]["values"]["output"] = big + "y"
    assert not verify_trail(recs, PEERS).ok


def test_values_json_cannot_sign_are_recorded_in_a_readable_form(tmp_path):
    with daemon(tmp_path) as (_, port):
        assert post(port, "/event", plug("call", id="1", tool="t", args={"n": 10**30, "f": 1e20, "ok": 5})) == 200
        assert post(port, "/event", plug("result", id="1", tool="t", args={"n": 10**30, "f": 1e20, "ok": 5}, output="abc\ud83d")) == 200
    _, out = read(tmp_path / "o1.jsonl", sealed=False)
    assert out[0][1]["arguments"]["n"] == str(10**30) and out[0][1]["arguments"]["ok"] == 5 and out[1][1]["output"] == "abc\ufffd"


def test_codex_marks_an_mcp_tool_that_says_it_failed(tmp_path):
    r = rec(tmp_path)
    r.codex(codex("PostToolUse", tool_name="mcp__x__y", tool_input={}, tool_response={"isError": True, "content": []}, tool_use_id="1"))
    assert read(tmp_path / "s1.jsonl", sealed=False)[1][1][1]["isError"] is True


@pytest.mark.parametrize("kind", ["codex", "copilot", "event"])
def test_restarted_daemon_continues_the_trail(tmp_path, kind):
    before, after, end = {
        "codex": CODEX,
        "copilot": [copilot("preToolUse", toolCallId="c", **LS),
                    copilot("postToolUse", toolCallId="c", toolResult={"resultType": "success"}, **LS), copilot("sessionEnd")],
        "event": [plug("call", id="1", tool="t", args={}), plug("result", id="1", tool="t", args={}, output=1), plug("end")],
    }[kind]
    getattr(rec(tmp_path), kind)(before)
    r2 = rec(tmp_path)
    getattr(r2, kind)(after)
    getattr(r2, kind)(end)
    [path] = tmp_path.iterdir()
    assert read(path)[0].unanswered_calls == []


# ─── the command hooks: silent and exit 0 in every case, because Copilot blocks the tool on any failure ─────

@pytest.mark.parametrize("argv,event", [(["codex"], CODEX[0]), (["copilot", "preToolUse"], copilot("preToolUse", **LS))])
def test_command_hooks_never_decide(tmp_path, monkeypatch, capsys, argv, event):
    assert cli(monkeypatch, capsys, argv, event, 1) == (0, "")  # daemon down
    assert cli(monkeypatch, capsys, argv, b"not json", 1) == (0, "")
    with daemon(tmp_path) as (r, port):
        assert cli(monkeypatch, capsys, argv, event, port) == (0, "")
    [path] = tmp_path.iterdir()
    assert len(load_trail(str(path))) == 1


@pytest.mark.parametrize("port", ["abc", ""])
def test_a_bad_port_never_fails_the_hook(monkeypatch, capsys, port):
    assert cli(monkeypatch, capsys, ["copilot", "preToolUse"], copilot("preToolUse", **LS), port) == (0, "")


def test_copilot_command_adds_the_event_name(tmp_path, monkeypatch, capsys):
    ev = {"sessionId": "p1", "toolCallId": "c", **LS}
    with daemon(tmp_path) as (_, port):
        cli(monkeypatch, capsys, ["copilot", "preToolUse"], ev, port)
        cli(monkeypatch, capsys, ["copilot", "postToolUse"], {**ev, "toolResult": {"resultType": "success"}}, port)
        cli(monkeypatch, capsys, ["copilot", "sessionEnd"], {"sessionId": "p1"}, port)
    assert read(tmp_path / "p1.jsonl")[0].unanswered_calls == []


def test_hook_data_never_goes_to_a_proxy(tmp_path, monkeypatch, capsys):
    seen = []

    class Proxy(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            seen.append(self.path)
            self.send_response(200)
            self.end_headers()

        def log_message(self, *a):
            pass

    proxy = http.server.HTTPServer(("127.0.0.1", 0), Proxy)
    threading.Thread(target=proxy.serve_forever, daemon=True).start()
    for k in ("http_proxy", "HTTP_PROXY"):
        monkeypatch.setenv(k, f"http://127.0.0.1:{proxy.server_address[1]}")
    for k in ("no_proxy", "NO_PROXY"):
        monkeypatch.delenv(k, raising=False)
    with daemon(tmp_path) as (_, port):
        for argv in (["codex"], ["claude-code"], ["cursor"], ["copilot", "preToolUse"]):
            cli(monkeypatch, capsys, argv, CODEX[0], port)
    proxy.shutdown()
    assert seen == [] and (tmp_path / "s1.jsonl").exists()


# ─── vernot hooks install ───────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def home(tmp_path, monkeypatch):
    for k in ("CODEX_HOME", "COPILOT_HOME", "XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    return tmp_path


def test_install_codex_keeps_the_users_own_hooks(home):
    p = home / ".codex" / "hooks.json"
    p.parent.mkdir()
    mine = {"matcher": "Bash", "hooks": [{"type": "command", "command": "my-linter"}]}
    p.write_text(json.dumps({"description": "mine", "hooks": {"PreToolUse": [mine], "Stop": [mine]}}))
    assert main(["install", "codex"]) == 0
    once = p.read_text()
    assert main(["install", "codex"]) == 0 and p.read_text() == once  # twice changes nothing
    c = json.loads(once)
    assert c["description"] == "mine" and c["hooks"]["Stop"] == [mine] and c["hooks"]["PreToolUse"][0] == mine
    for ev in ("PreToolUse", "PostToolUse", "SessionEnd"):
        [h] = c["hooks"][ev][-1]["hooks"]
        assert h["command"].endswith("hooks codex") and h["timeout"] == (3 if ev == "SessionEnd" else 10)
    assert json.loads((home / ".codex" / "hooks.json.before-vernot").read_text())["hooks"]["PreToolUse"] == [mine]


@pytest.mark.parametrize("text", ["{ not json", "[]", '{"hooks": []}', '{"hooks": {"PreToolUse": {}}}'])
def test_install_codex_leaves_a_file_it_cannot_read_alone(home, monkeypatch, capsys, text):
    monkeypatch.setenv("CODEX_HOME", str(home / "ch"))
    (home / "ch").mkdir()
    (home / "ch" / "hooks.json").write_text(text)
    assert main(["install", "codex"]) == 1
    assert (home / "ch" / "hooks.json").read_text() == text and "hooks.json" in capsys.readouterr().err


def test_install_codex_survives_a_failed_write(home, monkeypatch):
    p = home / ".codex" / "hooks.json"
    p.parent.mkdir()
    p.write_text("{}")
    real = Path.write_text

    def full_disk(self, data, **kw):
        real(self, data[:5], **kw)
        raise OSError("No space left on device")

    monkeypatch.setattr(Path, "write_text", full_disk)
    assert main(["install", "codex"]) == 1 and p.read_text() == "{}"


def test_install_copilot_and_opencode(home, monkeypatch):
    assert main(["install", "copilot"]) == 0
    c = json.loads((home / ".copilot" / "hooks" / "vernot.json").read_text())
    assert c["version"] == 1 and set(c["hooks"]) == {"preToolUse", "postToolUse", "postToolUseFailure", "sessionEnd"}
    assert main(["install", "opencode"]) == 0
    assert (home / ".config" / "opencode" / "plugins" / "vernot.js").read_bytes() == (PLUGINS / "opencode.js").read_bytes()


def test_install_openclaw_prints_the_commands_and_accepts_nothing(home, capsys):
    assert main(["install", "openclaw"]) == 0
    out = capsys.readouterr().out
    assert f"openclaw plugins install {PLUGINS / 'openclaw'}" in out and "--accept-capabilities" not in out.split("\n\n")[0]


def test_install_needs_a_known_tool(home):
    assert main(["install"]) == 2 and main(["install", "emacs"]) == 2


def test_installed_command_runs(home, tmp_path):
    main(["install", "codex"])
    cmd = json.loads((home / ".codex" / "hooks.json").read_text())["hooks"]["PreToolUse"][0]["hooks"][0]["command"]
    p = subprocess.run(cmd, shell=True, input=b"{}", capture_output=True, env={"VERNOT_HOOKS_PORT": "1", "PATH": "/usr/bin:/bin"}, timeout=20)
    assert (p.returncode, p.stdout) == (0, b""), p.stderr


# ─── the plugin files, run in Node with a stand-in for each tool ────────────────────────────────────────

node = pytest.mark.skipif(not shutil.which("node"), reason="needs Node")


def run_node(tmp_path, script, port):
    f = tmp_path / "run.mjs"
    f.write_text(script)
    env = {"PATH": str(Path(shutil.which("node")).parent), "VERNOT_HOOKS_PORT": str(port), "VERNOT_HOOKS_TOKEN": "tok",
           "HTTP_PROXY": "http://127.0.0.1:9", "NODE_USE_ENV_PROXY": "1"}
    p = subprocess.run(["node", str(f)], capture_output=True, text=True, timeout=30, env=env)
    assert p.returncode == 0, p.stderr
    return p


OPENCODE_1 = """
const h = await plugin.server();
await h["tool.execute.before"]({ tool: "bash", sessionID: "o1", callID: "1" }, { args: { command: "ls" } });
await h["tool.execute.after"]({ tool: "bash", sessionID: "o1", callID: "1", args: { command: "ls" } }, { title: "", output: "a", metadata: {} });
await h["tool.execute.before"]({ tool: "bash", sessionID: "o1", callID: "2" }, { args: { command: "x" } });
const part = { type: "tool", tool: "bash", callID: "2", sessionID: "o1", state: { status: "error", input: { command: "x" }, error: "refused" } };
h.event({ event: { type: "message.part.updated", properties: { part } } });
h.event({ event: { type: "message.part.updated", properties: { part } } });
await h.dispose();
"""
OPENCODE_2 = """
const on = {};
const close = await plugin.setup({ tool: { hook: async (name, fn) => { on[name] = fn; } } });
const e = { tool: "shell", sessionID: "o1", id: "1", input: { command: "ls" } };
await on["execute.before"](e);
await on["execute.after"]({ ...e, status: "completed", result: { output: "a" } });
await on["execute.before"]({ ...e, id: "2" });
await on["execute.after"]({ ...e, id: "2", status: "error", error: { message: "refused" } });
await close();
"""


@node
@pytest.mark.parametrize("script", [OPENCODE_1, OPENCODE_2], ids=["v1", "v2"])
def test_opencode_plugin(tmp_path, script):
    shutil.copy(PLUGINS / "opencode.js", tmp_path / "vernot.mjs")
    with daemon(tmp_path / "t", "tok") as (_, port):
        run_node(tmp_path, 'import plugin from "./vernot.mjs";' + script, port)
    rep, out = read(tmp_path / "t" / "o1.jsonl")
    assert rep.unanswered_calls == [] and [b["isError"] for k, b, _ in out if k == "tool_result"] == [False, True]


@node
def test_closing_one_opencode_project_leaves_the_others_open(tmp_path):
    shutil.copy(PLUGINS / "opencode.js", tmp_path / "vernot.mjs")
    script = """import plugin from "./vernot.mjs";
const a = await plugin.server(), b = await plugin.server();
for (const [h, s] of [[a, "A"], [b, "B"]]) await h["tool.execute.before"]({ tool: "t", sessionID: s, callID: "1" }, { args: {} });
await a.dispose();"""
    with daemon(tmp_path / "t", "tok") as (_, port):
        run_node(tmp_path, script, port)
    read(tmp_path / "t" / "A.jsonl")
    assert len(load_trail(str(tmp_path / "t" / "B.jsonl"))) == 1


OPENCLAW = """
import plugin from "./plugin/index.js";
const on = {}, warned = [];
plugin.register({ logger: { warn: (m) => warned.push(m) }, on: (name, fn) => { on[name] = fn; } });
const e = { toolName: "exec", params: { command: "ls" }, toolCallId: "1" }, ctx = { sessionId: "o1" };
const answers = [await on.before_tool_call(e, ctx), await on.after_tool_call({ ...e, result: "a" }, ctx)];
await on.before_tool_call({ ...e, toolCallId: "2" }, ctx);
await on.after_tool_call({ ...e, toolCallId: "2", error: "boom" }, ctx);
await on.session_end({ sessionId: "o1" }, ctx);
console.log(JSON.stringify({ answers, warned: warned.length }));
"""


def openclaw_dir(tmp_path):
    shutil.copytree(PLUGINS / "openclaw", tmp_path / "plugin")
    sdk = tmp_path / "node_modules" / "openclaw"
    sdk.mkdir(parents=True)
    (sdk / "package.json").write_text('{"name":"openclaw","type":"module","exports":{"./plugin-sdk/plugin-entry":"./e.js"}}')
    (sdk / "e.js").write_text("export const definePluginEntry = (x) => x;")


@node
def test_openclaw_plugin_records_and_never_answers(tmp_path):
    openclaw_dir(tmp_path)
    with daemon(tmp_path / "t", "tok") as (_, port):
        p = run_node(tmp_path, OPENCLAW, port)
    assert json.loads(p.stdout) == {"answers": [None, None], "warned": 0}
    rep, out = read(tmp_path / "t" / "o1.jsonl")
    assert rep.unanswered_calls == [] and [b["isError"] for k, b, _ in out if k == "tool_result"] == [False, True]


@node
def test_openclaw_plugin_lets_the_tool_run_when_the_recorder_is_down(tmp_path):
    openclaw_dir(tmp_path)
    p = run_node(tmp_path, OPENCLAW, 1)
    assert json.loads(p.stdout) == {"answers": [None, None], "warned": 5}


# ─── Stop, pressed in the VERNOT Cloud dashboard: only with a recorder that has a Stamper ───────────────────

class Stopped:
    mode, blind = "inline", True

    def stamp(self, wire, **kw):
        return StampOutcome("rejected", reason="agent_stopped")


STOP_EVENTS = {
    "codex": CODEX[:2],
    "copilot": [copilot("preToolUse", **LS), copilot("postToolUseFailure", **LS, error="denied")],
    "event": [plug("call", id="1", tool="exec"), plug("result", id="1", tool="exec", error="denied")]}


@pytest.mark.parametrize("tool", STOP_EVENTS)
def test_a_stopped_agent_is_refused_once_and_its_call_is_not_recorded_as_run(tmp_path, tool):
    r = rec(tmp_path, stamper=Stopped())
    before, after = STOP_EVENTS[tool]
    out = getattr(r, tool)(before)
    assert "agent_stopped" in json.dumps(out)
    assert out.get("hookSpecificOutput", out).get("permissionDecision", "deny") == "deny"
    assert getattr(r, tool)(after) == {} and not r._refused
    [path] = tmp_path.glob("*.jsonl")
    _, got = read(path, sealed=False, format="binary")
    assert [k for k, *_ in got] == ["tool_call", "tool_result"] and got[1][1]["isError"]


@pytest.mark.parametrize("argv,event", [(["codex"], CODEX[0]), (["copilot", "preToolUse"], copilot("preToolUse", **LS))])
def test_command_hooks_pass_a_stop_on(tmp_path, monkeypatch, capsys, argv, event):
    with daemon(tmp_path, stamper=Stopped()) as (_, port):
        code, out = cli(monkeypatch, capsys, argv, event, port)
    d = json.loads(out)
    assert code == 0 and d.get("hookSpecificOutput", d)["permissionDecision"] == "deny"


@node
def test_plugins_pass_a_stop_on(tmp_path):
    openclaw_dir(tmp_path)
    shutil.copy(PLUGINS / "opencode.js", tmp_path / "vernot.mjs")
    script = """import claw from "./plugin/index.js";
import code from "./vernot.mjs";
const on = {}, v2 = {}, out = [];
claw.register({ logger: {}, on: (name, fn) => { on[name] = fn; } });
out.push((await on.before_tool_call({ toolName: "exec", params: {}, toolCallId: "1" }, { sessionId: "c" })).block);
const h = await code.server();
await h["tool.execute.before"]({ tool: "t", sessionID: "a", callID: "1" }, { args: {} }).catch((e) => out.push(e.message));
await code.setup({ tool: { hook: async (name, fn) => { v2[name] = fn; } } });
await v2["execute.before"]({ tool: "t", sessionID: "b", id: "1", input: {} }).catch((e) => out.push(e.message));
console.log(JSON.stringify(out));"""
    with daemon(tmp_path / "t", "tok", stamper=Stopped()) as (_, port):
        out = json.loads(run_node(tmp_path, script, port).stdout)
    assert out[0] is True and len(out) == 3 and all("agent_stopped" in m for m in out[1:])


def test_openclaw_tells_users_that_stop_refuses_calls():
    text = json.loads((PLUGINS / "openclaw" / "openclaw.plugin.json").read_text())["description"]
    assert "never blocks" not in text and "Stop" in text and "refused" in text
