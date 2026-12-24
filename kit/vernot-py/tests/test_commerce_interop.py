# SPDX-License-Identifier: Apache-2.0
"""Commerce bindings (AP2, UCP, ACP, x402 evidence) in Python, checked against TypeScript both ways: each side
verifies what the other made, and both write the same evidence record (same JCS bytes) for the same artifact."""
import json
import os
import shutil
import subprocess
import time
from pathlib import Path

import pytest

from vernot import Vernot, create_identity, public_record
from vernot.commerce import EvidenceIndex, check_evidence, witness, x402_evidence
from vernot.commerce.acp import ACP_EXTENSION, acp_evidence, verify_acp_request
from vernot.commerce.ap2 import AP2_DEFAULT_ALGS, closed_mandate_refs, mandate_evidence, receipt_evidence
from vernot.commerce.jose import b64url, generate_jose_signer, hash_ascii, sign_compact_jws
from vernot.commerce.sdjwt import parse_sd_token, sd_hash
from vernot.commerce.ucp import checkout_evidence, sign_checkout, verify_checkout
from vernot.jcs import jcs
from vernot.verify import StaticKeyResolver

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/commerce-interop.ts"
TSX = ROOT / "node_modules/.bin/tsx"
needs_ts = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")

ACP_BODY = {"items": [{"id": "item_123", "quantity": 1}], "fulfillment_address": {"name": "Test Buyer", "city": "Dallas"}, "note": "café ✓"}
PAYMENT = {"x402Version": 2, "accepted": {"scheme": "exact", "network": "eip155:84532", "amount": "10000"}, "payload": {"signature": "0x" + "2d" * 65}}


