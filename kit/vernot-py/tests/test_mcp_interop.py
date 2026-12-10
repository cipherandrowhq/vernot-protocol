# SPDX-License-Identifier: Apache-2.0
"""The MCP wrappers across languages, over real stdio: a TypeScript client (withVernot) calls a Python server
(with_vernot), and a Python client calls a TypeScript server. Tool calls, tool lists, resource reads, their
signed results, refusals and delegation grants all cross the language boundary."""
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

pytest.importorskip("mcp")
from mcp.client.session import ClientSession  # noqa: E402
from mcp.client.stdio import StdioServerParameters, stdio_client  # noqa: E402
from mcp.shared.exceptions import MCPError  # noqa: E402

from vernot import Vernot, create_identity, public_record  # noqa: E402
from vernot.bindings import ERROR_CODE, META_KEY  # noqa: E402
from vernot.delegation import issue_grant  # noqa: E402
from vernot.mcp import with_vernot  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/mcp-interop.ts"
PY_SERVER = ROOT / "kit/vernot-py/scripts/mcp_delegation_server.py"
TSX = ROOT / "node_modules/.bin/tsx"
pytestmark = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")

CASES = ["", "hybrid", "json", "hybrid,json"]


def keys(flags):
    hybrid = "hybrid" in flags
    n = 64 if hybrid else 32
    return (create_identity(hybrid, bytes([0x61]) * n), create_identity(hybrid, bytes([0x62]) * n),
            create_identity(False, bytes([0x63]) * 32))


def ts_client(case):
    r = subprocess.run([str(TSX), str(SCRIPT), "client", case, sys.executable, "-I", str(PY_SERVER), case],
                       cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def refused(m, reason=None):
    err = m.get("error") or {}
    return err.get("code") == ERROR_CODE and (reason is None or err.get("data", {}).get("vernot") == reason)


@pytest.mark.parametrize("case", CASES)
def test_typescript_client_python_server(case):
    out = ts_client(case)
    assert [t["name"] for t in out["list"]["result"]["tools"]] == ["quote"]
    assert META_KEY in out["list"]["result"]["_meta"]
    call = out["call"]["result"]
    assert call["content"][0]["text"] == "CHI-DAL: $215.00 (py)" and call["isError"] is False
    assert META_KEY in call["_meta"]
    read = out["read"]["result"]
    assert read["contents"][0]["text"] == "lanes: CHI-DAL café ✓" and META_KEY in read["_meta"]


def test_python_server_refuses_typescript_call_to_another_key():
    out = ts_client("wrongto")
    assert refused(out["call"]) and refused(out["read"]) and refused(out["list"])


def test_python_server_checks_a_typescript_grant():
    assert ts_client("grant,check")["call"]["result"]["content"][0]["text"] == "CHI-DAL: $215.00 (py)"
    assert refused(ts_client("check")["call"], "delegation_required")


async def py_client(case, delegation=False, to=None):
    flags = set(filter(None, case.split(",")))
    ts, py, person = keys(flags)
    grants = [issue_grant(person, py.key_id, ["mcp:tool:quote"])] if delegation else None
    v = Vernot(py, [public_record(ts, "ts-agent", "acme"), public_record(person, "", "acme")],
               format="json" if "json" in flags else "binary", delegation=grants)
    params = StdioServerParameters(command=str(TSX), args=[str(SCRIPT), "server", case], cwd=str(ROOT))
    out = {}
    async with stdio_client(params) as (r, w):
        async with with_vernot(r, w, v, to=to or ts.key_id) as (r2, w2):
            async with ClientSession(r2, w2) as s:
                await s.initialize()
                for name, op in [("list", s.list_tools), ("call", lambda: s.call_tool("quote", {"lane": "CHI-DAL", "miles": 100})),
                                 ("read", lambda: s.read_resource("rates://lanes"))]:
                    try:
                        out[name] = await op()
                    except MCPError as e:
                        out[name] = e
    return out


@pytest.mark.parametrize("case", CASES)
async def test_python_client_typescript_server(case):
    out = await py_client(case)
    assert [t.name for t in out["list"].tools] == ["quote"]
    assert out["call"].content[0].text == "CHI-DAL: $215.00 (ts)" and META_KEY in out["call"].meta
    assert out["read"].contents[0].text == "lanes: CHI-DAL café ✓"


async def test_typescript_server_refuses_python_call_to_another_key():
    other = create_identity(False, bytes([0x64]) * 32)
    out = await py_client("", to=other.key_id)
    assert all(isinstance(out[k], MCPError) and "vernot:" in str(out[k]) for k in ("list", "call", "read"))


async def test_typescript_server_checks_a_python_grant():
    assert (await py_client("check", delegation=True))["call"].content[0].text == "CHI-DAL: $215.00 (ts)"
    out = await py_client("check")
    assert isinstance(out["call"], MCPError) and "delegation_required" in str(out["call"])
