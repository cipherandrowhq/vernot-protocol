# SPDX-License-Identifier: Apache-2.0
"""Parity checks: the Python SDK against published vectors it did not run before (PARITY.md).

vernot-gaps.json covers points a from-spec implementation had to guess. vernot-prehash.json
covers NQ3 and BQE suite 0x04 (HashML-DSA-44, spec 8.4 and 9.7).

A test marked xfail(strict=True) is a KNOWN GAP listed in PARITY.md. Strict means the suite
goes red the moment a gap is closed, so the marker has to come off in the same change.
"""
import base64
import json
import struct
from pathlib import Path

import pytest

from vernot import bqe
from vernot.jcs import IJsonError, es_number, jcs, parse_ijson
from vernot.message import VernotError, parse_ts
from vernot.n import decode_n
from vernot.verify import KeyRecord, ReplayGuard, StaticKeyResolver, VerifyOptions, from_envelope, verify_envelope, to_envelope

VEC = Path(__file__).resolve().parents[3] / "test-vectors"
GAPS = json.loads((VEC / "vernot-gaps.json").read_text("utf-8"))
PRE = json.loads((VEC / "vernot-prehash.json").read_text("utf-8"))
b64 = lambda s: base64.b64decode(s + "=" * (-len(s) % 4))  # noqa: E731


@pytest.mark.parametrize("v", GAPS["jcs_numbers"]["vectors"], ids=lambda v: v["jcs"])
def test_jcs_numbers(v):
    x = struct.unpack(">d", bytes.fromhex(v["binary64_hex"]))[0]
    assert es_number(x) == v["jcs"]


@pytest.mark.parametrize("v", GAPS["jcs_objects"]["vectors"], ids=lambda v: v["note"][:40])
def test_jcs_objects(v):
    assert jcs(parse_ijson(v["input"])) == v["jcs"]


@pytest.mark.parametrize("v", GAPS["ijson_numbers"]["vectors"], ids=lambda v: v["literal"])
def test_ijson_numbers(v):
    if v["accept"]:
        parse_ijson(v["json"])
    else:
        with pytest.raises(IJsonError):
            parse_ijson(v["json"])


@pytest.mark.parametrize("v", GAPS["n_decode_precedence"]["vectors"], ids=lambda v: v["description"][:50])
def test_n_decode_precedence(v):
    with pytest.raises(VernotError) as e:
        decode_n(bytes.fromhex(v["wire"]))
    assert e.value.code == v["error"]


@pytest.mark.parametrize("v", GAPS["bqe_framing_precedence"]["vectors"], ids=lambda v: v["description"][:50])
def test_bqe_framing_precedence(v):
    with pytest.raises(VernotError) as e:
        bqe.parse(b64(v["wire_b64"]))
    assert e.value.code == v["error"]


@pytest.mark.parametrize("v", GAPS["envelope_wire"]["vectors"], ids=lambda v: v["description"][:50])
def test_envelope_wire(v):
    if v.get("result") == "decodes":
        assert from_envelope(v["envelope"])
    else:
        with pytest.raises(VernotError) as e:
            from_envelope(v["envelope"])
        assert e.value.code == v["error"]


@pytest.mark.parametrize("v", GAPS["hashmldsa44_sha256"]["vectors"], ids=lambda v: v.get("message_utf8", "70000 x")[:20])
def test_hash_ml_dsa_44_known_answers(v):
    from vernot import mldsa44
    pk = bytes.fromhex(GAPS["hashmldsa44_sha256"]["public_key_hex"])
    msg = v["message_utf8"].encode() if "message_utf8" in v else b"x" * 70000
    assert mldsa44.verify_prehash(bytes.fromhex(v["signature_hex"]), msg, pk, v["ctx_utf8"].encode())


def _prehash_case(case):
    k = PRE["keys"]
    now = parse_ts(PRE["clock"])
    rec = KeyRecord(k["signer_key_id_hex"], b64(k["signer_public_key_b64"]), "ML-DSA-44", "vector-signer", "test",
                    "2026-01-01T00:00:00Z", None, None, case.get("formats"))
    opts = VerifyOptions(StaticKeyResolver([rec]), ReplayGuard(window_ms=300_000, max_skew_ms=30_000, now=lambda: now),
                         [k["recipient_signing_key_id_hex"]], now=lambda: now,
                         xwing_keys=[bqe.XWingKey(b64(k["recipient_secret_key_b64"]))])
    r = verify_envelope(to_envelope(b64(case["wire_b64"])), opts)
    return "verified" if r.verified else r.reject_reason


def _needs_prehash(case):
    """NQ version 0x12, or a BQE wire whose suite byte is 0x04."""
    w = b64(case["wire_b64"])
    return w[0] == 0x12 or (w[0] == 0x08 and w[4] == 0x04)


NOT_PREHASH = [c for c in PRE["verify"] if not _needs_prehash(c)]
PREHASH = [c for c in PRE["verify"] if _needs_prehash(c)]


@pytest.mark.parametrize("case", NOT_PREHASH, ids=lambda c: c["description"][:60])
def test_prehash_file_other_cases(case):
    assert _prehash_case(case) == case["expect"]


@pytest.mark.parametrize("case", PREHASH, ids=lambda c: c["description"][:60])
def test_prehash_vectors_nq3_and_bqe4(case):
    assert _prehash_case(case) == case["expect"]


def test_receipt_and_log_proof_checks_exist():
    # TypeScript: verifyReceipt, verifyCheckpoint, verifyInclusion, verifyConsistency.
    # The receipts themselves are checked against the TypeScript receipt log in test_receipts.py.
    from vernot.receipts import verify_checkpoint, verify_consistency, verify_inclusion, verify_receipt  # noqa: F401


def test_python_signs_nq3_and_bqe4_round_trip():
    """Python's own NQ3 and BQE suite 0x04 verify in Python, and only for a key that lists them (spec 8.4)."""
    from vernot import Vernot, create_identity
    from vernot.verify import NQ3, encode_nq
    me, peer = create_identity(seed=b"\x21" * 32), create_identity(seed=b"\x22" * 32)
    xw = bqe.XWingKey(b"\x41" * 32)
    m = {"id": "msg_nq3_round_trip", "type": "deal_proposal", "content": "x" * 60_000, "confidence": None,
         "metadata": {}, "timestamp": "2026-12-04T12:00:00.000Z", "signature": ""}
    now = lambda: parse_ts("2026-12-04T12:00:01.000Z")  # noqa: E731
    nq3 = to_envelope(encode_nq(m, peer.secret_key, peer.public_key, me.key_id, NQ3))
    bqe4 = Vernot(peer, [], now=now).encrypt({**m, "id": "msg_bqe4_round_trip"}, xw.public_key, suite=0x04)
    assert b64(bqe4["wire"].replace("-", "+").replace("_", "/"))[4] == 0x04

    def check(env, formats):
        rec = KeyRecord(peer.key_id, peer.public_key, "ML-DSA-44", "", "", "2026-01-01T00:00:00Z", None, None, formats)
        opts = VerifyOptions(StaticKeyResolver([rec]), ReplayGuard(now=now), [me.key_id], now=now, xwing_keys=[xw])
        return verify_envelope(env, opts)

    for env, fmt in ((nq3, "NQ3"), (bqe4, "BQE4")):
        assert check(env, None).reject_reason == "format_not_allowed"
        r = check(env, ["NQ2", fmt])
        assert r.verified and r.format == fmt and r.msg["content"] == m["content"], r.reject_reason
