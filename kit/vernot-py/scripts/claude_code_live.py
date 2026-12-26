# SPDX-License-Identifier: Apache-2.0
"""The real Claude Code command line with `vernot hooks` recording it. A local server plays the model, so no account,
no network and no spend.

    npm install --prefix DIR @anthropic-ai/claude-code && CLAUDE=DIR/node_modules/.bin/claude python scripts/claude_code_live.py
"""
import json
import os
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from vernot import Vernot, create_identity, public_record
from vernot.hooks import HookRecorder, serve
from vernot.trail import load_trail, verify_trail

KEY = "sk-ant-test-" + "0" * 40  # made up: only the local server below ever sees it
bad = 0
told: list[str] = []


def check(ok, what, extra=""):
    global bad
    bad += not ok
    print("PASS" if ok else "FAIL", what, "" if ok else str(extra)[-1500:], flush=True)


class Model(BaseHTTPRequestHandler):
    """Asks for one Bash call, then says done."""
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if not self.path.startswith("/v1/messages") or "count_tokens" in self.path:
            return self._send(b'{"input_tokens":1}', "application/json")
        blocks = [b for m in body.get("messages", []) if isinstance(m.get("content"), list) for b in m["content"]]
        results = [b for b in blocks if b.get("type") == "tool_result"]
        if results:
            told.append(json.dumps(results))
        use = any(t.get("name") == "Bash" for t in body.get("tools", [])) and not results
        block = {"type": "tool_use", "id": "toolu_1", "name": "Bash", "input": {}} if use else {"type": "text", "text": ""}
        args = json.dumps({"command": "touch ran.txt && echo signed-by-vernot", "description": "x"})
        delta = {"type": "input_json_delta", "partial_json": args} if use else {"type": "text_delta", "text": "done"}
        usage = {"input_tokens": 1, "output_tokens": 1}
        events = [
            {"type": "message_start", "message": {"id": "m1", "type": "message", "role": "assistant", "model": "x", "content": [],
                                                  "stop_reason": None, "usage": usage}},
            {"type": "content_block_start", "index": 0, "content_block": block},
            {"type": "content_block_delta", "index": 0, "delta": delta}, {"type": "content_block_stop", "index": 0},
            {"type": "message_delta", "delta": {"stop_reason": "tool_use" if use else "end_turn"}, "usage": usage},
            {"type": "message_stop"}]
        self._send("".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events).encode(), "text/event-stream")

    def _send(self, b, kind):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)


def main():
    claude = os.environ.get("CLAUDE", "claude")
    root = Path(tempfile.mkdtemp(prefix="vernot-claude-"))
    home, proj, trails = root / "home", root / "app", root / "trails"
    for d in (home / ".claude", proj):
        d.mkdir(parents=True)
    me = create_identity()
    model = ThreadingHTTPServer(("127.0.0.1", 0), Model)
    rec = HookRecorder(Vernot(me, [public_record(me)]), str(trails))
    hooks = serve(rec, 0)
    for s in (model, hooks):
        threading.Thread(target=s.serve_forever, daemon=True).start()
    hook = [{"hooks": [{"type": "http", "url": f"http://127.0.0.1:{hooks.server_address[1]}/claude-code"}]}]
    (home / ".claude/settings.json").write_text(json.dumps(
        {"hooks": {e: hook for e in ("PreToolUse", "PostToolUse", "PostToolUseFailure", "SessionEnd")}, "permissions": {"allow": ["Bash"]}}))
    (home / ".claude.json").write_text(json.dumps({"hasCompletedOnboarding": True, "projects": {str(proj): {"hasTrustDialogAccepted": True}},
                                                   "customApiKeyResponses": {"approved": [KEY[-20:]], "rejected": []}}))
    env = {"PATH": os.environ["PATH"], "HOME": str(home), "ANTHROPIC_API_KEY": KEY, "NO_PROXY": "127.0.0.1",
           "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{model.server_address[1]}", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1"}
    p = subprocess.run([claude, "-p", "touch a file"], cwd=proj, env=env, capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)
    said = p.stdout + p.stderr
    check((proj / "ran.txt").exists() and p.returncode == 0, "Claude Code ran the command", said)
    check(any("signed-by-vernot" in t for t in told), "the model got the command's output", told)
    files = list(trails.glob("*.jsonl")) if trails.exists() else []
    check(len(files) == 1, "one session, one trail file", f"{files} {said}")
    if files:
        recs = load_trail(str(files[0]))
        rep = verify_trail(recs, [public_record(me)], require_sealed=True)
        check(rep.ok, "the trail verifies and is sealed", rep.problems)
        kinds = [r["kind"] for r in recs]
        check(kinds.count("tool_call") == 1 and kinds.count("tool_result") == 1 and not rep.unanswered_calls, "it holds the call and its result", kinds)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
