# SPDX-License-Identifier: Apache-2.0
"""`vernot verify` in Python: offline receipt and folder checks, with outside anchors (spec 10.6).

The parity tests run scripts/offline-verify-interop.ts, which writes receipts, wires, trust files
and anchor files and runs the TypeScript command on them; the Python command must give the same
exit code, stdout and stderr on the same files. The anchor tests use the recorded TSA tokens,
OpenTimestamps replies and Rekor entries in test-vectors/anchor and need no TypeScript.
"""
import base64
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat, load_der_private_key

import vernot.offline_verify as ov
from vernot.anchor import (
    ANCHOR_TYPE, DEFAULT_TSA_PINS, REKOR_KEYS, REKOR_STAGING, AnchorCheck, RekorTrust, TimestampError, anchor_digest,
    _iso, read_ots_file, verify_anchor, verify_rekor_entry, verify_timestamp,
)
from vernot.cli import main
from vernot.jcs import jcs

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/offline-verify-interop.ts"
TSX = ROOT / "node_modules/.bin/tsx"
V = json.loads((ROOT / "test-vectors/anchor/vectors.json").read_text())
RV = json.loads((ROOT / "test-vectors/anchor/rekor.json").read_text())
DIGEST = bytes.fromhex(V["digest"])
NONCE = bytes.fromhex(V["nonce"])
PINS = [p[1] for p in DEFAULT_TSA_PINS]
ST = {"type": ANCHOR_TYPE, "checkpoints": ["vernot anchor test vector"]}
# The interop script reaches the TypeScript command, which stays out of the open repo: there these skip.
needs_ts = pytest.mark.skipif(not SCRIPT.exists() or not TSX.exists() or shutil.which("node") is None,
                              reason="needs the TypeScript checkout with the vernot command (npm ci)")


def run(args):
    out, err = [], []
    code = main(args, out.append, err.append)
    return code, "\n".join(out), "\n".join(err)


def ots_file(digest, replies):
    """A detached .ots file over `digest` from calendar replies, as the anchor service builds it."""
    magic = bytes.fromhex("004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294")
    body = b"".join((b"\xff" if i < len(replies) - 1 else b"") + r for i, r in enumerate(replies))
    return magic + b"\x01\x08" + digest + body


def anchor_spki():
    sk = load_der_private_key(base64.b64decode(RV["pkcs8"]), None)
    return sk.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)


def record(names, **extra):
    return {"statement": ST, "digest": V["digest"], "ots": None, "created_at": "2026-12-04T09:16:06.000Z",
            "tsa": [{"name": n, "url": "", "nonce": V["nonce"], "token": V[f"{n}.tsr"]} for n in names], **extra}


# ─── RFC 3161, OpenTimestamps, Rekor (recorded answers) ─────────────────────


def test_real_tsa_tokens_verify_under_the_pins():
    want = {"freetsa": PINS[0], "digicert": PINS[1], "sectigo": PINS[2]}
    for name, pin in want.items():
        t = verify_timestamp(base64.b64decode(V[f"{name}.tsr"]), DIGEST, PINS, NONCE)
        assert t.gen_time == "2026-12-04T09:16:05.000Z" and t.anchor_spki_sha256 == pin


@pytest.mark.parametrize("change, code", [
    (dict(digest=bytes(32)), "wrong_digest"),
    (dict(nonce=b"\x99"), "wrong_nonce"),
    (dict(pins=["00" * 32]), "untrusted"),
    (dict(token=b"\x30\x05\x30\x03\x02\x01\x02"), "not_granted"),
    (dict(token=b"\x30\x80"), "malformed"),
])
def test_tsa_token_refusals(change, code):
    tok = change.get("token", base64.b64decode(V["digicert.tsr"]))
    with pytest.raises(TimestampError) as e:
        verify_timestamp(tok, change.get("digest", DIGEST), change.get("pins", PINS), change.get("nonce", NONCE))
    assert e.value.code == code


def test_an_edited_gen_time_breaks_the_signature():
    tok = base64.b64decode(V["freetsa.tsr"])
    at = tok.index(b"20261204091605")
    edited = tok[:at] + b"20261203" + tok[at + 8:]  # one day earlier
    with pytest.raises(TimestampError) as e:
        verify_timestamp(edited, DIGEST, PINS, NONCE)
    assert e.value.code == "bad_signature"


