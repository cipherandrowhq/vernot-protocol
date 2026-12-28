# SPDX-License-Identifier: Apache-2.0
"""Signed trails for coding agents through a small local daemon: Claude Code, Codex, GitHub Copilot CLI, Cursor,
OpenCode and OpenClaw.

Most of these run hooks as separate short-lived processes, and a trail is a chain that one process
must keep writing. So one daemon on 127.0.0.1 holds a trail per session and the hooks only send it events.

    vernot hooks serve --dir ~/.vernot/trails            # writes <session>.jsonl, one signed trail per session

Claude Code (HTTP hooks, no script needed), in .claude/settings.json:
    {"hooks": {"PreToolUse":        [{"hooks": [{"type": "http", "url": "http://127.0.0.1:4322/claude-code"}]}],
               "PostToolUse":       [{"hooks": [{"type": "http", "url": "http://127.0.0.1:4322/claude-code"}]}],
               "PostToolUseFailure":[{"hooks": [{"type": "http", "url": "http://127.0.0.1:4322/claude-code"}]}],
               "SessionEnd":        [{"hooks": [{"type": "http", "url": "http://127.0.0.1:4322/claude-code"}]}]}}

Cursor, in .cursor/hooks.json (command hooks; shell commands are recorded from afterShellExecution):
    {"version": 1, "hooks": {"afterShellExecution": [{"command": "vernot hooks cursor"}],
                             "afterFileEdit":       [{"command": "vernot hooks cursor"}],
                             "stop":                [{"command": "vernot hooks cursor"}]}}

Codex, GitHub Copilot CLI, OpenCode, OpenClaw (user-level setup; hooks and plugins you already have are kept):
    vernot hooks install codex       # adds to ~/.codex/hooks.json; approve it with /hooks in Codex
    vernot hooks install copilot     # writes ~/.copilot/hooks/vernot.json
    vernot hooks install opencode    # writes ~/.config/opencode/plugins/vernot.js (OpenCode 1 and 2)
    vernot hooks install openclaw    # prints the two openclaw commands that install the plugin
Codex does not run hooks for tools OpenAI hosts, such as web search, so those are not in the trail.

This signs and stamps. It refuses a tool call only when a recorder with a Stamper hears that someone pressed Stop on this
agent in the VERNOT Cloud dashboard. Otherwise it never blocks, holds or approves one: Claude Code gets an empty reply
(no decision, its normal permission flow applies) and Cursor gets no permission field. Cursor's permission
hooks only take allow/deny/ask, so if beforeShellExecution is configured anyway, `vernot hooks cursor`
records it, prints nothing and exits 1, which Cursor documents as "hook failed, action proceeds".
The Codex and Copilot commands always exit 0, and like the plugins they answer nothing unless the agent was stopped,
also when the daemon is down.

One file per session: <session>.jsonl. A restarted daemon resumes that file (Trail.resume) so the chain
continues; stopping the daemon does not seal it. A session's SessionEnd (Claude Code, Codex), sessionEnd (Copilot),
stop (Cursor), session_end (OpenClaw) or OpenCode closing seals it, and events that come after a seal start <session>~2.jsonl (then ~3, ...). A file that does not
verify against the daemon's key is never appended to either. Every file verifies on its own.

The endpoint takes only a local client's JSON: Content-Type application/json, a Host of 127.0.0.1 or
localhost, no Origin header (a browser page always sends one on a cross-site POST) and a Content-Length
up to 4 MB. Anything else is refused before it is read or signed.

Check a session later with vernot.trail.verify_trail on its .jsonl and the daemon's public key.

OpenTelemetry: each Claude Code record signs the hook's tool_use_id and prompt_id as vernot.tool_use_id
and vernot.prompt_id. Claude Code documents both as matching its OTel data (tool_use_id on tool spans and
events, prompt.id on events), so a receipt maps to the trace without anything else. When a hook request
carries a W3C traceparent header, its ids are signed too (vernot.trace_id, vernot.span_id). Claude Code
documents TRACEPARENT for Bash and PowerShell commands, not for hooks; `vernot hooks claude-code` (a
command hook that forwards to the daemon) passes TRACEPARENT along when it is set.
Trace ids stay local with blind stamps (the default); a full-stamping Stamper drops them unless trace_to_cloud=True.
"""
from __future__ import annotations

