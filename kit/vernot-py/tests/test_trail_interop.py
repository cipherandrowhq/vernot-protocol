# SPDX-License-Identifier: Apache-2.0
"""Python and TypeScript check each other's agent trails: ML-DSA-44 and composite keys, binary and JSON."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from vernot import Vernot, create_identity
from vernot.trail import Trail, verify_trail
from vernot.verify import KeyRecord

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/trail-interop.ts"
TSX = ROOT / "node_modules/.bin/tsx"
pytestmark = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")


def tsx(*args):
    r = subprocess.run([str(TSX), str(SCRIPT), *args], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_python_verifies_typescript_trails():
    cases = tsx("sign")
    assert len(cases) == 4
    for c in cases:
        rec = KeyRecord(c["key_id"], bytes.fromhex(c["public_key"]), c["alg"], "", "", "2026-01-01T00:00:00.000Z", None, None)
        rep = verify_trail(c["records"], [rec])
        assert rep.ok and rep.records == 4, (c["hybrid"], c["format"], rep.problems)


def test_typescript_verifies_python_trails(tmp_path):
    out = []
    for hybrid in (False, True):
        for fmt in ("binary", "json"):
            me = create_identity(hybrid, bytes([0x22]) * (64 if hybrid else 32))
            t = Trail(Vernot(me, [], format=fmt))
            t.call("k", "quote", {"lane": "CHI→DAL", "miles": 1000, "rate": 2.15})
            t.result("k", "café ✓ $2150.00")
            t.handoff("triage", "pricing")
            t.output({"answer": "x" * 70_000}, agent="pricing")
            out.append({"key_id": me.key_id, "public_key": me.public_key.hex(), "alg": me.alg, "records": t.records})
    f = tmp_path / "py-trails.json"
    f.write_text(json.dumps(out))
    res = tsx("verify", str(f))
    assert all(r["ok"] and r["records"] == 4 for r in res), res
