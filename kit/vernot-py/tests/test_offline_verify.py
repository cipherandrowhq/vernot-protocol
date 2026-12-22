# SPDX-License-Identifier: Apache-2.0
"""`vernot verify` in Python: offline receipt and folder checks, with outside anchors (spec 10.6).

The parity tests run scripts/offline-verify-interop.ts, which writes receipts, wires, trust files
and anchor files and runs the TypeScript command on them; the Python command must give the same
exit code, stdout and stderr on the same files. The anchor tests use the recorded TSA tokens,
OpenTimestamps replies and Rekor entries in test-vectors/anchor and need no TypeScript.
"""
from datetime import datetime, timedelta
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


def _ts_only_lines_out(text):
    # `vernot link` (receipt links on VERNOT Cloud) and `vernot registry` (run your own key registry) are in the TypeScript command only,
    # and so are `vernot pack` (making a proof package), `vernot anchor` (making a file anchor) and `vernot exports` for now (PARITY.md).
    return "\n".join(l for l in text.split("\n") if not l.startswith(("  vernot link", "  vernot registry", "  vernot pack", "  vernot anchor", "  vernot exports")))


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
        assert err == _ts_only_lines_out(c["err"]), name
        if c["out"].startswith("{"):
            assert json.loads(out) == json.loads(c["out"]), name
            assert out == c["out"], name  # same text too: key order and indentation
        else:
            assert out == c["out"], name


@needs_ts
def test_stamp_rules_policy_cases_match_the_typescript_command(ts):
    """Stamp rules v2: the signed rules fingerprint is checked the same way in both languages."""
    cases = {n: c for n, c in ts["cases"].items() if n.startswith("policy_")}
    assert len(cases) >= 8
    for name, c in cases.items():
        code, out, err = run(c["args"])
        assert (code, out, err) == (c["code"], c["out"], c["err"]), name
    assert cases["policy_ok_json"]["code"] == 0 and '"policy": "ok"' in cases["policy_ok_json"]["out"]
    assert cases["policy_mismatch"]["code"] == 1 and "policy_mismatch" in cases["policy_mismatch"]["out"]
    assert cases["policy_broken"]["code"] == 1 and "policy_rule_broken" in cases["policy_broken"]["out"]
    assert cases["policy_bad_file"]["code"] == 2


def test_policy_hash_is_order_independent_and_matches_the_typescript_form():
    from vernot.stamp_policy import policy_hash, policy_document
    a = {"signer_keys": ["b" * 64, "a" * 64], "max_bytes": 9000}
    assert policy_hash(a) == policy_hash({"max_bytes": 9000, "signer_keys": ["a" * 64, "b" * 64]})
    assert policy_hash(a) != policy_hash({**a, "max_bytes": 9001})
    assert policy_document({"max_bytes": 5, "formats": None}) == {"v": 1, "rules": {"max_bytes": 5}}
    # The bytes hashed: {"rules":{"max_bytes":5},"v":1} (JCS sorts keys). Value pinned from the TypeScript policyHash.
    import hashlib
    assert policy_hash({"max_bytes": 5}) == hashlib.sha256(b'{"rules":{"max_bytes":5},"v":1}').hexdigest()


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


@needs_ts
def test_an_anchor_dated_before_a_revocation_keeps_the_receipt(ts, monkeypatch):
    """P2-2: after an attester revocation, an outside anchor dated before it rescues an older receipt;
    one dated at or after it does not. Same rule as the TypeScript verifyOne (rescueByAnchor)."""
    from vernot import offline_verify as ov
    d = ts["dir"]
    receipt = json.loads((d / "a.json").read_text())
    wire = (d / "a.wire").read_bytes()
    trust_j = json.loads((d / "trust.json").read_text())
    at = datetime.fromisoformat(receipt["attestation"]["attested_at"].replace("Z", "+00:00"))
    iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%S.000Z")  # noqa: E731
    trust = ov.load_trust({**trust_j, "attester": {**trust_j["attester"], "revoked_at": iso(at + timedelta(hours=2))}})
    anchors = ov.load_anchors({"anchors": [{"id": 9, "statement": {"type": ANCHOR_TYPE, "checkpoints": [receipt["checkpoint"]]},
                                            "digest": "ab" * 32, "tsa": [], "ots": None, "created_at": ""}]})
    when = {"t": ""}
    monkeypatch.setattr(ov, "verify_anchor", lambda *a, **k: AnchorCheck(True, None, when["t"]))
    for w in (wire, None):
        assert ov.verify_one(receipt, w, trust)["status"] == "unanchored_after_revocation"
        when["t"] = iso(at + timedelta(minutes=10))
        r = ov.verify_one(receipt, w, trust, anchors=anchors, anchor_cache={})
        assert r["status"] == ("ok" if w else "ok, wire missing") and r["anchor"]["ok"] and r["anchor"]["anchor_id"] == 9
        when["t"] = iso(at + timedelta(hours=2))
        assert ov.verify_one(receipt, w, trust, anchors=anchors, anchor_cache={})["status"] == "unanchored_after_revocation"