import json
import math
import os
import re
import shlex
import shutil
import subprocess
import sys
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Optional

from .sdk import Vernot, public_record
from .otel import read_trace_context, trace_metadata
from .stamp import Stamper
from .tool_refused import ToolRefusedError
from .trail import StampMode, Trail, _decode, trail_saved

__all__ = ["HookRecorder", "serve", "main"]

_SAFE = re.compile(r"[^A-Za-z0-9_.-]")


class HookRecorder:
    """Turns hook events into trail records. One Trail per session id. Thread safe."""

    def __init__(self, v: Vernot, directory: Optional[str] = None, *, stamper: Optional[Stamper] = None,
                 stamp: StampMode = "best_effort", redactable: bool = False, trace_to_cloud: bool = False):
        self.v, self.dir, self.stamper, self.stamp, self.redactable = v, directory, stamper, stamp, redactable
        self.trace_to_cloud = trace_to_cloud
        self._trails: dict[str, Trail] = {}
        self._refused: set[tuple[str, Any]] = set()  # calls that were answered with "deny"
        self._args: dict[tuple[str, Any], str] = {}  # open calls of our own plugins: the arguments as first recorded
        self._lock = threading.Lock()

    def trail(self, session: str) -> Trail:
        with self._lock:
            t = self._trails.get(session)
            if t is None:
                t = self._trails[session] = self._load(session, create=True)  # type: ignore[assignment]
            return t

    def end(self, session: str) -> bool:
        with self._lock:
            t = self._trails.pop(session, None) or self._load(session, create=False)
            for k in [k for k in self._args if k[0] == session]:
                del self._args[k]
            self._refused = {k for k in self._refused if k[0] != session}
        if t is None:
            return False
        t.seal()
        t.flush()
        return True

    def _load(self, session: str, create: bool) -> Optional[Trail]:
        """Resumes the session's newest unsealed file, so a daemon restart continues the chain. A sealed file,
        or one that does not verify against this daemon's key, is never appended to: the next is <session>~N.jsonl."""
        t = self._open_file(session, create)
        if t is not None:
            t.keep_large = True
        return t

    def _open_file(self, session: str, create: bool) -> Optional[Trail]:
        kw: dict[str, Any] = {"stamper": self.stamper, "stamp": self.stamp, "redactable": self.redactable}
        if not self.dir:
            return Trail(self.v, **kw) if create else None
        Path(self.dir).mkdir(parents=True, exist_ok=True)
        base = _SAFE.sub("_", session)[:80]
        for n in range(1, 10_000):
            path = str(Path(self.dir) / (base + (f"~{n}" if n > 1 else "") + ".jsonl"))
            if not trail_saved(path):
                return Trail(self.v, path=path, **kw) if create else None
            try:
                t = Trail.resume(self.v, path, **kw)
            except Exception:
                continue
            calls = {m["id"]: (m, r) for m, r in ((_decode(r, self.v), r) for r in t.records if r["kind"] == "tool_call") if m}
            for sid in t.open_calls:  # re-key open calls the way the hooks pair them
                m, r = calls.get(sid, ({}, {}))
                meta = m.get("metadata", {})
                key: Any = meta.get("vernot.tool_use_id") or ("sh", session)
                if "vernot.agent" in meta:
                    body = json.loads(m["content"])
                    args = _canonical(r.get("values", body).get("arguments"))
                    key = meta.get("vernot.tool_use_id") or _free_key(t, body.get("name"), args)
                    self._args[session, key] = args
                t._open[key] = t._open.pop(sid)
            return t
        raise RuntimeError("too many trail files for one session")

    def _result(self, session: str, key: Any, name: str, args: Any, output: Any, is_error: bool = False,
                meta: Optional[dict[str, str]] = None) -> None:
        if (session, key) in self._refused:  # it never ran; the refusal is already in the trail
            self._refused.discard((session, key))
            return
        t = self.trail(session)
        if key not in t._open:  # its call came before this daemon was listening: record it now
            t.call(key, name, args or {}, meta, observed=True)
        t.result(key, output, is_error=is_error, meta=meta)

    # ─── Claude Code: the hook's JSON, as documented (hook_event_name, session_id, tool_name, ...) ──────

    def links(self, e: dict[str, Any], traceparent: Optional[str] = None) -> dict[str, str]:
        """Signed metadata that maps a record to Claude Code's OTel data: tool_use_id, prompt_id, and the
        trace ids of a traceparent header when one came with the hook. Only the header: the daemon's own
        TRACEPARENT belongs to whoever started it, not to this call."""
        m = {f"vernot.{k}": e[k] for k in ("tool_use_id", "prompt_id") if isinstance(e.get(k), str) and 0 < len(e[k]) <= 200}
        if self.stamper is None or self.stamper.blind or self.trace_to_cloud:
            m.update(trace_metadata(read_trace_context(traceparent=traceparent, env={}, api=None)))
        return m

    def claude_code(self, e: dict[str, Any], traceparent: Optional[str] = None) -> dict[str, Any]:
        ev, session = e.get("hook_event_name"), str(e.get("session_id") or "")
        if not session:
            return {}
        if ev == "PreToolUse":
            try:
                self.trail(session).call(e.get("tool_use_id") or id(e), str(e.get("tool_name")), e.get("tool_input") or {}, self.links(e, traceparent))
            except ToolRefusedError as err:
                return {"hookSpecificOutput": {"hookEventName": ev, "permissionDecision": "deny", "permissionDecisionReason": str(err)}}
        elif ev == "PostToolUse":
            self._result(session, e.get("tool_use_id") or id(e), str(e.get("tool_name")), e.get("tool_input"),
                         e.get("tool_response"), meta=self.links(e, traceparent))
        elif ev == "PostToolUseFailure":
            self._result(session, e.get("tool_use_id") or id(e), str(e.get("tool_name")), e.get("tool_input"),
                         e.get("error"), is_error=True, meta=self.links(e, traceparent))
        elif ev == "SessionEnd":
            self.end(session)
        return {}  # no decision unless the agent was stopped: Claude Code's normal permission flow applies

    # ─── Cursor: field names from Cursor's docs (conversation_id, command, output, file_path, edits) ────

    def cursor(self, e: dict[str, Any]) -> dict[str, Any]:
        ev, session = e.get("hook_event_name"), str(e.get("conversation_id") or "")
        if not session:
            return {}
        if ev == "beforeShellExecution":
            try:
                self.trail(session).call(("sh", session), "shell", {"command": e.get("command"), "cwd": e.get("cwd")})
            except ToolRefusedError as err:
                return {"permission": "deny", "user_message": str(err), "agent_message": str(err)}
        elif ev == "afterShellExecution":
            self._result(session, ("sh", session), "shell", {"command": e.get("command")},
                         {"output": e.get("output"), "duration": e.get("duration")})
        elif ev == "afterFileEdit":
            k = ("edit", session, len(self.trail(session).records))
            self.trail(session).call(k, "file_edit", {"file_path": e.get("file_path"), "edits": e.get("edits")}, observed=True)
            self.trail(session).result(k, "edited")
        elif ev == "stop":
            self.end(session)
        return {}  # no permission field: Cursor's own settings decide

    # ─── Codex: Claude Code's field names, without a failure event ─────────────────────────────────────

    def codex(self, e: dict[str, Any], traceparent: Optional[str] = None) -> dict[str, Any]:
        ev, session = e.get("hook_event_name"), str(e.get("session_id") or "")
        if not session:
            return {}
        key, name, meta = e.get("tool_use_id") or id(e), str(e.get("tool_name")), self._meta("codex", e.get("tool_use_id"), traceparent)
        if ev == "PreToolUse":
            why = self._call(session, key, name, e.get("tool_input") or {}, meta)
            return {"hookSpecificOutput": {"hookEventName": ev, "permissionDecision": "deny", "permissionDecisionReason": why}} if why else {}
        elif ev == "PostToolUse":
            out = e.get("tool_response")  # Codex sends no exit status; only an MCP tool's own isError says it failed
            self._result(session, key, name, e.get("tool_input"), out, is_error=isinstance(out, dict) and out.get("isError") is True, meta=meta)
        elif ev == "SessionEnd":
            self.end(session)
        return {}

    # ─── GitHub Copilot CLI: camelCase fields. `vernot hooks copilot <event>` adds hook_event_name ──────

    def copilot(self, e: dict[str, Any], traceparent: Optional[str] = None) -> dict[str, Any]:
        ev, session = e.get("hook_event_name"), str(e.get("sessionId") or "")
        if not session:
            return {}
        name, args = str(e.get("toolName")), e.get("toolArgs") or {}
        # toolCallId is sent but not documented; without it, pair by tool and arguments
        key = e.get("toolCallId") or self._pair_key(session, name, args, new=ev == "preToolUse")
        meta = self._meta("copilot", e.get("toolCallId"), traceparent)
        if ev == "preToolUse":
            why = self._call(session, key, name, args, meta)
            return {"permissionDecision": "deny", "permissionDecisionReason": why} if why else {}
        elif ev == "postToolUse":
            out = e.get("toolResult")
            failed = isinstance(out, dict) and out.get("resultType", "success") != "success"
            self._result(session, key, name, args, out, is_error=failed, meta=meta)
        elif ev == "postToolUseFailure":
            self._result(session, key, name, args, e.get("error"), is_error=True, meta=meta)
        elif ev == "sessionEnd":
            self.end(session)
        return {}

    # ─── our own plugins (hook_plugins/): {agent, event: call|result|end, session, id, tool, args, output|error}

    def event(self, e: dict[str, Any], traceparent: Optional[str] = None) -> dict[str, Any]:
        ev, session, key, name = e.get("event"), str(e.get("session") or ""), e.get("id"), e.get("tool")
        if session and ev == "end":
            self.end(session)
            return {}
        if not session or ev not in ("call", "result") or not isinstance(name, str) or not name:
            raise ValueError("not a tool event")  # the plugin sees the refusal and warns
        args, meta = e.get("args") or {}, self._meta(str(e.get("agent") or "plugin"), key, traceparent)
        if not isinstance(key, str) or not key:
            key = self._pair_key(session, name, args, new=ev == "call")
        if ev == "call":
            self._args[session, key] = _canonical(args)
            why = self._call(session, key, name, args, meta)
            return {"deny": why} if why else {}
        if (session, key) in self._refused:
            self._args.pop((session, key), None)
            self._refused.discard((session, key))
            return {}
        self.trail(session)  # after a restart this reads the open calls and their arguments back
        if self._args.pop((session, key), _canonical(args)) != _canonical(args):
            # another plugin changed the arguments after our hook: record the call that really ran as its own
            self.trail(session).call(key, name, args, meta, observed=True)
        self._result(session, key, name, args, e.get("error") if "error" in e else e.get("output"), is_error="error" in e, meta=meta)
        return {}

    def _call(self, session: str, key: Any, name: str, args: Any, meta: dict[str, str]) -> str:
        """Records a call. Returns why it may not run when the agent was stopped, else ""."""
        try:
            self.trail(session).call(key, name, args, meta)
        except ToolRefusedError as err:  # the trail has recorded the refusal; the tool may still report one
            self._refused.add((session, key))
            return str(err)
        return ""

    def _pair_key(self, session: str, name: str, args: Any, new: bool) -> Any:
        """A key for a call that came without an id: its tool, its arguments and a count, so equal calls pair in order."""
        if not session:
            return None
        t, canon = self.trail(session), _canonical(args)
        if new:
            return _free_key(t, name, canon)
        return min((k for k in list(t._open) if isinstance(k, tuple) and k[:2] == (name, canon)), key=lambda k: k[2], default=(name, canon, 0))

    def _meta(self, agent: str, call_id: Any, traceparent: Optional[str]) -> dict[str, str]:
        m = self.links({"tool_use_id": call_id}, traceparent)
        if 0 < len(agent) <= 200:
            m["vernot.agent"] = agent
        return m


