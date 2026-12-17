# SPDX-License-Identifier: Apache-2.0
"""Stamp any record: bundles signed and checked in Python, and cross-checked with TypeScript both ways."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from vernot import Vernot, create_identity, public_record
from vernot.receipts import TrustedLog
from vernot.record import hash_file, resolve_scope, stamp_record, stamp_scope_allows, verify_record
from vernot.stamp import StampOutcome
from vernot.verify import KeyRecord, StaticKeyResolver

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/record-interop.ts"
TSX = ROOT / "node_modules/.bin/tsx"
needs_ts = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")

AUDIO = bytes([1, 2, 3, 4, 5])
ITEMS = [
    {"name": "CA1.wav", "kind": "recording", "bytes": AUDIO},
    {"name": "CA1.txt", "kind": "transcript", "bytes": "Agent: the fee is $0."},
    {"name": "sms-1", "kind": "message", "bytes": "Reply YES to confirm"},
]
FILES = {"CA1.wav": AUDIO, "CA1.txt": "Agent: the fee is $0.", "sms-1": "Reply YES to confirm"}


def tsx(*args):
    r = subprocess.run([str(TSX), str(SCRIPT), *args], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def _rec(c):
    return KeyRecord(c["key_id"], bytes.fromhex(c["public_key"]), c["alg"], "", "", "2026-01-01T00:00:00.000Z", None, None)


def test_signs_and_verifies_an_edited_file_fails():
    me = create_identity()
    res = stamp_record(Vernot(me, []), ITEMS, scope="everything", subject="call CA1")
    assert res.skipped == []
    ok = verify_record(res.bundle, FILES, [public_record(me)])
    assert ok.ok and not ok.stamped and ok.signer == me.key_id, ok.problems
    bad = verify_record(res.bundle, {**FILES, "CA1.txt": "Agent: the fee is $50."}, [public_record(me)])
    assert not bad.ok and "CA1.txt" in ",".join(bad.problems)


def test_forged_manifest_missing_file_and_allow_missing(tmp_path):
    me = create_identity()
    b = stamp_record(Vernot(me, []), ITEMS, scope="everything").bundle
    forged = {**b, "manifest": {**b["manifest"], "items": [{**i, "sha256": "0" * 64} for i in b["manifest"]["items"]]}}
    assert "manifest" in ",".join(verify_record(forged, {}, [public_record(me)]).problems)
    assert not verify_record(b, {"CA1.wav": AUDIO}, [public_record(me)]).ok
    part = verify_record(b, {"CA1.wav": AUDIO}, [public_record(me)], allow_missing=True)
    assert part.ok and [i["reason"] for i in part.items if not i["ok"]] == ["file not provided"] * 2
    # A file hashed in chunks (hash_file) checks the same as its bytes.
    p = tmp_path / "CA1.wav"
    p.write_bytes(AUDIO)
    assert verify_record(b, {**FILES, "CA1.wav": hash_file(str(p))}, [public_record(me)]).ok


def test_scope_skips_and_defaults_to_tools():
    me = create_identity()
    r = stamp_record(Vernot(me, []), ITEMS, scope="conversation")
    assert [s["name"] for s in r.skipped] == ["CA1.wav"]
    assert [i["name"] for i in r.bundle["manifest"]["items"]] == ["CA1.txt", "sms-1"]
    none = stamp_record(Vernot(me, []), ITEMS)
    assert none.bundle is None and len(none.skipped) == 3
    assert resolve_scope("tools")["transcripts"] is False
    assert resolve_scope({"transcripts": True}) == {**resolve_scope({}), "transcripts": True}
    assert stamp_scope_allows("everything", "recording")
    with pytest.raises(ValueError):
        resolve_scope("all")
    with pytest.raises(ValueError):
        resolve_scope({"bogus": True})
    with pytest.raises(ValueError):
        stamp_record(Vernot(me, []), [ITEMS[0], {**ITEMS[0]}], scope="everything")


def test_blind_needs_ml_dsa_44_binary():
    class Fake:
        calls: list = []

        def stamp(self, wire, blind=None, signer_public_key=None):
            self.calls.append(blind)
            return StampOutcome("stamped", receipt={})
    f = Fake()
    hybrid = create_identity(True)
    with pytest.raises(ValueError, match="cannot be stamped blind"):
        stamp_record(Vernot(hybrid, []), ITEMS, scope="everything", stamper=f)
    with pytest.raises(ValueError, match="SJ1"):
        stamp_record(Vernot(create_identity(), [], format="json"), ITEMS, scope="everything", stamper=f)
    assert f.calls == []
    assert stamp_record(Vernot(hybrid, []), ITEMS, scope="everything", stamper=f, blind=False).bundle["stamp"]["status"] == "stamped"
    assert f.calls == [False]
    stamp_record(Vernot(create_identity(), []), ITEMS, scope="everything", stamper=f)
    assert f.calls == [False, True]


@needs_ts
def test_python_verifies_typescript_bundles():
    cases = tsx("sign")
    assert len(cases) == 4
    for c in cases:
        files = {k: bytes.fromhex(v) for k, v in c["files"].items()}
        rep = verify_record(c["bundle"], files, [_rec(c)])
        assert rep.ok and len(rep.items) == 3, (c["hybrid"], c["format"], rep.problems)
        edited = verify_record(c["bundle"], {**files, "sms-1": b"Reply NO"}, [_rec(c)])
        assert not edited.ok


@needs_ts
def test_python_checks_a_typescript_receipt():
    c = tsx("stamped")
    files = {k: bytes.fromhex(v) for k, v in c["files"].items()}
    att = KeyRecord(c["attester"]["key_id"], bytes.fromhex(c["attester"]["public_key"]), "ML-DSA-44", "attester", "log", "1970-01-01T00:00:00.000Z", None, None)
    logs = [TrustedLog(bytes.fromhex(c["log"]["public_key"]), c["log"]["origin"])]
    rep = verify_record(c["bundle"], files, [_rec(c)], receipt_resolver=StaticKeyResolver([att]), receipt_logs=logs, require_stamped=True)
    assert rep.ok and rep.stamped and rep.stamped_at, rep.problems
    # Another log's key: the receipt does not hold.
    other = [TrustedLog(bytes(32), c["log"]["origin"])]
    assert not verify_record(c["bundle"], files, [_rec(c)], receipt_resolver=StaticKeyResolver([att]), receipt_logs=other).ok


@needs_ts
def test_typescript_verifies_python_bundles(tmp_path):
    out = []
    for hybrid in (False, True):
        for fmt in ("binary", "json"):
            me = create_identity(hybrid, bytes([0x33]) * (64 if hybrid else 32))
            b = stamp_record(Vernot(me, [], format=fmt), ITEMS + [{"name": "note ✓", "kind": "file", "bytes": "café", "mime": "text/plain"}],
                             scope="everything", subject="call CA1 ✓", context={"channel": "voice", "n": 3}).bundle
            files = {k: (v if isinstance(v, bytes) else v.encode()).hex() for k, v in {**FILES, "note ✓": "café"}.items()}
            out.append({"key_id": me.key_id, "public_key": me.public_key.hex(), "alg": me.alg, "bundle": b, "files": files})
    f = tmp_path / "py-records.json"
    f.write_text(json.dumps(out))
    res = tsx("verify", str(f))
    assert all(r["ok"] and r["items"] == 4 for r in res), res
    # The ML-DSA-44 binary bundle was stamped blind into a TypeScript log and its receipt checked there.
    assert [r["stamped"] for r in res] == [True, None, None, None], res