def tsx(*args):
    r = subprocess.run([str(TSX), str(SCRIPT), *map(str, args)], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


# ─── AP2 fixtures in Python (same shape as src/vernot/__tests__/commerceFixtures.ts) ──

def _salt():
    return b64url(os.urandom(16))


def _disclose(arr):
    return b64url(json.dumps(arr, separators=(",", ":"), ensure_ascii=False).encode())


def _issue(signer, typ, claims, item, sd_props=None):
    disclosures, item_sd = [], []
    for k, v in (sd_props or {}).items():
        d = _disclose([_salt(), k, v])
        disclosures.append(d)
        item_sd.append(hash_ascii(d))
    full = {**item, "_sd": item_sd} if item_sd else item
    di = _disclose([_salt(), full])
    disclosures.append(di)
    payload = {"delegate_payload": [{"...": hash_ascii(di)}], **claims, "_sd_alg": "sha-256"}
    jwt = sign_compact_jws(signer, {"typ": typ}, json.dumps(payload, separators=(",", ":")).encode())
    return jwt + "~" + "".join(f"{d}~" for d in disclosures)


def ap2_parties():
    return {"user": generate_jose_signer("ES256", "user-key-1"), "agent": generate_jose_signer("ES256"),
            "merchant": generate_jose_signer("ES256", "merchant-key-1")}


def _now():
    return int(time.time())


def _open(p, vct, constraints):
    return _issue(p["user"], "example+sd-jwt", {}, {"vct": vct, "constraints": constraints, "cnf": {"jwk": p["agent"].public_jwk},
                                                     "iat": _now(), "exp": _now() + 3600})


def _close(p, opn, item, aud, sd_props=None):
    hop = _issue(p["agent"], "kb+sd-jwt", {"iat": _now(), "aud": aud, "nonce": _salt(), "sd_hash": sd_hash(parse_sd_token(opn))}, item, sd_props)
    return f"{opn[:-1]}~~{hop}"


def py_ap2():
    p = ap2_parties()
    cjwt = sign_compact_jws(p["merchant"], {"typ": "JWT"}, json.dumps({"id": "chk_1", "total": 19900}).encode())
    closed_c = _close(p, _open(p, "mandate.checkout.open.1", [{"type": "checkout.allowed_merchants"}]),
                      {"vct": "mandate.checkout.1", "checkout_hash": hash_ascii(cjwt)}, "merchant", {"checkout_jwt": cjwt})
    ref = closed_mandate_refs(closed_c)["sdk"]
    closed_p = _close(p, _open(p, "mandate.payment.open.1", [{"type": "payment.amount_range", "currency": "USD", "max": 20000}]),
                      {"vct": "mandate.payment.1", "transaction_id": ref, "payment_amount": {"amount": 19900, "currency": "USD"}},
                      "credential-provider")
    rcpt = sign_compact_jws(p["merchant"], {"typ": "JWT"},
                            json.dumps({"status": "Success", "iss": "merchant_1", "iat": _now(), "reference": ref, "order_id": "ord_9"}).encode())
    return p, closed_c, closed_p, rcpt


def sample_checkout(cid="chk_abc123", total=19900):
    return {"ucp": {"version": "2026-08-25"}, "id": cid, "status": "ready_for_complete", "currency": "USD",
            "line_items": [{"id": "li_1", "item": {"id": "supershoe_gold_9", "title": "SuperShoe Gold", "price": total}, "quantity": 1,
                            "totals": [{"type": "total", "amount": total}]}],
            "totals": [{"type": "subtotal", "amount": total}, {"type": "total", "amount": total}], "links": []}


def same(a, b):
    assert jcs(a) == jcs(b)


# ─── Python only ────────────────────────────────────────────────────────────

def test_ap2_chain_receipts_and_double_spend():
    p, closed_c, closed_p, rcpt = py_ap2()
    root = lambda h, pl: p["user"].public_jwk  # noqa: E731
    m = mandate_evidence(closed_c, "checkout", AP2_DEFAULT_ALGS, root, merchant_key=lambda h: p["merchant"].public_jwk, now=_now())
    assert m["ok"], m
    assert [s["role"] for s in m["evidence"]["signatures"]] == ["user", "agent", "merchant"]
    pay = mandate_evidence(closed_p, "payment", AP2_DEFAULT_ALGS, root, now=_now())
    assert pay["ok"] and pay["evidence"]["links"]["transaction_id"] == closed_mandate_refs(closed_c)["sdk"]
    assert mandate_evidence(closed_c, "checkout", AP2_DEFAULT_ALGS, lambda h, pl: p["agent"].public_jwk)["reason"] == "bad_signature"
    assert mandate_evidence(closed_c, "checkout", ["ES384"], root)["reason"] == "alg_not_allowed"
    assert mandate_evidence(closed_c, "checkout", AP2_DEFAULT_ALGS, root, now=_now() + 7200)["reason"] == "expired"
    r = receipt_evidence(rcpt, "checkout", AP2_DEFAULT_ALGS, lambda h: p["merchant"].public_jwk, presentation=closed_c)
    assert r["ok"] and r["reference_form"] == "sdk"
    assert receipt_evidence(rcpt, "checkout", AP2_DEFAULT_ALGS, lambda h: p["merchant"].public_jwk, presentation=closed_p)["reason"] == "reference_mismatch"

    idx = EvidenceIndex()
    idx.add(m["evidence"])
    p2_closed = _close(p, closed_c.split("~~")[0] + "~", {"vct": "mandate.checkout.1", "checkout_hash": hash_ascii("x")}, "merchant", {"checkout_jwt": "x"})
    m2 = mandate_evidence(p2_closed, "checkout", AP2_DEFAULT_ALGS, root)
    idx.add(m2["evidence"])
    uses = idx.open_mandate_uses(m["evidence"]["links"]["open_mandate"])
    assert uses["double_spend"] and len(uses["live"]) == 2
    assert len(idx.trail(m["evidence"]["links"]["closed_mandate"])) >= 1


@pytest.mark.parametrize("hybrid", [False, True])
def test_ucp_sign_and_verify(hybrid):
    es = generate_jose_signer("ES256", "merchant_2026")
    me = create_identity(hybrid)
    res = StaticKeyResolver([public_record(me, "merchant.example", "Merchant")])
    signed = sign_checkout(sample_checkout(), es, Vernot(me, [], format="json"))
    r = verify_checkout(signed, [es.public_jwk], res, negotiated=True)
    assert r["ok"] and r["cosign"]["alg"] == ("MLDSA44-Ed25519" if hybrid else "ML-DSA-44")
    assert not verify_checkout({**signed, "status": "canceled"}, [es.public_jwk], res, negotiated=True)["ok"]
    stripped = {k: v for k, v in signed.items() if k != "vernot"}
    assert not verify_checkout(stripped, [es.public_jwk], res, negotiated=True)["ok"]


def test_acp_complete_links_the_payment_token():
    """The token in the 2026-04-17 shape (instrument.credential) and in the older flat one give the same payment link."""
    new = {"payment_data": {"handler_id": "card_tokenized", "instrument": {"type": "card", "credential": {"type": "spt", "token": "spt_123"}}}}
    a = acp_evidence("checkout_complete", "m", "2026-04-17", new, session_id="cs_1")["links"]
    b = acp_evidence("checkout_complete", "m", "2025-09-29", {"payment_data": {"token": "spt_123"}}, session_id="cs_1")["links"]
    r = acp_evidence("delegate_payment_response", "m", "2026-04-17", {"id": "spt_123"}, session_id="cs_1")["links"]
    assert a["payment_ref"] == b["payment_ref"] == r["payment_ref"]
    assert ACP_EXTENSION["name"] == "dev.vernot.commerce.evidence"


def test_acp_and_witness():
    s = generate_jose_signer("ES256")
    ts = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    sig = b64url(s.sign(jcs(ACP_BODY).encode()))
    v = verify_acp_request({"signature": sig, "Timestamp": ts}, ACP_BODY, s.public_jwk, "ES256", ["ES256"])
    assert v["ok"] and v["quantum_safe"] is False
    assert verify_acp_request({"Signature": sig, "Timestamp": ts}, {**ACP_BODY, "note": "x"}, s.public_jwk, "ES256", ["ES256"])["reason"] == "bad_signature"
    assert verify_acp_request({"Signature": sig, "Timestamp": "2020-01-01T00:00:00Z"}, ACP_BODY, s.public_jwk, "ES256", ["ES256"])["reason"] == "stale"
    assert verify_acp_request({"Signature": sig, "Timestamp": ts}, ACP_BODY, s.public_jwk, "ES256", ["EdDSA"])["reason"] == "alg_not_allowed"
    me = create_identity()
    w = witness(acp_evidence("checkout_create", "m", "2026-04-17", ACP_BODY, v, session_id="cs_1"), Vernot(me, []))
    res = StaticKeyResolver([public_record(me)])
    got = check_evidence(w["envelope"], None, res, artifact=jcs(ACP_BODY))
    assert got["ok"] and got["evidence"] == w["evidence"]
    assert check_evidence(w["envelope"], None, res, artifact="other")["reason"] == "artifact_mismatch"


# ─── Across languages ───────────────────────────────────────────────────────

@needs_ts
def test_python_checks_typescript_artifacts_and_writes_the_same_evidence():
    a = tsx("make")
    ap2 = a["ap2"]
    root = lambda h, pl: ap2["user"]  # noqa: E731
    m = mandate_evidence(ap2["closedC"], "checkout", AP2_DEFAULT_ALGS, root, merchant_key=lambda h: ap2["merchant"])
    assert m["ok"]
    same(m["evidence"], ap2["mandate"]["evidence"])
    same(mandate_evidence(ap2["closedP"], "payment", AP2_DEFAULT_ALGS, root)["evidence"], ap2["payment"]["evidence"])
    r = receipt_evidence(ap2["rcpt"], "checkout", AP2_DEFAULT_ALGS, lambda h: ap2["merchant"], presentation=ap2["closedC"])
    same(r["evidence"], ap2["receipt"]["evidence"])

    ts = create_identity(False, bytes([0x91]) * 32)
    res = StaticKeyResolver([public_record(ts, "merchant.example", "Merchant")])
    u = verify_checkout(a["ucp"]["checkout"], a["ucp"]["keys"], res, negotiated=True)
    assert u["ok"] and a["ucp"]["ok"]
    same(checkout_evidence(a["ucp"]["checkout"], "https://merchant.example", "2026-08-25", u["merchant"], u["cosign"]), a["ucp"]["evidence"])
    assert not verify_checkout({**a["ucp"]["checkout"], "status": "canceled"}, a["ucp"]["keys"], res, negotiated=True)["ok"]

    acp = a["acp"]
    v = verify_acp_request(acp["headers"], acp["body"], acp["key"], "EdDSA", ["EdDSA", "ES256"])
    assert v["ok"]
    same(acp_evidence("checkout_create", "merchant.example", "2026-04-17", acp["body"], v, session_id="cs_1"), acp["evidence"])
    same(x402_evidence(a["x402"]["payment"], "eip155:84532", checkout_hash="abc"), a["x402"]["evidence"])

    env = {"vernot": 1, "format": "NQ2", "key_id": a["witnessed"]["key_id"], "wire": a["witnessed"]["wire"]}
    got = check_evidence(env, None, res, artifact=ap2["closedC"])
    assert got["ok"] and got["signer_key_id"] == ts.key_id
    same(got["evidence"], a["witnessed"]["evidence"])


@needs_ts
def test_typescript_checks_python_artifacts_and_writes_the_same_evidence(tmp_path):
    p, closed_c, closed_p, rcpt = py_ap2()
    root = lambda h, pl: p["user"].public_jwk  # noqa: E731
    mk = lambda h: p["merchant"].public_jwk  # noqa: E731
    me = create_identity(False, bytes([0x92]) * 32)
    es = generate_jose_signer("ES256", "merchant_2026")
    checkout = sign_checkout(sample_checkout(), es, Vernot(me, [], format="json"))
    acp_s = generate_jose_signer("ES256")
    headers = {"Signature": b64url(acp_s.sign(jcs(ACP_BODY).encode())), "Timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    m = mandate_evidence(closed_c, "checkout", AP2_DEFAULT_ALGS, root, merchant_key=mk)
    w = witness(m["evidence"], Vernot(me, []))
    f = tmp_path / "artifacts.json"
    f.write_text(json.dumps({
        "ap2": {"closedC": closed_c, "closedP": closed_p, "rcpt": rcpt, "user": p["user"].public_jwk, "merchant": p["merchant"].public_jwk},
        "ucp": {"checkout": checkout, "keys": [es.public_jwk]},
        "acp": {"body": ACP_BODY, "headers": headers, "key": acp_s.public_jwk},
        "x402": {"payment": PAYMENT}, "witnessed": {"envelope": w["envelope"]},
    }))
    t = tsx("check", f)
    assert t["mandate"]["ok"] and t["payment"]["ok"] and t["receipt"]["ok"]
    same(t["mandate"]["evidence"], m["evidence"])
    same(t["payment"]["evidence"], mandate_evidence(closed_p, "payment", AP2_DEFAULT_ALGS, root)["evidence"])
    same(t["receipt"]["evidence"], receipt_evidence(rcpt, "checkout", AP2_DEFAULT_ALGS, mk, presentation=closed_c)["evidence"])
    res = StaticKeyResolver([public_record(me, "merchant.example", "Merchant")])
    u = verify_checkout(checkout, [es.public_jwk], res, negotiated=True)
    assert t["ucp"]["ok"] and t["ucp"]["cosign"]["ok"] and t["ucp"]["edited"] is False
    same(t["ucp"]["evidence"], checkout_evidence(checkout, "https://merchant.example", "2026-08-25", u["merchant"], u["cosign"]))
    v = verify_acp_request(headers, ACP_BODY, acp_s.public_jwk, "ES256", ["EdDSA", "ES256"])
    assert t["acp"]["verdict"]["ok"]
    same(t["acp"]["evidence"], acp_evidence("checkout_create", "merchant.example", "2026-04-17", ACP_BODY, v, session_id="cs_1"))
    same(t["x402"], x402_evidence(PAYMENT, "eip155:84532", checkout_hash="abc"))
    assert t["witnessed"]["ok"] and t["witnessed"]["signer"] == me.key_id
    same(t["witnessed"]["evidence"], m["evidence"])
    assert t["witnessedOther"] == {"ok": False, "reason": "artifact_mismatch"}
