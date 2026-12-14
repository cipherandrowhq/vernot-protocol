"""Blind stamp requests (spec 10.4.1) match the TypeScript SDK byte for byte, and the Stamper sends no content."""
import json
from pathlib import Path

from vernot import blind_digest_hex, blind_stamp_request
from vernot.stamp import Stamper

DOC = json.loads((Path(__file__).resolve().parents[3] / "test-vectors" / "vernot-blind.json").read_text())
PK = bytes.fromhex(DOC["public_key"])


def test_vectors():
    for c in DOC["cases"]:
        wire = bytes.fromhex(c["wire"])
        req = blind_stamp_request(wire, PK)
        assert req.hex() == c["request"], c["name"]
        assert len(req) == DOC["request_size"]
        assert blind_digest_hex(req) == c["message_sha256"]
        t = bytearray(wire)
        t[10] ^= 1
        assert blind_stamp_request(bytes(t), PK)[34:98].hex() == c["tampered_wire_mu"]


def test_wrong_key_refused():
    wire = bytes.fromhex(DOC["cases"][0]["wire"])
    try:
        blind_stamp_request(wire, b"\x00" * len(PK))
    except ValueError as e:
        assert "key_mismatch" in str(e)
    else:
        raise AssertionError("expected key_mismatch")


def test_stamper_sends_no_content():
    wire = bytes.fromhex(DOC["cases"][0]["wire"])
    content = b"Ship lane CHI-DAL"
    assert content in wire
    sent = []

    def post(url, headers, body, timeout):
        sent.append(body)
        return 200, json.dumps({"stamped": True, "receipt": {"ok": 1}}).encode()

    st = Stamper("https://stamps.test", "k", post=post, blind=True, signer_public_key=PK)
    assert st.stamp(wire).status == "stamped"
    assert sent[0] == blind_stamp_request(wire, PK)
    assert content not in sent[0] and wire[:len(wire) - 2420 - 64] not in sent[0]
    # A per-call override sends the full wire.
    st.stamp(wire, blind=False)
    assert sent[1] == wire


def test_stamper_sends_idempotency_key():
    """Every attempt carries one Idempotency-Key: hex mu (blind), message id + key id (full)."""
    from vernot.stamp import stamp_idempotency_key
    from vernot.n import decode_body
    wire = bytes.fromhex(DOC["cases"][0]["wire"])
    sent = []

    def post(url, headers, body, timeout):
        sent.append(headers.get("Idempotency-Key"))
        return 503, b"{}"

    st = Stamper("https://stamps.test", "k", post=post, blind=True, signer_public_key=PK)
    assert st.stamp(wire).status == "pending"
    st.flush(force=True)
    req = blind_stamp_request(wire, PK)
    assert sent == [req[34:98].hex()] * 2
    # mu does not depend on the signature: a re-signed message gets the same key.
    t = bytearray(wire)
    t[-1] ^= 1
    assert stamp_idempotency_key(blind_stamp_request(bytes(t), PK)) == sent[0]
    # Full wire: "<id>.<signer key id>".
    msg_id = decode_body(wire, len(wire) - 2420 - 64)["id"]
    assert stamp_idempotency_key(wire) == f"{msg_id}.{wire[-2420 - 32:-2420].hex()}"
    assert stamp_idempotency_key(b"\x00junk") is None