def test_ots_file_walks_to_the_pending_calendars():
    f = ots_file(DIGEST, [base64.b64decode(V["ots-a.bin"]), base64.b64decode(V["ots-b.bin"])])
    s = read_ots_file(f, DIGEST)
    assert len(s.pending) == 2 and all(u.startswith("https://") for u in s.pending) and s.bitcoin == []
    with pytest.raises(ValueError, match="wrong digest"):
        read_ots_file(f, bytes([DIGEST[0] ^ 1]) + DIGEST[1:])
    with pytest.raises(ValueError):
        read_ots_file(f[:-3], DIGEST)
    with pytest.raises(ValueError, match="trailing"):
        read_ots_file(f + b"\x00", DIGEST)


def test_rekor_entry_under_the_staging_key_and_the_anchor_key():
    spki, art = anchor_spki(), jcs(ST).encode()
    e = RV["entries"][0]
    assert verify_rekor_entry(e, spki, rekor_key=REKOR_KEYS[REKOR_STAGING], artifact=art).ok
    assert verify_rekor_entry(e, spki, rekor_key=REKOR_KEYS[REKOR_STAGING], artifact=b"other").reason == "wrong_digest"
    assert verify_rekor_entry(e, spki, artifact=art).reason == "bad_set"  # production Rekor key by default
    assert verify_rekor_entry(e, base64.b64decode(REKOR_KEYS[REKOR_STAGING]), rekor_key=REKOR_KEYS[REKOR_STAGING]).reason == "other_key"
    assert verify_rekor_entry({**e, "integratedTime": e["integratedTime"] + 1}, spki, rekor_key=REKOR_KEYS[REKOR_STAGING]).reason == "bad_set"
    assert verify_rekor_entry({}, spki).reason == "malformed"


def test_verify_anchor_rules():
    assert anchor_digest(ST) == DIGEST
    ok = verify_anchor(record(["freetsa", "digicert"]))
    assert ok.ok and ok.anchored_at == "2026-12-04T09:16:05.000Z" and len(ok.tsa) == 2
    assert verify_anchor(record(["freetsa"])).reason == "too_few_tsa"
    assert verify_anchor(record(["freetsa"]), min_tsa=1).ok
    assert verify_anchor(record(["freetsa", "freetsa"])).reason == "too_few_tsa"
    assert verify_anchor({**record(["freetsa", "digicert"]), "statement": {**ST, "checkpoints": ["x"]}}).reason == "wrong_digest"
    assert verify_anchor({**record(["freetsa", "digicert"]), "tsa": "x"}).reason == "bad_tsa_list"
    assert verify_anchor(None).reason == "bad_statement"
    ots = base64.b64encode(ots_file(DIGEST, [base64.b64decode(V["ots-a.bin"])])).decode()
    assert verify_anchor(record(["freetsa", "digicert"], ots=ots)).ots.pending
    assert verify_anchor(record(["freetsa", "digicert"], ots="AAAA")).reason == "bad_ots"
    rk = RekorTrust(anchor_spki(), REKOR_KEYS[REKOR_STAGING])
    assert verify_anchor(record(["freetsa", "digicert"]), rekor=rk).reason == "not_in_rekor"
    assert verify_anchor(record(["freetsa", "digicert"], rekor=RV["entries"][0]), rekor=rk).ok


# ─── Same answers as the TypeScript command ─────────────────────────────────


@pytest.fixture(scope="module")
def ts(tmp_path_factory):
    d = tmp_path_factory.mktemp("offline-verify")
    r = subprocess.run([str(TSX), str(SCRIPT), str(d)], cwd=ROOT, capture_output=True, text=True, timeout=180)
    assert r.returncode == 0, r.stderr
    return {**json.loads(r.stdout), "dir": d}


@needs_ts
def test_every_case_matches_the_typescript_command(ts):
    assert len(ts["cases"]) > 40
    for name, c in ts["cases"].items():
        code, out, err = run(c["args"])
        assert code == c["code"], (name, out, err)
        assert err == c["err"], name
        if c["out"].startswith("{"):
            assert json.loads(out) == json.loads(c["out"]), name
            assert out == c["out"], name  # same text too: key order and indentation
        else:
            assert out == c["out"], name


