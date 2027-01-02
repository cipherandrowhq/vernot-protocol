# SPDX-License-Identifier: Apache-2.0
"""x402 request-receipt and WAG binding in Python, and against TypeScript both ways."""
import json
import shutil
import subprocess
import time
from pathlib import Path

import pytest

from vernot import Vernot, create_identity, now_iso, public_record
from vernot.wag import WAG_ATH_KEY, check_wag_caller, wag_token_hash
from vernot.x402 import (EXT_KEY, HttpRequestFacts, HttpResponseFacts, attach_request, attach_response, bind_request,
                         bind_response, declare_request_receipt, echo_matches, from_header, request_envelope,
                         request_message, response_envelope, response_message, to_header)

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/x402-wag-interop.ts"
TSX = ROOT / "node_modules/.bin/tsx"
needs_ts = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")

PY = create_identity(seed=bytes([0x62]) * 32)
TS = create_identity(seed=bytes([0x61]) * 32)
REQ = HttpRequestFacts("post", "https://api.example.com/quote?lane=CHI-DAL", '{"miles":100,"note":"café ✓"}'.encode())
RES = HttpResponseFacts(200, b'{"rate_per_mile":2.15}')
PAYMENT = {"x402Version": 2,
           "accepted": {"scheme": "exact", "network": "eip155:8453", "amount": "10000", "asset": "0xUSDC", "payTo": "0xServer"},
           "payload": {"signature": "0xabc", "authorization": {"from": "0xClient", "nonce": "0x01"}}}
SETTLEMENT = {"success": True, "transaction": "0xtx", "network": "eip155:8453", "payer": "0xClient"}


def pair():
    c, s = create_identity(), create_identity()
    return c, s, Vernot(c, [public_record(s)]), Vernot(s, [public_record(c)])


def paid_request(cv, server_key_id, payment=PAYMENT, req=REQ):
    declared = declare_request_receipt(server_key_id, ["NQ2"], True)[EXT_KEY]
    return declared, attach_request(payment, declared, cv.sign(request_message(req, payment, "req-1"), server_key_id))


def test_round_trip():
    c, s, cv, sv = pair()
    declared, payment = paid_request(cv, s.key_id)
    payment = from_header(to_header(payment))  # over the X-PAYMENT header
    assert echo_matches(payment, declared)
    r = sv.verify(request_envelope(payment), any_sender=True)
    assert r.verified
    ok, request_id = bind_request(payment, REQ, r.msg, r.format)
    assert ok and request_id == "req-1"
    settlement = attach_response(SETTLEMENT, sv.sign(response_message(RES, SETTLEMENT, request_id, "res-1"), r.key_id))
    rr = cv.verify(response_envelope(from_header(to_header(settlement))), any_sender=True)
    assert rr.verified and bind_response(settlement, RES, rr.msg, request_id, rr.key_id, [s.key_id])


@pytest.mark.parametrize("change", ["body", "method", "url", "amount", "payload"])
def test_request_bound_to_http_request_and_payment(change):
    c, s, cv, sv = pair()
    _, payment = paid_request(cv, s.key_id)
    req = REQ
    if change == "body":
        req = HttpRequestFacts(REQ.method, REQ.url, b"{}")
    elif change == "method":
        req = HttpRequestFacts("GET", REQ.url, REQ.body)
    elif change == "url":
        req = HttpRequestFacts(REQ.method, REQ.url + "&x=1", REQ.body)
    elif change == "amount":
        payment = {**payment, "accepted": {**payment["accepted"], "amount": "1"}}
    else:
        payment = {**payment, "payload": {**payment["payload"], "signature": "0xother"}}
    r = sv.verify(request_envelope(payment), any_sender=True)
    assert r.verified
    assert bind_request(payment, req, r.msg, r.format) == (False, "binding_mismatch")


def test_edited_declaration_is_caught():
    c, s, cv, sv = pair()
    declared, payment = paid_request(cv, s.key_id)
    payment["extensions"][EXT_KEY]["info"]["required"] = False
    assert not echo_matches(payment, declared)


def test_format_not_declared_is_refused():
    c, s, cv, sv = pair()
    declared = declare_request_receipt(s.key_id, ["NQ3"], True)[EXT_KEY]
    with pytest.raises(ValueError, match="format_not_allowed"):
        attach_request(PAYMENT, declared, cv.sign(request_message(REQ, PAYMENT, "r"), s.key_id))