@needs_ts
def test_revocation_rescue_needs_two_tsas_and_reports_the_anchor_time(ts, monkeypatch):
    """A configured min_tsa of 1 still dates an ordinary receipt, but a rescue after a revocation needs
    two TSAs. A rescued receipt's trusted_time is the anchor's time, not the revoked log's."""
    d = ts["dir"]
    receipt = json.loads((d / "a.json").read_text())
    wire = (d / "a.wire").read_bytes()
    trust_j = {**json.loads((d / "trust.json").read_text()), "min_tsa": 1}
    at = datetime.fromisoformat(receipt["attestation"]["attested_at"].replace("Z", "+00:00"))
    iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%S.000Z")  # noqa: E731
    anchors = ov.load_anchors({"anchors": [{"id": 9, "statement": {"type": ANCHOR_TYPE, "checkpoints": [receipt["checkpoint"]]},
                                            "digest": "ab" * 32, "tsa": [], "ots": None, "created_at": ""}]})
    t_anchor = iso(at + timedelta(minutes=10))
    tsas = {"n": 1}  # accepted tokens the stubbed anchor carries
    monkeypatch.setattr(ov, "verify_anchor", lambda rec, pins, min_tsa, rekor=None: AnchorCheck(True, None, t_anchor) if tsas["n"] >= min_tsa else AnchorCheck(False, "too_few_tsa"))
    plain = ov.load_trust(trust_j)
    for w in (wire, None):
        assert ov.verify_one(receipt, w, plain, anchors=anchors, anchor_cache={})["anchor"]["ok"]
    revoked = ov.load_trust({**trust_j, "attester": {**trust_j["attester"], "revoked_at": iso(at + timedelta(hours=2))}})
    cache: dict = {}
    for w in (wire, None):
        tsas["n"] = 1
        assert ov.verify_one(receipt, w, revoked, anchors=anchors, anchor_cache={})["status"] == "unanchored_after_revocation"
        assert ov.verify_one(receipt, w, revoked, anchors=anchors, anchor_cache=cache)["status"] == "unanchored_after_revocation"
        tsas["n"] = 2
        r = ov.verify_one(receipt, w, revoked, anchors=anchors, anchor_cache={})
        assert r["status"] == ("ok" if w else "ok, wire missing") and r["trusted_time"] == t_anchor


@needs_ts
def test_a_checkpoint_after_the_log_key_revocation_is_log_revoked_with_or_without_the_wire(ts):
    d = ts["dir"]
    receipt = json.loads((d / "a.json").read_text())
    trust_j = json.loads((d / "trust.json").read_text())
    trust = ov.load_trust({**trust_j, "receipt_log": {**trust_j["receipt_log"], "revoked_at": receipt["attestation"]["attested_at"]}})
    for w in ((d / "a.wire").read_bytes(), None):
        assert ov.verify_one(receipt, w, trust)["status"] == "log_revoked"


@needs_ts
def test_registry_snapshot_cases_match_the_typescript_command(ts):
    """Registry snapshots fail closed the same way in both commands: stale, tampered, wrong key, revoked after."""
    snap = {k: c for k, c in ts["cases"].items() if k.startswith(("snap_", "max_age_"))}
    assert len(snap) >= 15
    for name, c in snap.items():
        code, out, err = run(c["args"])
        assert (code, out, err) == (c["code"], c["out"], c["err"]), name
    want = {"snap_fresh": 0, "snap_dir": 0, "snap_stale": 2, "snap_stale_longer_age": 0, "snap_future": 2, "snap_tampered_signer": 2,
            "snap_tampered_feed": 2, "snap_wrong_log_key": 2, "snap_wrong_registry": 2, "snap_no_pins": 2, "snap_revoked_after": 1,
            "snap_no_max_age": 2, "snap_bad_max_age": 2, "snap_unsigned_signer": 2, "snap_with_trust_feed": 2, "max_age_no_feed": 2,
            "max_age_trust_feed_stale": 2}
    assert {k: snap[k]["code"] for k in want} == want
    assert "older than the max age" in snap["snap_stale"]["err"]
    assert "signer_key_revoked" in snap["snap_revoked_after"]["out"]


def test_parse_max_age():
    assert ov.parse_max_age("90m") == 5_400_000
    assert ov.parse_max_age("24h") == 86_400_000
    assert ov.parse_max_age("7d") == 604_800_000
    assert ov.parse_max_age("30") == 30_000
    for bad in ("0h", "1w", "", "-1h", "1.5h", "h"):
        assert ov.parse_max_age(bad) is None