def _canonical(x: Any) -> str:
    return json.dumps(x, sort_keys=True, separators=(",", ":"), default=str)


def _free_key(t: Trail, name: Any, canon: str) -> tuple[Any, str, int]:
    used = [k[2] for k in list(t._open) if isinstance(k, tuple) and k[:2] == (name, canon)]
    return name, canon, max(used, default=-1) + 1


def _clean(x: Any) -> Any:
    """What can be signed: half an emoji (tools cut long output) and numbers JSON cannot carry exactly would be refused."""
    if isinstance(x, str):
        return x.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    if isinstance(x, dict):
        return {_clean(k): _clean(v) for k, v in x.items()}
    if isinstance(x, list):
        return [_clean(v) for v in x]
    if isinstance(x, int) and abs(x) > 2**53 - 1:  # before isfinite, which cannot take a very long integer
        return str(x)
    if isinstance(x, float) and (not math.isfinite(x) or (abs(x) > 2**53 - 1 and x == int(x))):
        return str(x)
    return x


def _handler(rec: HookRecorder, token: Optional[str]):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a: Any) -> None:  # quiet
            pass

        def do_POST(self) -> None:
            self.close_connection = True
            refused = self._refuse()
            if refused:
                return self._send(*refused)
            if token and self.headers.get("Authorization") != f"Bearer {token}":
                return self._send(401, {"error": "unauthorized"})
            try:
                n = int(self.headers["Content-Length"])
                body = _clean(json.loads(self.rfile.read(n) or b"{}"))
                if self.path == "/claude-code":
                    return self._send(200, rec.claude_code(body, self.headers.get("traceparent")))
                if self.path == "/cursor":
                    return self._send(200, rec.cursor(body))
                if self.path in ("/codex", "/copilot", "/event"):
                    return self._send(200, getattr(rec, self.path[1:])(body, self.headers.get("traceparent")))
                return self._send(404, {"error": "not_found"})
            except Exception as ex:  # never break the agent because recording failed
                sys.stderr.write(f"vernot hooks: {type(ex).__name__}: {ex}\n")
                # our own plugins turn a refusal into a warning and carry on; the other tools get "no decision"
                self._send(*((500, {"error": "not_recorded"}) if self.path == "/event" else (200, {})))

        def _refuse(self) -> Optional[tuple[int, dict[str, str]]]:
            """Only a local client's JSON: a browser page (CORS simple request, DNS rebinding) is refused unsigned."""
            if self.headers.get("Origin") is not None:
                return 403, {"error": "origin_refused"}
            host = (self.headers.get("Host") or "").lower()
            name, colon, port = host.partition(":")
            if name not in ("127.0.0.1", "localhost") or (colon and not port.isdigit()):
                return 403, {"error": "host_refused"}
            if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
                return 415, {"error": "json_only"}
            n = self.headers.get("Content-Length")
            if n is None:
                return 411, {"error": "length_required"}
            if not n.strip().isdigit():
                return 400, {"error": "bad_length"}
            if int(n) > 4_000_000:
                return 413, {"error": "too_large"}
            return None

        def _send(self, code: int, obj: Any) -> None:
            b = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

    return H