def test_declaration_rules():
    with pytest.raises(ValueError):
        declare_request_receipt("a" * 64, ["BQE"], True)  # BQE needs encKeyId
    with pytest.raises(ValueError):
        declare_request_receipt("a" * 64, ["NQ2"], True, enc_key_id="b" * 64)  # and only with BQE
    with pytest.raises(ValueError):
        declare_request_receipt("a" * 64, ["NQ2", "BQE"], True, enc_key_id="a" * 64)


def test_response_must_come_from_the_server_and_match():
    c, s, cv, sv = pair()
    settlement = attach_response(SETTLEMENT, sv.sign(response_message(RES, SETTLEMENT, "req-1", "res-1"), c.key_id))
    r = cv.verify(response_envelope(settlement), any_sender=True)
    assert r.verified
    assert not bind_response(settlement, RES, r.msg, "req-1", r.key_id, [c.key_id])  # not the server we paid
    assert not bind_response(settlement, HttpResponseFacts(200, b"{}"), r.msg, "req-1", r.key_id, [s.key_id])
    assert not bind_response(settlement, RES, r.msg, "req-other", r.key_id, [s.key_id])
    assert not bind_response({**settlement, "transaction": "0xother"}, RES, r.msg, "req-1", r.key_id, [s.key_id])


# ─── WAG ───────────────────────────────────────────────────────────────────

CLAIMS = {"iss": "https://as.example.com", "sub": "agent:rebooker", "exp": int(time.time()) + 600}
TOKEN = "eyJhbGciOiJFUzI1NiJ9.payload.sig"


def wag_msg(token=TOKEN):
    return {"id": f"wag-{time.time_ns()}", "type": "task_request", "content": "rebook CHI-DAL", "confidence": None,
            "metadata": {WAG_ATH_KEY: wag_token_hash(token)}, "timestamp": "", "signature": ""}


def signed_wag(token=TOKEN, signer=None):
    c, s, cv, sv = pair()
    signer = signer or c
    v = Vernot(signer, [public_record(s)])
    m = {**wag_msg(token), "timestamp": now_iso()}
    r = Vernot(s, [public_record(signer)]).verify(v.sign(m, s.key_id), any_sender=True)
    return c, r


def test_wag_ok():
    c, r = signed_wag()
    out = check_wag_caller(r, CLAIMS, TOKEN, {CLAIMS["iss"]: {CLAIMS["sub"]: [c.key_id]}}, trusted_issuers=[CLAIMS["iss"]])
    assert out.ok and out.key_id == c.key_id and out.sub == CLAIMS["sub"]


@pytest.mark.parametrize("case,reason", [
    ("other_key", "signer_not_agent"), ("other_token", "token_not_bound"), ("expired", "token_expired"),
    ("untrusted", "untrusted_issuer"), ("no_binding", "no_binding"), ("bad_claims", "bad_claims"),
])
def test_wag_refusals(case, reason):
    c, r = signed_wag()
    claims, token, bindings, trusted = dict(CLAIMS), TOKEN, {CLAIMS["iss"]: {CLAIMS["sub"]: [c.key_id]}}, None
    if case == "other_key":
        bindings = {CLAIMS["iss"]: {CLAIMS["sub"]: ["f" * 64]}}
    elif case == "other_token":
        token = TOKEN + "x"
    elif case == "expired":
        claims["exp"] = int(time.time()) - 1
    elif case == "untrusted":
        trusted = ["https://other.example.com"]
    elif case == "no_binding":
        claims["sub"] = "agent:other"
    else:
        claims["sub"] = ""
    assert check_wag_caller(r, claims, token, bindings, trusted_issuers=trusted).reason == reason


def test_wag_unverified_is_refused():
    from vernot.verify import VerifyResult
    out = check_wag_caller(VerifyResult(False, None, reject_reason="bad_signature"), CLAIMS, TOKEN, {})
    assert out.reason == "not_verified" and out.reject_reason == "bad_signature"


# ─── Against TypeScript ────────────────────────────────────────────────────


