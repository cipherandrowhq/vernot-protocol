# SPDX-License-Identifier: Apache-2.0
"""One-time code and passkey proofs for held Twilio calls. Mirrors kit/vernot-twilio/test/proof.spec.ts."""
import base64
import hashlib
import json
import secrets

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from vernot import create_identity
from vernot.twilio import VernotLine
from vernot.twilio_proof import (MemoryPasskeyStore, OneTimeCode, PasskeyCredential, PasskeyProof, passkey_challenge,
                                 passkey_evidence_sha256, spoken_digits, twilio_sms, verify_passkey_evidence)

SETUP = {"type": "setup", "callSid": "CA9", "direction": "inbound", "from": "+14155550123", "to": "+14155550000"}
RP, ORIGIN = "voice.example.com", "https://voice.example.com"


# The same two constants are asserted in kit/vernot-twilio/test/proof.spec.ts.
VECTOR_CHALLENGE = "9b4eceb2467d2fadbe0de3d507bd76b078551467241d9b9f34ae165b68e6727a"
VECTOR_EVIDENCE = "ef4047d665f55e7f52575e413a553006e6c418605509f3bd1fdbbd0674e10d69"


def b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def mk(proof):
    return VernotLine(create_identity(), create_identity(), proof=proof)


def test_shared_vectors_match_typescript():
    assert passkey_challenge("a" * 64, "b" * 32).hex() == VECTOR_CHALLENGE
    e = {"wire": "a" * 64, "nonce": "b" * 32, "credential": {"id": "cid"}, "authenticatorData": "ad", "clientDataJSON": "cd", "signature": "sg"}
    assert passkey_evidence_sha256(e) == VECTOR_EVIDENCE
    assert spoken_digits("one two 3, four-five six") == "123456"


def test_otp_flow_records_method_and_hides_the_code():
    sent = []
    call = mk(OneTimeCode(deliver=lambda c, ctx: sent.append(c))).call(SETUP)
    ran = []
    pay = call.tool("transfer_funds", lambda p: ran.append(1) or "ok", approval=True)
    held = pay({"amount": 5})
    assert held.status == "needs_confirmation" and held.challenge.kind == "code" and len(sent[0]) == 6
    wrong = "000000" if sent[0] != "000000" else "111111"
    assert call.confirm(wrong).status == "refused" and not ran
    assert call.confirm(" ".join(sent[0])).status == "done" and ran == [1]
    closed = call.close()
    assert closed.report.ok and closed.report.approvals[0]["verified"]
    assert [r for r in call.trail.records if r["kind"] == "approval_granted"][0]["approval"]["method"] == "one_time_code"
    assert sent[0] not in json.dumps(closed.shareable)


def test_three_wrong_codes_deny_and_the_tool_never_runs():
    call = mk(OneTimeCode(deliver=lambda c, ctx: None)).call(SETUP)
    ran = []
    call.tool("transfer_funds", lambda p: ran.append(1), approval=True)({})
    assert call.confirm("000001").status == "refused"
    assert call.confirm("000002").status == "refused"
    out = call.confirm("000003")
    assert (out.status, out.reason) == ("denied", "too_many_tries")
    assert call.confirm("000004").error == "nothing_pending"
    assert not ran
    closed = call.close()
    assert closed.report.ok
    assert "approval_denied" in [r["kind"] for r in call.trail.records]


def test_expired_code_is_denied_and_failed_delivery_is_an_error():
    t = [1000.0]
    code = []
    call = mk(OneTimeCode(deliver=lambda c, ctx: code.append(c), ttl_ms=1000, now=lambda: t[0])).call(SETUP)
    call.tool("x", lambda p: 1, approval=True)({})
    t[0] += 5
    assert call.confirm(code[0]).reason == "expired"

    def down(c, ctx):
        raise RuntimeError("sms down")
    call2 = mk(OneTimeCode(deliver=down)).call(SETUP)
    ran = []
    out = call2.tool("x", lambda p: ran.append(1), approval=True)({})
    assert out.status == "error" and "sms down" in out.error and not ran
    assert call2.close().report.ok


def test_twilio_sms_request_shape():
    seen = {}

    def post(url, headers, body):
        seen.update(url=url, headers=headers, body=body)
        return 201
    twilio_sms("ACx", "tok", "+1800", post=post)("+1415", "code 123")
    assert seen["url"].endswith("/Accounts/ACx/Messages.json") and b"To=%2B1415" in seen["body"]
    assert seen["headers"]["Authorization"] == "Basic " + base64.b64encode(b"ACx:tok").decode()
    with pytest.raises(RuntimeError):
        twilio_sms("ACx", "tok", "+1800", post=lambda *a: 500)("+1415", "x")


class Phone:
    """An ES256 passkey that signs like an authenticator."""

    def __init__(self, count=1):
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.id = b64u(secrets.token_bytes(16))
        self.public = base64.b64encode(self.key.public_key().public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)).decode()
        self.n = count

    def assert_(self, challenge, origin=ORIGIN, flags=0x05, key=None):
        auth = hashlib.sha256(RP.encode()).digest() + bytes([flags]) + self.n.to_bytes(4, "big")
        self.n += 1
        cdj = json.dumps({"type": "webauthn.get", "challenge": challenge, "origin": origin}).encode()
        sig = (key or self.key).sign(auth + hashlib.sha256(cdj).digest(), ec.ECDSA(hashes.SHA256()))
        return {"id": self.id, "authenticatorData": b64u(auth), "clientDataJSON": b64u(cdj), "signature": b64u(sig)}