def serve(rec: HookRecorder, port: int = 4322, token: Optional[str] = None) -> ThreadingHTTPServer:
    """Loopback only. Pass port=0 for a free port (`server.server_address[1]`)."""
    return ThreadingHTTPServer(("127.0.0.1", port), _handler(rec, token))


def _forward(port: int, path: str, data: bytes) -> urllib.request.Request:
    headers = {"Content-Type": "application/json"}
    tok = os.environ.get("VERNOT_HOOKS_TOKEN")
    if tok:
        headers["Authorization"] = f"Bearer {tok}"
    tp = os.environ.get("TRACEPARENT")
    if tp and read_trace_context(env={"TRACEPARENT": tp}, api=None):
        headers["traceparent"] = tp.strip()
    return urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, headers=headers)


def _post(port: int, path: str, data: bytes) -> bytes:
    """Straight to the daemon: a proxy (HTTP_PROXY or the system's settings) must never see what a tool did."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(_forward(port, path, data), timeout=5) as resp:
        return resp.read()


# ─── vernot hooks install <tool> ────────────────────────────────────────────────────────────────────────

_PLUGINS = Path(__file__).parent / "hook_plugins"
_OURS = re.compile(r"vernot\S* hooks codex$")


def _command(*args: str) -> str:
    """This install's `vernot`, by full path: the tools often start without the shell's PATH or virtualenv."""
    exe = shutil.which("vernot", path=str(Path(sys.executable).parent)) or shutil.which("vernot")
    parts = [os.path.abspath(exe)] if exe else [sys.executable, "-m", "vernot"]
    parts += ["hooks", *args]
    return _quote(parts)


def _quote(parts: list[str]) -> str:
    return subprocess.list2cmdline(parts) if os.name == "nt" else shlex.join(parts)


def _env_dir(name: str, default: Path) -> Path:
    return Path(os.environ[name]).expanduser() if os.environ.get(name) else default


def _install_codex() -> str:
    path = _env_dir("CODEX_HOME", Path.home() / ".codex") / "hooks.json"
    before = path.read_text(encoding="utf-8") if path.exists() else ""
    config = json.loads(before) if before.strip() else {}
    hooks = config.setdefault("hooks", {}) if isinstance(config, dict) else None
    if not isinstance(hooks, dict) or not all(isinstance(hooks.get(e, []), list) for e in ("PreToolUse", "PostToolUse", "SessionEnd")):
        raise ValueError("it is not a Codex hooks file")
    entry = {"hooks": [{"type": "command", "command": _command("codex"), "timeout": 10}]}
    ending = {"hooks": [{**entry["hooks"][0], "timeout": 3}]}  # the most Codex allows there
    for ev in ("PreToolUse", "PostToolUse", "SessionEnd"):
        hooks[ev] = [g for g in hooks.get(ev, []) if not _is_ours(g)] + [ending if ev == "SessionEnd" else entry]
    after = json.dumps(config, indent=2, ensure_ascii=False) + "\n"
    if after != before:
        path.parent.mkdir(parents=True, exist_ok=True)
        backup = path.with_name("hooks.json.before-vernot")
        if before and not backup.exists():
            backup.write_text(before, encoding="utf-8")
        target = path.resolve()  # a dotfiles symlink stays a symlink
        fresh = target.with_name("hooks.json.vernot-new")  # then swap it in, so a full disk cannot damage the old file
        fresh.write_text(after, encoding="utf-8")
        os.replace(fresh, target)
    return f"Added VERNOT to {path}.\nStart Codex, open /hooks and approve the three VERNOT hooks. Codex skips them until you do."


def _is_ours(group: Any) -> bool:
    hs = group.get("hooks") if isinstance(group, dict) else None
    return isinstance(hs, list) and len(hs) == 1 and isinstance(hs[0], dict) and bool(_OURS.search(str(hs[0].get("command"))))


def _install_copilot() -> str:
    path = _env_dir("COPILOT_HOME", Path.home() / ".copilot") / "hooks" / "vernot.json"
    events = ("preToolUse", "postToolUse", "postToolUseFailure", "sessionEnd")
    shell = "powershell" if os.name == "nt" else "bash"
    hooks = {ev: [{"type": "command", shell: ("& " if os.name == "nt" else "") + _command("copilot", ev), "timeoutSec": 10}] for ev in events}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"version": 1, "hooks": hooks}, indent=2) + "\n", encoding="utf-8")
    return f"Wrote {path}.\nIt applies from the next time you start Copilot CLI."


def _install_opencode() -> str:
    config = _env_dir("XDG_CONFIG_HOME", Path.home() / ".config") / "opencode"
    path = config / "plugins" / "vernot.js"
    path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(_PLUGINS / "opencode.js", path)
    return f"Wrote {path}.\nIt applies from the next time you start OpenCode."


def _install_openclaw() -> str:
    # Printed, not run: OpenClaw asks its owner to accept what a plugin can do, and that is theirs to answer.
    folder = _quote([str(_PLUGINS / "openclaw")])
    return (f"Run these two commands, then restart the OpenClaw gateway:\n  openclaw plugins install {folder} --force\n  openclaw plugins enable vernot\n\n"
            "--force confirms a plugin from your own disk. If OpenClaw stops to ask for capability consent, read what it lists, "
            "then run the first command again with --accept-capabilities.")


_INSTALL = {"codex": _install_codex, "copilot": _install_copilot, "opencode": _install_opencode, "openclaw": _install_openclaw}


def _install(tool: str) -> int:
    try:
        print(_INSTALL[tool]())
    except (OSError, ValueError) as ex:
        where = " Your hooks.json was not changed." if tool == "codex" else ""
        sys.stderr.write(f"vernot hooks: could not set up {tool}: {ex}.{where}\n")
        return 1
    print("\nKeep the recorder running while you work:\n  vernot hooks serve")
    return 0


def main(argv: list[str]) -> int:
    from .identity_file import load_or_create_identity
    cmd = argv[0] if argv else ""
    if cmd == "codex" or (cmd == "copilot" and len(argv) == 2):
        # Exit 0 whatever happens, and no output unless the agent was stopped: Copilot refuses the tool when a preToolUse hook fails.
        try:
            data = sys.stdin.buffer.read()
            if cmd == "copilot":
                data = json.dumps({**json.loads(data), "hook_event_name": argv[1]}).encode()
            out = _post(int(os.environ.get("VERNOT_HOOKS_PORT") or 4322), f"/{cmd}", data).decode()
            if '"permissionDecision": "deny"' in out:
                sys.stdout.write(out)
        except Exception as ex:
            sys.stderr.write(f"vernot hooks: not recorded ({ex})\n")
        return 0
    port = int(os.environ.get("VERNOT_HOOKS_PORT") or 4322)
    if cmd == "serve":
        d = argv[argv.index("--dir") + 1] if "--dir" in argv else str(Path.home() / ".vernot" / "trails")
        me = load_or_create_identity()
        rec = HookRecorder(Vernot(me, [public_record(me)]), d, redactable="--redactable" in argv)
        srv = serve(rec, port, os.environ.get("VERNOT_HOOKS_TOKEN"))
        print(f"vernot hooks: recording to {d} on 127.0.0.1:{port} (key {me.key_id})", file=sys.stderr)
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass
        for t in list(rec._trails.values()):
            t.close()  # not sealed: the session may go on, and the next daemon resumes its file
        return 0
    if cmd == "claude-code":
        # Command hook form: forwards the event, and TRACEPARENT when this process has one. Says something only when the agent was stopped.
        data = sys.stdin.buffer.read()
        try:
            out = _post(port, "/claude-code", data).decode()
            if json.loads(out).get("hookSpecificOutput", {}).get("permissionDecision") == "deny":
                sys.stdout.write(out)
        except Exception:
            pass
        return 0
    if cmd == "install" and len(argv) == 2 and argv[1] in _INSTALL:
        return _install(argv[1])
    if cmd == "cursor":
        data = sys.stdin.buffer.read()
        try:
            ev = str(json.loads(data or b"{}").get("hook_event_name", ""))
        except Exception:
            ev = ""
        try:
            out = _post(port, "/cursor", data).decode()
        except Exception:
            out = "{}"
        if ev.startswith("before") and '"deny"' not in out:
            # Permission hooks take only allow/deny/ask. No output and exit 1 is Cursor's documented
            # "hook failed, action proceeds": the user's own settings decide (fails closed only with failClosed).
            return 1
        sys.stdout.write(out)
        return 0
    sys.stderr.write("usage:\n  vernot hooks serve [--dir DIR] [--redactable]\n  vernot hooks install codex|copilot|opencode|openclaw\n  vernot hooks cursor   (reads a Cursor hook event on stdin)\n"
                     "  vernot hooks claude-code   (reads a Claude Code hook event on stdin, forwards TRACEPARENT if set)\n"
                     "  vernot hooks codex | copilot EVENT   (reads a hook event on stdin; `install` sets these up)\n")
    return 2
