# SPDX-License-Identifier: Apache-2.0
"""Python checks receipts made by the TypeScript receipt log (spec 10.4), offline.

scripts/receipt-interop.ts runs a real receipt log and prints: receipts for NQ2, NQ3, NQ v1,
BQE suites 0x03 / 0x04 and a blind request; batched receipts; tampered receipts with the TypeScript verdict for
each; checkpoints with consistency proofs; and RFC 9162 proofs over a 17-leaf tree.
"""
import base64
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from vernot.receipts import (
    EMPTY_ROOT, PinnedCheckpoint, TrustedLog, leaf_hash, log_id_of, verify_checkpoint, verify_consistency,
    verify_inclusion, verify_receipt,
)
from vernot.verify import KeyRecord, StaticKeyResolver, from_b64url, sha256_hex

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/receipt-interop.ts"
TSX = ROOT / "node_modules/.bin/tsx"
pytestmark = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")
FORMATS = ["NQ", "NQ2", "NQ3", "BQE3", "BQE4"]


@pytest.fixture(scope="module")
def ts():
    r = subprocess.run([str(TSX), str(SCRIPT)], cwd=ROOT, capture_output=True, text=True, timeout=180)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def b64(s):
    return base64.b64decode(s)


def rec(pk, revoked_at=None, formats=FORMATS):
    return KeyRecord(sha256_hex(pk), pk, "ML-DSA-44", "a", "o", "2026-12-01T00:00:00.000Z", None, revoked_at, formats)


def options(ts, opt=None):
    o = opt or {}
    sender, attester, log_pk = b64(ts["sender_pk"]), b64(ts["attester_pk"]), b64(ts["log_pk"])
    pin = ts["pin"]
    kw = {
        "resolver": StaticKeyResolver([rec(attester, o.get("attesterRevokedAt"))]),
        "logs": [TrustedLog(log_pk, ts["origin"], o.get("logRevokedAt"))],
        "signer_resolver": None if o.get("signer") is False else StaticKeyResolver(
            [rec(sender, o.get("signerRevokedAt"), o.get("signerFormats", FORMATS))]),
        "skip_signer_check": bool(o.get("skip")),
        "rule_set": o.get("ruleSet"),
        "pinned": [PinnedCheckpoint(pin["log_id"], pin["size"], b64(pin["root"]), pin["time"])] if o.get("pin") else None,
        "mmd_ms": o.get("mmdMs"),
        "require_anchor": bool(o.get("requireAnchor")),
    }
    return kw


def test_python_verifies_typescript_receipts(ts):
    names = [r["name"] for r in ts["receipts"]]
    assert names == ["nq2", "nq3", "nq1", "bqe3", "bqe4", "blind", "nq2_latest"]
    for r in ts["receipts"]:
        wires = [b64(r["wire_b64"])] + ([b64(r["full_wire_b64"])] if "full_wire_b64" in r else [])
        for w in wires:  # a blind receipt checks against the blind request and against the full wire
            v = verify_receipt(r["receipt"], w, **options(ts))
            assert v.ok, (r["name"], v.reason)
            assert v.all_passed and v.signer_key_checked and v.historical
            assert v.log_index == r["receipt"]["attestation"]["log_index"]
            assert v.tree_size == r["receipt"]["inclusion"]["tree_size"]
            assert v.trusted_time >= v.attested_at


def test_python_verifies_typescript_batch_receipts(ts):
    """Batched receipts (one attester signature over a batch root) verify like single ones. The log
    turns batching off by default; 0.2.0 verifiers accept them so it can be turned on later."""
    assert [r["name"] for r in ts["batch_receipts"]] == ["batch_0", "batch_1", "batch_2"]
    for r in ts["batch_receipts"]:
        assert "batch" in r["receipt"] and "signature" not in r["receipt"]
        v = verify_receipt(r["receipt"], b64(r["wire_b64"]), **options(ts))
        assert v.ok, (r["name"], v.reason)
        assert v.all_passed and v.signer_key_checked