def tsx(*args):
    r = subprocess.run([str(TSX), str(SCRIPT), *args], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


@needs_ts
def test_typescript_client_python_server(tmp_path):
    got = tsx("client")
    pv = Vernot(PY, [public_record(TS)])
    payment = from_header(got["header"])
    assert echo_matches(payment, got["declared"])
    r = pv.verify(request_envelope(payment), any_sender=True)
    assert r.verified and r.key_id == TS.key_id
    ok, request_id = bind_request(payment, REQ, r.msg, r.format)
    assert ok and request_id == "req-ts-1"
    assert bind_request(payment, HttpRequestFacts(REQ.method, REQ.url, b"{}"), r.msg, r.format)[0] is False
    settlement = attach_response(SETTLEMENT, pv.sign(response_message(RES, SETTLEMENT, request_id, "res-py-1"), r.key_id))
    f = tmp_path / "res.json"
    f.write_text(json.dumps({"header": to_header(settlement), "request_id": request_id}))
    out = tsx("check-response", str(f))
    assert out == {"verified": True, "bound": True, "other_body": False, "wrong_signer": False}


@needs_ts
def test_python_client_typescript_server(tmp_path):
    pv = Vernot(PY, [public_record(TS)])
    declared, payment = paid_request(pv, TS.key_id)
    f = tmp_path / "req.json"
    f.write_text(json.dumps({"declared": declared, "header": to_header(payment)}))
    out = tsx("server", str(f))
    assert out["echo"] and out["verified"] and out["bound"] == {"ok": True, "requestId": "req-1"}
    assert out["other"] == {"ok": False, "reason": "binding_mismatch"}
    settlement = from_header(out["header"])
    r = pv.verify(response_envelope(settlement), any_sender=True)
    assert r.verified and bind_response(settlement, RES, r.msg, "req-1", r.key_id, [TS.key_id])


@needs_ts
def test_wag_typescript_to_python():
    got = tsx("wag-sign", TOKEN)
    assert got["hash"] == wag_token_hash(TOKEN)
    r = Vernot(PY, [public_record(TS)]).verify(got["env"], any_sender=True)
    assert check_wag_caller(r, CLAIMS, TOKEN, {CLAIMS["iss"]: {CLAIMS["sub"]: [TS.key_id]}}).ok
    assert check_wag_caller(r, CLAIMS, TOKEN + "x", {CLAIMS["iss"]: {CLAIMS["sub"]: [TS.key_id]}}).reason == "token_not_bound"


@needs_ts
def test_wag_python_to_typescript(tmp_path):
    env = Vernot(PY, [public_record(TS)]).sign({**wag_msg(), "timestamp": now_iso()}, TS.key_id)
    f = tmp_path / "wag.json"
    f.write_text(json.dumps({"env": env, "token": TOKEN, "claims": CLAIMS}))
    out = tsx("wag-check", str(f))
    assert out["hash"] == wag_token_hash(TOKEN)
    assert out["ok"]["ok"] is True and out["ok"]["keyId"] == PY.key_id
    assert out["other_token"] == {"ok": False, "reason": "token_not_bound"}


@pytest.mark.parametrize("ext", [None, "x", [1], {EXT_KEY: None}, {EXT_KEY: "x"}, {EXT_KEY: {"info": "x"}}, {EXT_KEY: {"info": None}}, {EXT_KEY: {"info": {"x": 2**60}}},
                                 {EXT_KEY: {"info": {"request": "x", "response": 1, "formats": 1}}}])
def test_a_payment_with_odd_extensions_is_refused_without_an_error(ext):
    from vernot import x402
    p = {"extensions": ext}
    assert x402.request_envelope(p) is None and x402.response_envelope(p) is None
    assert x402.echo_matches(p, {"info": {"formats": ["NQ2"]}}) is False
    assert x402.bind_request(p, None, {}, "NQ2") == (False, "invalid_message")


@pytest.mark.parametrize("payment", [{}, {"accepted": {}, "payload": {"x": 2**60}}, {"accepted": None}])
def test_a_payment_it_cannot_hash_is_refused_without_an_error(payment):
    from vernot import x402
    facts = HttpRequestFacts("GET", "https://a.example/")
    msg = {"type": "task_request", "content": x402.request_content(facts), "metadata": {}, "id": "1"}
    p = {**payment, "extensions": {EXT_KEY: {"info": {"formats": ["NQ2"]}}}}
    assert x402.bind_request(p, facts, msg, "NQ2") == (False, "binding_mismatch")
