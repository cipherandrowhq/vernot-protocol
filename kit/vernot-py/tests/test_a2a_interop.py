# SPDX-License-Identifier: Apache-2.0
"""The A2A wrappers across languages, over real HTTP: a TypeScript client (vernotFetch) calls a Python agent
(VernotA2AMiddleware around a2a-sdk), and a Python client (VernotA2ATransport) calls a TypeScript agent
(withVernotA2A). Sends, task reads, signed SSE streams, the signer header, refusals and delegation grants
all cross the language boundary."""
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

pytest.importorskip("a2a")
import httpx  # noqa: E402

from vernot import Vernot, create_identity, public_record  # noqa: E402
from vernot.a2a import VernotA2ATransport  # noqa: E402
from vernot.bindings import ERROR_CODE, META_KEY  # noqa: E402
from vernot.delegation import issue_grant  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/a2a-interop.ts"
PY_SERVER = ROOT / "kit/vernot-py/scripts/a2a_http_server.py"
TSX = ROOT / "node_modules/.bin/tsx"
pytestmark = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")

CASES = ["", "hybrid", "json", "hybrid,json"]


def keys(flags):
    hybrid = "hybrid" in flags
    n = 64 if hybrid else 32
    return (create_identity(hybrid, bytes([0x71]) * n), create_identity(hybrid, bytes([0x72]) * n),
            create_identity(False, bytes([0x73]) * 32))


class Served:
    """Starts a server process that prints {"url"} and serves until its stdin closes."""

    def __init__(self, cmd):
        self.p = subprocess.Popen(cmd, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        line = self.p.stdout.readline()
        if not line:
            raise AssertionError(self.p.stderr.read())
        self.url = json.loads(line)["url"]

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.p.stdin.close()
        try:
            self.p.wait(10)
        except subprocess.TimeoutExpired:
            self.p.kill()


def refused(body, reason=None):
    err = (body or {}).get("error") or {}
    return err.get("code") == ERROR_CODE and (reason is None or (err.get("data") or {}).get("vernot") == reason)


def text_of(parts):
    return "".join(p["text"] for p in parts)


def ts_client(case):
    with Served([sys.executable, "-I", str(PY_SERVER), case]) as s:
        r = subprocess.run([str(TSX), str(SCRIPT), "client", case, s.url], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def check_agent_replies(out, who, signer):
    task = out["send"]["result"]["task"]
    assert task["status"]["state"] == "TASK_STATE_COMPLETED"
    assert task["status"]["message"]["parts"][0]["text"] == f"done for {signer[:8]}"
    assert META_KEY in task["status"]["message"]["metadata"]
    assert text_of(task["artifacts"][0]["parts"]) == f"CHI-DAL $2.15/mi ({who})"
    assert "history" not in task  # unsigned, so dropped by a client that requires signatures
    got = out["get"]
    assert "error" not in got, got
    got = got["result"]
    assert got["id"] == task["id"] and got["status"]["message"]["parts"][0]["text"] == f"done for {signer[:8]}"
    events = out["stream"]
    assert not any("error" in e for e in events), events
    arts = [e["result"]["artifactUpdate"]["artifact"] for e in events if "artifactUpdate" in e["result"]]
    assert "".join(text_of(a["parts"]) for a in arts) == f"CHI-DAL $2.15/mi ({who})"
    assert events[-1]["result"]["statusUpdate"]["status"]["message"]["parts"][0]["text"] == f"done for {signer[:8]}"


@pytest.mark.parametrize("case", CASES)
def test_typescript_client_python_agent(case):
    ts, _, _ = keys(set(filter(None, case.split(","))))
    check_agent_replies(ts_client(case), "py", ts.key_id)


def test_python_agent_refuses_typescript_message_to_another_key():
    out = ts_client("wrongto")
    assert refused(out["send"]) and out["get"] is None
    assert refused(out["stream"][0] if isinstance(out["stream"], list) else out["stream"])


def test_python_agent_checks_a_typescript_grant():
    ts, _, _ = keys(set())
    check_agent_replies(ts_client("grant,check"), "py", ts.key_id)
    assert refused(ts_client("check")["send"], "delegation_required")


async def py_client(case, delegation=False, to=None):
    flags = set(filter(None, case.split(",")))
    ts, py, person = keys(flags)
    grants = [issue_grant(person, py.key_id, ["a2a:*"])] if delegation else None
    v = Vernot(py, [public_record(ts, "ts-agent", "acme"), public_record(person, "", "acme")],
               format="json" if "json" in flags else "binary", delegation=grants)
    out = {}
    with Served([str(TSX), str(SCRIPT), "server", case]) as s:
        async with httpx.AsyncClient(transport=VernotA2ATransport(v, to=to or ts.key_id)) as http:
            def rpc(i, method, params):
                return {"jsonrpc": "2.0", "id": i, "method": method, "params": params}
            msg = lambda mid: {"message": {"messageId": f"{mid}-{time.time_ns()}", "role": "ROLE_USER", "parts": [{"text": "CHI-DAL"}]}}  # noqa: E731
            out["send"] = (await http.post(s.url, json=rpc(1, "SendMessage", msg("m1")))).json()
            tid = ((out["send"].get("result") or {}).get("task") or {}).get("id")
            out["get"] = (await http.post(s.url, json=rpc(2, "GetTask", {"id": tid}))).json() if tid else None
            async with http.stream("POST", s.url, json=rpc(3, "SendStreamingMessage", msg("m2"))) as res:
                sse = "text/event-stream" in res.headers.get("content-type", "")
                raw = "".join([c async for c in res.aiter_text()])
            blocks = [b for b in raw.replace("\r\n", "\n").split("\n\n") if b.strip()]
            out["stream"] = ([json.loads("\n".join(ln[5:].strip() for ln in b.split("\n") if ln.startswith("data:"))) for b in blocks]
                             if sse else [json.loads(raw)])
    return out, py


@pytest.mark.parametrize("case", CASES)
async def test_python_client_typescript_agent(case):
    out, py = await py_client(case)
    check_agent_replies(out, "ts", py.key_id)


async def test_typescript_agent_refuses_python_message_to_another_key():
    other = create_identity(False, bytes([0x74]) * 32)
    out, _ = await py_client("", to=other.key_id)
    assert refused(out["send"]) and refused(out["stream"][0])


async def test_typescript_agent_checks_a_python_grant():
    out, py = await py_client("check", delegation=True)
    check_agent_replies(out, "ts", py.key_id)
    out, _ = await py_client("check")
    assert refused(out["send"], "delegation_required")
