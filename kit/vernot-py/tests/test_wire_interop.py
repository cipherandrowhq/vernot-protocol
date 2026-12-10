# SPDX-License-Identifier: Apache-2.0
"""Live MCP and A2A sessions across languages: the Python wrapper on one side, the TypeScript
wrapper on the other, over a real transport (stdio for MCP, HTTP for A2A). Both directions.
Needs the TypeScript checkout (npm ci at the repo root)."""
import json
import shutil
import socket
import subprocess
import sys
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
import pytest
from mcp.client.session import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client

from vernot import Vernot, create_identity, public_record
from vernot.a2a import VernotA2AMiddleware, VernotA2ATransport
from vernot.bindings import META_KEY
from vernot.mcp import with_vernot

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/wire-interop.ts"
PY_SERVER = ROOT / "kit/vernot-py/scripts/mcp_stdio_server.py"
TSX = ROOT / "node_modules/.bin/tsx"
pytestmark = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")

PY = create_identity(seed=bytes([0x62]) * 32)
TS = create_identity(seed=bytes([0x61]) * 32)


def tsx(*args, timeout=60):
    r = subprocess.run([str(TSX), str(SCRIPT), *args], cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout.strip().splitlines()[-1])


# ─── MCP: Python client, TypeScript server ─────────────────────────────────


async def call_ts_server(fmt="binary", signed=True):
    params = StdioServerParameters(command=str(TSX), args=[str(SCRIPT), "mcp-server", "--format", fmt], cwd=str(ROOT))
    async with stdio_client(params) as (read, write):
        if signed:
            cm = with_vernot(read, write, Vernot(PY, [public_record(TS)], format=fmt), to=TS.key_id)
        else:
            @asynccontextmanager
            async def plain():
                yield read, write
            cm = plain()
        async with cm as (r, w):
            async with ClientSession(r, w) as session:
                await session.initialize()
                try:
                    tools = await session.list_tools()
                    res = await session.call_tool("quote", {"lane": "CHI-DAL", "miles": 100})
                    return "ok", tools, res
                except Exception as e:  # McpError on refusal
                    return "error", None, e


@pytest.mark.parametrize("fmt", ["binary", "json"])
async def test_python_client_typescript_server(fmt):
    kind, tools, res = await call_ts_server(fmt)
    assert kind == "ok", res
    assert [t.name for t in tools.tools] == ["quote"]  # TypeScript signed the list, Python bound it
    assert res.content[0].text == "ts ran quote: CHI-DAL $215.00"  # TypeScript ran the tool with Python's signed arguments
    assert res.meta and META_KEY in res.meta  # and signed the result, which Python verified


async def test_typescript_server_refuses_unsigned_python_client():
    kind, _, err = await call_ts_server(signed=False)
    assert kind == "error" and "vernot: signature_required" in str(err)


# ─── MCP: TypeScript client, Python server ─────────────────────────────────


@pytest.mark.parametrize("fmt", ["binary", "json"])
def test_typescript_client_python_server(fmt):
    out = tsx("mcp-client", sys.executable, str(PY_SERVER), "--format", fmt)
    assert [t["name"] for t in out["list"]["tools"]] == ["quote"]  # Python signed the list, TypeScript bound it
    assert out["call"]["content"][0]["text"] == "py ran quote: CHI-DAL $215.00"
    assert META_KEY in out["call"]["_meta"]


def test_python_server_refuses_unsigned_typescript_client():
    out = tsx("mcp-client", sys.executable, str(PY_SERVER), "--unsigned")
    # Same rule both sides: an unsigned tools/list gets the plain list, an unsigned call is refused.
    assert "vernot/envelope" not in (out["list"].get("_meta") or {})
    assert out["call"]["code"] == -32050 and "signature_required" in out["call"]["message"]


# ─── A2A: Python client, TypeScript agent ──────────────────────────────────


@pytest.fixture
def ts_agent():
    p = subprocess.Popen([str(TSX), str(SCRIPT), "a2a-server"], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        port = json.loads(p.stdout.readline())["port"]
        yield f"http://127.0.0.1:{port}/"
    finally:
        p.stdin.close()
        try:
            p.wait(5)
        except subprocess.TimeoutExpired:
            p.kill()


def send_req(method, mid="m-py-1"):
    return {"jsonrpc": "2.0", "id": 7, "method": method,
            "params": {"message": {"kind": "message", "messageId": mid, "role": "ROLE_USER", "parts": [{"text": "CHI-DAL"}]}}}


async def test_python_client_typescript_agent_send(ts_agent):
    t = VernotA2ATransport(Vernot(PY, [public_record(TS)]), to=TS.key_id)
    async with httpx.AsyncClient(transport=t) as http:
        body = (await http.post(ts_agent, json=send_req("message/send"))).json()
    task = body["result"]
    assert task["status"]["message"]["parts"][0]["text"] == "ts quote for CHI-DAL: $2.15/mi"
    assert META_KEY in task["status"]["message"]["metadata"] and META_KEY in task["artifacts"][0]["metadata"]


async def test_python_client_typescript_agent_stream(ts_agent):
    t = VernotA2ATransport(Vernot(PY, [public_record(TS)]), to=TS.key_id)
    events = []
    async with httpx.AsyncClient(transport=t) as http:
        async with http.stream("POST", ts_agent, json=send_req("message/stream", "m-py-2")) as r:
            async for line in r.aiter_lines():
                if line.startswith("data:"):
                    events.append(json.loads(line[5:]))
    assert all("result" in e for e in events), events  # every TypeScript-signed item passed Python's stream checks
    assert [e["result"]["kind"] for e in events] == ["status-update", "artifact-update", "artifact-update", "status-update"]


async def test_typescript_agent_refuses_unsigned_python_client(ts_agent):
    async with httpx.AsyncClient() as http:
        body = (await http.post(ts_agent, json=send_req("message/send", "m-py-3"))).json()
    assert body["error"]["code"] == -32050


# ─── A2A: TypeScript client, Python agent ──────────────────────────────────


def py_agent_app():
    from test_a2a import agent_app  # the same minimal agent the Python-only tests use
    return VernotA2AMiddleware(agent_app([]), Vernot(PY, [public_record(TS)]))


@pytest.fixture
def py_agent():
    import uvicorn
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(py_agent_app(), host="127.0.0.1", port=port, log_level="warning"))
    th = threading.Thread(target=server.run, daemon=True)
    th.start()
    for _ in range(100):
        if server.started:
            break
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port}/"
    server.should_exit = True
    th.join(5)


def test_typescript_client_python_agent_send(py_agent):
    out = tsx("a2a-client", py_agent, "send")
    task = out["body"]["result"]
    assert task["status"]["message"]["parts"][0]["text"] == "quote for CHI-DAL: $2.15/mi"
    assert task["artifacts"][0]["parts"][0]["data"] == {"rate_per_mile": 2.15}


def test_typescript_client_checks_python_signed_stream(py_agent):
    out = tsx("a2a-client", py_agent, "stream")
    events = out["events"]
    assert all("result" in e for e in events), events  # every Python-signed item passed TypeScript's stream checks
    assert [e["result"]["kind"] for e in events] == ["status-update", "artifact-update", "artifact-update", "status-update"]


def test_python_agent_refuses_unsigned_typescript_client(py_agent):
    out = tsx("a2a-client", py_agent, "send", "--unsigned")
    assert out["body"]["error"]["code"] == -32050
