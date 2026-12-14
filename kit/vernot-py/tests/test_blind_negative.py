"""test-vectors/vernot-blind-negative.json: blind requests, salted value digests and receipt key
rotation give the same verdicts here as in the TypeScript SDK (blindNegativeVectors.spec.ts)."""
import base64
import hashlib
import json
from pathlib import Path

import pytest

from vernot import check_blind_request, check_value_digest
from vernot.blind import blind_digest_hex, blind_request_of, blind_stamp_request
from vernot.jcs import IJsonError, jcs
from vernot.receipts import PinnedCheckpoint, TrustedLog, verify_receipt
from vernot.verify import KeyRecord, StaticKeyResolver

VECTORS = Path(__file__).resolve().parents[3] / "test-vectors"
NEG = json.loads((VECTORS / "vernot-blind-negative.json").read_text())
PK = bytes.fromhex(json.loads((VECTORS / "vernot-blind.json").read_text())["public_key"])


def _pk(s):
    return PK if s in (None, "published") else bytes.fromhex(s)


def blind_verdict(c):
    pk = _pk(c.get("public_key"))
    if "wire" in c:
        try:
            req = blind_request_of(bytes.fromhex(c["wire"]), pk)
        except Exception:
            return "message_mismatch"
    else:
        req = bytes.fromhex(c["request"])
        v = check_blind_request(req, pk)
        if v != "ok":
            return v
    if "receipt_message_sha256" in c and blind_digest_hex(req) != c["receipt_message_sha256"]:
        return "message_mismatch"
    return "ok"


@pytest.mark.parametrize("c", NEG["blind_request"], ids=lambda c: c["name"])
def test_blind_request(c):
    assert blind_verdict(c) == c["expect"]


@pytest.mark.parametrize("c", NEG["salted_value"], ids=lambda c: c["name"])
def test_salted_value(c):
    signed = {"vernot_digest": "sha256-salted-jcs", "sha256": c["signed_sha256"]}
    assert check_value_digest(json.loads(c["value_json"]), c["salt"], signed) == c["expect"]


def test_jcs_of_valid_value():
    assert jcs(json.loads(NEG["salted_value"][0]["value_json"])) == NEG["jcs_of_valid_value"]


def _rec(pk_hex, revoked_at):
    pk = _pk(pk_hex)
    return KeyRecord(hashlib.sha256(pk).hexdigest(), pk, "ML-DSA-44", "a", "o", "2026-12-01T00:00:00.000Z", None, revoked_at,
                     ["NQ2", "NQ3"])


@pytest.mark.parametrize("c", NEG["receipt_rotation"]["cases"], ids=lambda c: c["name"])
def test_receipt_rotation(c):
    r = NEG["receipt_rotation"]
    receipt = dict(r["receipt"], pinned_inclusion=r["receipt"]["inclusion"]) if c["pinned"] else r["receipt"]
    pin = r["pin"]
    v = verify_receipt(
        receipt, bytes.fromhex(r["request"]),
        resolver=StaticKeyResolver([_rec(r["attester_public_key"], c["attester_revoked_at"])]),
        logs=[TrustedLog(bytes.fromhex(r["log_public_key"]), r["origin"])],
        signer_resolver=StaticKeyResolver([_rec(r["signer_public_key"], None)]),
        pinned=[PinnedCheckpoint(pin["log_id"], pin["size"], base64.b64decode(pin["root"]), pin["time"])] if c["pinned"] else None,
    )
    assert ("ok" if v.ok else v.reason) == c["expect"]


def test_blind_low_entropy_id():
    pub_case = json.loads((VECTORS / "vernot-blind.json").read_text())["cases"][0]
    wire = bytearray(bytes.fromhex(pub_case["wire"]))
    # The published wire uses a literal id (first id byte 0x00): allowed.
    assert len(blind_stamp_request(bytes(wire), PK)) == 2518
    # A compact id starts with a non-zero prefix byte at offset 4: refused before anything is sent.
    wire[4] = 0x01
    with pytest.raises(ValueError, match=r"^blind_low_entropy_id"):
        blind_stamp_request(bytes(wire), PK)
    # Verifiers can still rebuild the request for a receipt issued before the rule.
    assert len(blind_request_of(bytes(wire), PK)) == 2518


def test_one_number_rule():
    assert jcs(9007199254740991) == "9007199254740991"
    for bad in (9007199254740993, -9007199254740992, 9007199254740994.0, 1e300):
        with pytest.raises(IJsonError):
            jcs({"n": bad})
    assert jcs(1.5) == "1.5" and jcs("9007199254740993") == '"9007199254740993"'