def test_same_verdict_as_typescript(ts):
    assert len(ts["verdicts"]) >= 36
    assert sum(c["name"].startswith("batch_") for c in ts["verdicts"]) >= 11
    for c in ts["verdicts"]:
        v = verify_receipt(c["receipt"], b64(c["wire_b64"]), **options(ts, c["opt"]))
        assert (v.ok, v.reason) == (c["ok"], c["reason"]), c["name"]


def test_checkpoints_and_consistency(ts):
    log_pk, origin = b64(ts["log_pk"]), ts["origin"]
    roots = {}
    for c in ts["checkpoints"]:
        cp = verify_checkpoint(c["note"], log_pk, origin)
        assert cp is not None and cp.size == c["size"] and cp.origin == origin
        roots[cp.size] = cp.root
        assert verify_checkpoint(c["note"], log_pk, origin + "x") is None
        assert verify_checkpoint(c["note"], b64(ts["attester_pk"]), origin) is None
        assert verify_checkpoint(c["note"].replace(f"\n{c['size']}\n", f"\n{c['size'] + 1}\n", 1), log_pk, origin) is None
    assert log_id_of(log_pk) == ts["receipts"][0]["receipt"]["attestation"]["log_id"]
    for c in ts["consistency"]:
        proof = [from_b64url(h) for h in c["proof"]]
        assert verify_consistency(c["first"], c["second"], roots[c["first"]], roots[c["second"]], proof), c
        if c["first"] < c["second"]:
            assert not verify_consistency(c["first"], c["second"], roots[c["second"]], roots[c["second"]], proof)


def test_rfc9162_proofs_match(ts):
    m = ts["merkle"]
    roots = [from_b64url(r) for r in m["roots"]]
    assert roots[0] == EMPTY_ROOT
    for c in m["inclusion"]:
        proof = [from_b64url(h) for h in c["proof"]]
        leaf = leaf_hash(bytes([c["index"]]))
        assert verify_inclusion(leaf, c["index"], c["size"], proof, roots[c["size"]]), c
        assert not verify_inclusion(leaf_hash(b"\xff"), c["index"], c["size"], proof, roots[c["size"]])
        if proof:
            assert not verify_inclusion(leaf, c["index"], c["size"], proof[:-1], roots[c["size"]])
    for c in m["consistency"]:
        proof = [from_b64url(h) for h in c["proof"]]
        f, s = c["first"], c["second"]
        assert verify_consistency(f, s, roots[f], roots[s], proof), c
        if 0 < f < s:
            assert not verify_consistency(f, s, roots[f], roots[s - 1] if s - 1 != f else EMPTY_ROOT, proof)
            bad = [bytes(32)] + proof[1:] if proof else [bytes(32)]
            assert not verify_consistency(f, s, roots[f], roots[s], bad)


def test_attester_record_as_the_service_serves_it(ts):
    """The attester key read from GET /api/vernot/public-keys/<id> (standard base64, no owner) or
    from its ?signed=1 record (base64url, finite expires_at) checks a receipt like a pinned key."""
    attester = b64(ts["attester_pk"])
    kid = sha256_hex(attester)
    views = [
        {"key_id": kid, "public_key_b64": base64.b64encode(attester).decode(), "algorithm": "ML-DSA-44",
         "agent_id": f"vernot-attester.{kid[:16]}", "registered_at": "2026-12-06T16:00:00.000Z",
         "expires_at": "2099-06-04T16:00:00.000Z", "revoked_at": None, "status": "active"},
        {"key_id": kid, "public_key": base64.urlsafe_b64encode(attester).decode().rstrip("="), "algorithm": "ML-DSA-44",
         "agent_id": f"vernot-attester.{kid[:16]}", "owner": "anon:" + "0" * 32, "registered_at": "2026-12-06T16:00:00.000Z",
         "expires_at": "2099-06-04T16:00:00.000Z", "revoked_at": None},
    ]
    r = ts["receipts"][0]
    for view in views:
        kw = options(ts)
        kw["resolver"] = StaticKeyResolver([KeyRecord.from_json(view)])
        v = verify_receipt(r["receipt"], b64(r["wire_b64"]), **kw)
        assert v.ok and v.signer_key_checked, v.reason
