# SPDX-License-Identifier: Apache-2.0
"""Python and TypeScript verify each other's signatures (NQ2, NQ4, NQ5-7, SJ1 with ML-DSA-44, the composite key, ML-DSA-65/87 and SLH-DSA), TypeScript opens Python's BQE,
verifies Python's NQ3 and BQE suite 0x04 (HashML-DSA-44), and verifies Python's NB batch and NS stream wires."""
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from vernot import Vernot, create_identity, public_record
from vernot.jcs import jcs

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/interop.ts"
TSX = ROOT / "node_modules/.bin/tsx"
pytestmark = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")
NOW = lambda: 1796385601000  # 2026-12-04T12:00:01.000Z  # noqa: E731


SEEDS = {"44": (0x11, 0x12), "hybrid": (0x31, 0x32), "65": (0x51, 0x52), "87": (0x71, 0x72), "slh": (0x91, 0x92)}
ALG = {"65": "ML-DSA-65", "87": "ML-DSA-87", "slh": "SLH-DSA-SHAKE-128f"}


def ids(kind):
    """kind: "44", "hybrid", "65" or "87" (True/False still mean hybrid/44)."""
    if kind is True or kind is False:
        kind = "hybrid" if kind else "44"
    hybrid = kind == "hybrid"
    n = 64 if hybrid else 48 if kind == "slh" else 32
    a, b = SEEDS[kind]
    alg = ALG.get(kind, "ML-DSA-44")
    return create_identity(hybrid, bytes([a]) * n, alg=alg), create_identity(hybrid, bytes([b]) * n, alg=alg)


def msg(alg, fmt):
    return {"id": f"msg_interop_{alg}_{fmt}", "type": "deal_proposal", "content": "Rate CHI→DAL: $2.15/mi, café ✓",
            "confidence": 0.875, "metadata": {"rate_per_mile": "2.15", "zeta": "last", "alpha": "first"},
            "timestamp": "2026-12-04T12:00:00.000Z", "signature": ""}


def tsx(*args):
    r = subprocess.run([str(TSX), str(SCRIPT), *args], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_python_verifies_typescript():
    cases = tsx("sign")
    assert [c["kind"] for c in cases] == ["44", "44", "hybrid", "hybrid", "65", "65", "87", "87", "slh", "slh"]
    for c in cases:
        ts, py = ids(c["kind"])
        v = Vernot(py, [public_record(ts)], format=c["format"], now=NOW)
        r = v.verify(c["env"], any_sender=True)
        assert r.verified, (c["hybrid"], c["format"], r.reject_reason)
        assert jcs({**r.msg, "signature": ""}) == jcs({**c["msg"], "signature": ""})


def test_typescript_verifies_python(tmp_path):
    out = []
    for kind in ("44", "hybrid", "65", "87", "slh"):
        for fmt in ("binary", "json"):
            ts, py = ids(kind)
            m = msg(py.alg, fmt)
            out.append({"hybrid": kind == "hybrid", "kind": kind, "format": fmt, "msg": m, "env": Vernot(py, [public_record(ts)], format=fmt, now=NOW).sign(m, ts.key_id)})
    f = tmp_path / "py.json"
    f.write_text(json.dumps(out))
    res = tsx("verify", str(f))
    assert [(r["hybrid"], r["format"]) for r in res] == [(o["hybrid"], o["format"]) for o in out]
    for r in res:
        assert r["verified"] and r["same"], r
    assert [r["envelopeFormat"] for r in res] == ["NQ2", "SJ1", "NQ4", "SJ1", "NQ5", "SJ1", "NQ6", "SJ1", "NQ7", "SJ1"]


def test_typescript_opens_python_bqe(tmp_path):
    from vernot import bqe
    xw = bqe.XWingKey(bytes([0x41]) * 32)
    out = []
    for hybrid in (False, True):
        _, py = ids(hybrid)
        m = msg(py.alg, "bqe")
        env = Vernot(py, [], now=NOW).encrypt(m, xw.public_key)
        import base64
        wire = base64.urlsafe_b64decode(env["wire"] + "=" * (-len(env["wire"]) % 4))
        out.append({"hybrid": hybrid, "wire_b64": base64.b64encode(wire).decode(), "msg": m})
    f = tmp_path / "bqe.json"
    f.write_text(json.dumps(out))
    res = tsx("bqe", str(f))
    assert [(r["hybrid"], r["suite"]) for r in res] == [(False, 3), (True, 5)]
    for r in res:
        assert r["verified"] and r["same"], r


def test_typescript_verifies_python_prehash(tmp_path):
    import base64
    from vernot import bqe
    from vernot.verify import NQ3, encode_nq
    ts, py = ids("44")
    xw = bqe.XWingKey(bytes([0x41]) * 32)
    m_nq3, m_bqe4 = msg(py.alg, "nq3"), {**msg(py.alg, "bqe4"), "id": "msg_interop_bqe4"}
    nq3 = encode_nq(m_nq3, py.secret_key, py.public_key, ts.key_id, NQ3)
    bqe4 = base64.urlsafe_b64decode((w := Vernot(py, [], now=NOW).encrypt(m_bqe4, xw.public_key, suite=0x04)["wire"]) + "=" * (-len(w) % 4))
    out = [{"wire_b64": base64.b64encode(nq3).decode(), "msg": m_nq3}, {"wire_b64": base64.b64encode(bqe4).decode(), "msg": m_bqe4}]
    f = tmp_path / "prehash.json"
    f.write_text(json.dumps(out))
    res = tsx("prehash", str(f))
    assert [(r["version"], r["suite"]) for r in res] == [(0x12, None), (0x08, 0x04)]
    for r in res:
        assert r["verified"] and r["same"], r


def test_typescript_verifies_python_batch_and_stream(tmp_path):
    import base64
    out = []
    for kind in ("44", "hybrid"):
        ts, py = ids(kind)
        msgs = [{**msg(py.alg, f"nb{k}"), "id": f"msg_interop_{kind}_nbns_{k}"} for k in range(3)]
        v = Vernot(py, [public_record(ts)], now=NOW)
        batch = v.sign_batch([(m, ts.key_id) for m in msgs])
        s = v.open_stream(ts.key_id)
        records = [s.open()]
        for m in msgs:
            records += s.frame(m)
        records.append(s.end())
        out.append({"kind": kind, "msgs": msgs, "batch_b64": [base64.b64encode(w).decode() for w in batch],
                    "stream_b64": [base64.b64encode(r).decode() for r in records]})
    f = tmp_path / "nbns.json"
    f.write_text(json.dumps(out))
    res = tsx("nbns", str(f))
    assert [r["kind"] for r in res] == ["44", "hybrid"]
    for r in res:
        assert len(r["batch"]) == 3
        for b in r["batch"]:
            assert b["verified"] and b["same"], (r["kind"], b)
        assert r["stream"] == {"delivered": 3, "error": None, "ended": True, "same": True}, (r["kind"], r["stream"])