def held():
    store, sent = MemoryPasskeyStore(), []
    proof = PasskeyProof(RP, ORIGIN, store, deliver=lambda url, ctx: sent.append(url))
    call = mk(proof).call(SETUP)
    ph = Phone()
    store.save(call.principal, PasskeyCredential(ph.id, ph.public, -7, 0))
    ran = []
    out = call.tool("transfer_funds", lambda p: ran.append(1) or "ok", approval=True)({"amount": 900})
    cid = out.challenge.id
    wire = call.trail.records[0]["wire_sha256"]

    def challenge():
        return b64u(passkey_challenge(wire, proof._open[cid]["nonce"]))
    return call, proof, ph, out, cid, sent, ran, challenge


def test_passkey_full_flow_and_offline_evidence_check():
    call, proof, ph, out, cid, sent, ran, challenge = held()
    assert out.status == "needs_confirmation" and out.challenge.kind == "passkey" and sent[0] == f"{ORIGIN}/approve/{cid}"
    assert call.confirm().status == "waiting"
    st, typ, body = proof.route("GET", f"/approve/{cid}")
    assert st == 200 and "transfer_funds" in body and "navigator.credentials.get" in body
    assert proof.route("POST", f"/approve/{cid}", ph.assert_(challenge()))[0] == 200
    assert not ran
    assert call.confirm().status == "done" and ran == [1]
    closed = call.close()
    assert closed.report.ok
    apv = [r for r in call.trail.records if r["kind"] == "approval_granted"][0]["approval"]
    assert apv["method"] == "passkey"
    ev = closed.evidence[0]["evidence"]
    assert apv["reason_sha256"] == passkey_evidence_sha256(ev)
    wire = call.trail.records[0]["wire_sha256"]
    assert verify_passkey_evidence(ev, wire=wire, reason_sha256=apv["reason_sha256"]) == (True, "")
    assert ph.id not in json.dumps(closed.shareable)
    assert not verify_passkey_evidence({**ev, "signature": ev["signature"][:-4] + "AAAA"}, wire=wire, reason_sha256=apv["reason_sha256"])[0]
    assert not verify_passkey_evidence(ev, wire="0" * 64, reason_sha256=apv["reason_sha256"])[0]


def test_passkey_refusals():
    call, proof, ph, out, cid, sent, ran, challenge = held()

    def bad(a):
        return proof.route("POST", f"/approve/{cid}", a)[2]
    assert "wrong_challenge" in bad(ph.assert_(b64u(secrets.token_bytes(32))))
    assert "wrong_origin" in bad(ph.assert_(challenge(), origin="https://evil.example"))
    assert "user_not_verified" in bad(ph.assert_(challenge(), flags=0x01))
    assert "bad_signature" in bad(ph.assert_(challenge(), key=ec.generate_private_key(ec.SECP256R1())))
    assert "unknown_credential" in bad({**ph.assert_(challenge()), "id": "other"})
    assert call.confirm().status == "waiting" and not ran


def test_assertion_for_one_held_call_cannot_approve_another():
    call, proof, ph, out, cid, sent, ran, challenge = held()
    first = ph.assert_(challenge())
    out2 = call.tool("transfer_funds", lambda p: "ok2", approval=True)({"amount": 1})
    assert proof.route("POST", f"/approve/{out2.challenge.id}", first)[0] == 403


def test_single_use_and_sign_count_replay():
    call, proof, ph, out, cid, sent, ran, challenge = held()
    a = ph.assert_(challenge())
    assert proof.route("POST", f"/approve/{cid}", a)[0] == 200
    assert "already_used" in proof.route("POST", f"/approve/{cid}", a)[2]
    call.confirm()
    out2 = call.tool("transfer_funds", lambda p: "ok", approval=True)({})
    wire2 = [r for r in call.trail.records if r["kind"] == "tool_call"][1]["wire_sha256"]
    ch2 = b64u(passkey_challenge(wire2, proof._open[out2.challenge.id]["nonce"]))
    stale = ph.assert_(ch2)
    proof.store.set_sign_count(call.principal, ph.id, 5)  # the server saw a higher counter: clone detection
    assert "sign_count_not_increasing" in proof.route("POST", f"/approve/{out2.challenge.id}", stale)[2]


def test_no_passkey_enrolled_and_expiry_and_enrollment():
    call = mk(PasskeyProof(RP, ORIGIN, MemoryPasskeyStore())).call(SETUP)
    ran = []
    out = call.tool("x", lambda p: ran.append(1), approval=True)({})
    assert (out.status, out.error) == ("error", "no_passkey_enrolled") and not ran
    assert call.close().report.ok

    t = [1000.0]
    store = MemoryPasskeyStore()
    proof = PasskeyProof(RP, ORIGIN, store, ttl_ms=100, now=lambda: t[0])
    call = mk(proof).call(SETUP)
    store.save(call.principal, PasskeyCredential("cid", Phone().public, -7, 0))
    call.tool("x", lambda p: 1, approval=True)({})
    t[0] += 5
    assert call.confirm().reason == "expired"

    store2 = MemoryPasskeyStore()
    p2 = PasskeyProof(RP, ORIGIN, store2)
    path = "/" + p2.enroll_link("caller:abc").split("/", 3)[3]
    assert "credentials.create" in p2.route("GET", path)[2]
    ph = Phone()
    assert p2.route("POST", path, {"id": ph.id, "publicKey": ph.public, "alg": -7})[0] == 200
    assert len(store2.list("caller:abc")) == 1
    assert p2.route("POST", path, {"id": ph.id, "publicKey": ph.public, "alg": -7})[0] == 404
    assert p2.route("GET", "/other") is None
