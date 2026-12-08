# SPDX-License-Identifier: Apache-2.0
"""Python and TypeScript accept each other's delegation grant chains (spec 12.8)."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from vernot import create_identity, public_record
from vernot.delegation import issue_grant, verify_delegation
from vernot.verify import StaticKeyResolver

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/delegation-interop.ts"
TSX = ROOT / "node_modules/.bin/tsx"
pytestmark = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")
T0 = 1796551200000  # 2026-12-06T10:00:00.000Z


def keys():
    return create_identity(True, bytes([0x41]) * 64), create_identity(False, bytes([0x42]) * 32), create_identity(False, bytes([0x43]) * 32)


def tsx(*args):
    r = subprocess.run([str(TSX), str(SCRIPT), *args], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_python_checks_a_typescript_chain():
    person, agent, sub = keys()
    out = tsx("issue")
    assert out["person"] == person.key_id and out["sub"] == sub.key_id
    res = StaticKeyResolver([public_record(person), public_record(agent), public_record(sub)])
    check = lambda amount, cur="USD": verify_delegation(out["chain"], sub.key_id, {"action": "mcp:tool:transfer_funds", "args": {"amount": amount, "currency": cur}}, res, [person.key_id], at=T0 + 1000)  # noqa: E731
    assert check(500)["ok"]
    assert check(5000)["reason"] == "delegation_caveat"
    assert check(5, "EUR")["reason"] == "delegation_caveat"


def test_typescript_checks_a_python_chain(tmp_path):
    person, agent, sub = keys()
    g1 = issue_grant(person, agent.key_id, ["mcp:tool:*"], [{"type": "max", "field": "/amount", "value": 1000}],
                     principal="did:web:acme.example:users:jane", now=lambda: T0)
    g2 = issue_grant(agent, sub.key_id, ["mcp:tool:transfer_funds"], [{"type": "eq", "field": "/currency", "value": "USD"}],
                     ttl_ms=600_000, parent=g1, now=lambda: T0)
    f = tmp_path / "chain.json"
    f.write_text(json.dumps({"chain": [g1, g2]}))
    out = tsx("verify", str(f))
    assert out["ok"]["ok"] is True
    assert out["over"] == {"ok": False, "reason": "delegation_caveat", "detail": "grant 0: max"}
    assert out["eur"]["reason"] == "delegation_caveat"
