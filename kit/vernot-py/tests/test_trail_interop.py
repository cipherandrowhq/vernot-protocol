# SPDX-License-Identifier: Apache-2.0
"""Python and TypeScript check each other's agent trails: ML-DSA-44 and composite keys, binary and JSON."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from vernot import Vernot, create_identity, public_record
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


def test_redactable_trails_match_typescript(tmp_path):
    from vernot.trail import redact_trail, value_digest
    got = tsx("redactable")
    # Same salted digest on both sides.
    assert value_digest({"amount": 2150.5, "to": "café ✓"}, "00112233445566778899aabbccddeeff") == got["digest"]
    for c in got["cases"]:
        rec = KeyRecord(c["key_id"], bytes.fromhex(c["public_key"]), c["alg"], "", "", "2026-01-01T00:00:00.000Z", None, None)
        assert verify_trail(c["records"], [rec], require_sealed=True).ok
        assert verify_trail(redact_trail(c["records"]), [rec], require_sealed=True).ok
    out = []
    for hybrid in (False, True):
        for fmt in ("binary", "json"):
            me = create_identity(hybrid, bytes([0x25]) * (64 if hybrid else 32))
            t = Trail(Vernot(me, [], format=fmt), redactable=True)
            t.call("k", "pay", {"amount": 10})
            t.result("k", "ok")
            t.output("done")
            t.seal()
            base = {"key_id": me.key_id, "public_key": me.public_key.hex(), "alg": me.alg, "require_sealed": True}
            out.append({**base, "records": t.records})
            out.append({**base, "records": redact_trail(t.records)})
    f = tmp_path / "py-redactable.json"
    f.write_text(json.dumps(out))
    res = tsx("verify", str(f))
    assert all(r["ok"] and r["sealed"] for r in res), res


def _keyrecs(c):
    return [KeyRecord(k["key_id"], bytes.fromhex(k["public_key"]), k["alg"], "", "", "2026-01-01T00:00:00.000Z", None, None) for k in c["keys"]]


def test_approved_trails_interop(tmp_path):
    from vernot.approval import sign_approval
    from vernot.delegation import issue_grant
    from vernot.provenance import model_provenance
    for c in tsx("approved"):
        rep = verify_trail(c["records"], _keyrecs(c), c["key_id"], require_sealed=True,
                           approvals={"approvers": c["approvers"], "require": c["require"]})
        assert rep.ok, (c["hybrid"], c["format"], rep.problems)
        assert rep.approvals[0]["verified"] and rep.approvals[0]["decision"] == "approved"
        assert rep.models[0]["model"] == "claude-opus-5-5"
    out = []
    for hybrid in (False, True):
        for fmt in ("binary", "json"):
            me = create_identity(hybrid, bytes([0x29]) * (64 if hybrid else 32))
            jane = create_identity(not hybrid, bytes([0x2A]) * (32 if hybrid else 64))
            app = create_identity(False, bytes([0x2B]) * 32)
            model = model_provenance("anthropic", "claude-opus-5-5", system_prompt="café ✓")
            t = Trail(Vernot(me, [], format=fmt, model=model))
            call = t.call("k", "transfer_funds", {"to": "acct_9", "amount": 900})
            chain = [issue_grant(jane, app.key_id, ["approve:mcp:tool:*"], principal="mailto:jane@acme.example")] if hybrid else None
            a = sign_approval(app if hybrid else jane, me.key_id, "mcp:tool:transfer_funds", call["wire_sha256"], trail=t.trail_id,
                              reason="ok ✓", method="passkey", ttl_ms=600_000, chain=chain)
            t.approval("k", a)
            t.result("k", {"ok": True})
            t.seal()
            keys = [{"key_id": x.key_id, "public_key": x.public_key.hex(), "alg": x.alg} for x in (me, jane, app)]
            out.append({"key_id": me.key_id, "public_key": me.public_key.hex(), "alg": me.alg, "records": t.records, "keys": keys,
                        "approvers": [jane.key_id], "require": ["transfer_funds"], "require_sealed": True})
    f = tmp_path / "py-approved.json"
    f.write_text(json.dumps(out))
    res = tsx("verify", str(f))
    assert all(r["ok"] and r["sealed"] and r["approvals"][0]["verified"] and r["models"] for r in res), res


def test_python_resumes_a_typescript_trail_and_typescript_resumes_a_python_trail(tmp_path):
    for c in tsx("resume-sign"):
        me = create_identity(c["hybrid"], bytes([0x2A]) * (64 if c["hybrid"] else 32))
        assert me.key_id == c["key_id"]
        v = Vernot(me, [public_record(me)], format=c["format"])
        t = Trail.resume(v, c["records"])
        t.result(t.open_calls[0], "paid")
        t.seal()
        rep = verify_trail(t.records, [public_record(me)], require_sealed=True)
        assert rep.ok and rep.records == 5 and rep.unanswered_calls == [], (c["hybrid"], c["format"], rep.problems)
    out = []
    for hybrid in (False, True):
        for fmt in ("binary", "json"):
            me = create_identity(hybrid, bytes([0x2B]) * (64 if hybrid else 32))
            t = Trail(Vernot(me, [public_record(me)], format=fmt))
            t.call("k", "quote", {"lane": "CHI→DAL"})
            t.result("k", "ok")
            t.call("open", "pay", {"amount": 5})
            out.append({"hybrid": hybrid, "format": fmt, "records": t.records})
    f = tmp_path / "py-open.json"
    f.write_text(json.dumps(out))
    res = tsx("resume-continue", str(f))
    assert all(r["ok"] and r["records"] == 5 and r["unanswered"] == [] for r in res), res