@needs_ts
def test_verify_anchor_matches_typescript_on_recorded_anchors(ts):
    rk = RekorTrust(base64.b64decode(ts["anchor_spki"]), ts["rekor_staging_key"])
    for name, c in ts["anchor_checks"].items():
        v = verify_anchor(c["rec"], None, 2, rk if c.get("rekor") else None)
        got = {"ok": v.ok, "reason": v.reason, "anchored_at": v.anchored_at, "tsa": [t.anchor_spki_sha256 for t in v.tsa],
               "ots": None if v.ots is None else {"pending": v.ots.pending, "bitcoin": v.ots.bitcoin}}
        assert got == c["want"], name


@needs_ts
def test_dates_a_receipt_by_an_anchor_of_its_checkpoint_or_a_later_one(ts, monkeypatch, tmp_path):
    """Real TSA tokens are bound to a fixed digest, so the TSA check is stubbed (as in the TS test)."""
    at_ms = ov._ms(ts["attested_at"])
    stub = {"at": ""}
    monkeypatch.setattr(ov, "verify_anchor", lambda *a, **k: AnchorCheck(True, None, stub["at"]))
    receipt = ts["receipt_a"]

    def put(name, data):
        p = tmp_path / name
        p.write_bytes(data) if isinstance(data, bytes) else p.write_text(json.dumps(data))
        return str(p)

    def rec(i, notes):
        return {"id": i, "statement": {"type": ANCHOR_TYPE, "checkpoints": notes}, "digest": "ab" * 32, "tsa": [], "ots": None, "created_at": ""}

    base = ["verify", "receipt", put("a.json", receipt), "--wire", put("a.wire", base64.b64decode(ts["wire_a"])),
            "--trust", put("trust.json", ts["trust"]), "--require-anchor", "--json"]
    stub["at"] = _iso(int(at_ms) + 600_000)
    code, out, _ = run([*base, "--anchors", put("own.json", {"anchors": [rec(7, [receipt["checkpoint"]])]})])
    j = json.loads(out)
    assert code == 0 and j["status"] == "ok" and j["anchor"] == {"ok": True, "anchor_id": 7, "anchored_at": stub["at"]}
    # A later checkpoint needs the consistency proof from the receipt's tree size to the anchored one.
    later = {"anchors": [rec(8, [ts["later_checkpoint"]])]}
    assert json.loads(run([*base, "--anchors", put("later.json", later)])[1])["status"] == "anchor_bad_inclusion"
    later["proofs"] = [{"from": 1, "to": 3, "hashes": ts["consistency_1_3"]}]
    j = json.loads(run([*base, "--anchors", put("later-p.json", later)])[1])
    assert j["status"] == "ok" and j["anchor"]["anchor_id"] == 8
    # The earliest anchor wins; one before the attestation does not count; one too long after does not date it.
    both = {"anchors": [rec(8, [ts["later_checkpoint"]]), rec(7, [receipt["checkpoint"]])], "proofs": later["proofs"]}
    assert json.loads(run([*base, "--anchors", put("both.json", both)])[1])["anchor"]["anchor_id"] == 8
    stub["at"] = _iso(int(at_ms) - 1000)
    assert json.loads(run([*base, "--anchors", put("own.json", {"anchors": [rec(7, [receipt["checkpoint"]])]})])[1])["status"] == "anchor_before_attestation"
    stub["at"] = _iso(int(at_ms) + 27 * 3600_000)
    j = json.loads(run([*base, "--anchors", put("own.json", {"anchors": [rec(7, [receipt["checkpoint"]])]})])[1])
    assert j["status"] == "anchor_too_late" and j["anchor"]["anchor_id"] == 7


def test_python_m_vernot_runs_the_command():
    r = subprocess.run([sys.executable, "-m", "vernot", "verify"], cwd=ROOT / "kit/vernot-py", capture_output=True, text=True, timeout=60)
    assert r.returncode == 2 and "usage:" in r.stderr
