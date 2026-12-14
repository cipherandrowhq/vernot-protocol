# SPDX-License-Identifier: Apache-2.0
"""The Python SDK against the published TypeScript vectors (test-vectors/)."""
import base64
import json
from pathlib import Path

import pytest

from vernot import composite, mldsa44
from vernot.jcs import IJsonError, es_number, jcs, parse_ijson
from vernot.message import VernotError, parse_ts
from vernot.n import _conf_u16, decode_n, encode_n
from vernot.verify import KeyRecord, ReplayGuard, StaticKeyResolver, VerifyOptions, verify_nq, verify_sj

VEC = Path(__file__).resolve().parents[3] / "test-vectors"
load = lambda name: json.loads((VEC / name).read_text("utf-8"))  # noqa: E731
b64 = lambda s: base64.b64decode(s + "=" * (-len(s) % 4))  # noqa: E731


def test_rfc10073_appendix_e():
    v = load("rfc10073-mldsa44-ed25519.json")
    pk, sk, m, ctx = b64(v["pk"]), b64(v["sk"]), v["m"].encode(), v["ctx"].encode()
    assert composite.keygen(sk)[0] == pk
    assert composite.verify(b64(v["s"]), m, pk)
    assert composite.verify(b64(v["sWithContext"]), m, pk, ctx)
    assert not composite.verify(b64(v["s"]), m, pk, ctx)
    assert composite.verify(composite.sign(m, sk, ctx), m, pk, ctx)


def test_canonical_j():
    for c in load("vernot-sj-nq4.json")["canonical_j"]:
        assert jcs(parse_ijson(c["input"])) == c["canonical"]


@pytest.mark.parametrize("text", ['{"a":1,"a":2}', '{"n":9007199254740993}', '"\\ud800"', '{"x":NaN}', '{"x":1e400}'])
def test_ijson_refuses(text):
    with pytest.raises(IJsonError):
        parse_ijson(text)


@pytest.mark.parametrize("x,want", [(0.0, "0"), (-0.0, "0"), (1.0, "1"), (1.5e-7, "1.5e-7"), (1e21, "1e+21"), (1e20, "100000000000000000000"),
                                    (0.000001, "0.000001"), (1e-7, "1e-7"), (123.456, "123.456"), (-2.15, "-2.15"), (5e-324, "5e-324"),
                                    (1.7976931348623157e308, "1.7976931348623157e+308"), (9007199254740991, "9007199254740991")])
def test_es_numbers(x, want):
    # es_number is the RFC 8785 number form. jcs adds the I-JSON rule on top: an integral number
    # beyond 2^53 - 1 (1e20, 1e21, max double) is refused, as in the TypeScript jcs.
    assert es_number(x) == want
    if float(x).is_integer() and abs(x) > 2**53 - 1:
        with pytest.raises(IJsonError):
            jcs(x)
    else:
        assert jcs(x) == want


def test_core_n_vectors():
    core = load("vernot-core.json")
    for v in core["core"]:
        msg = v["message"]
        wire = encode_n({**msg, "signature": ""})
        assert wire.hex() == v["n_wire_hex"]
        back = decode_n(wire)
        assert {k: back[k] for k in ("id", "type", "content", "confidence", "metadata", "timestamp")} == \
               {k: msg[k] for k in ("id", "type", "content", "confidence", "metadata", "timestamp")}


def test_confidence_encoding():
    for c in load("vernot-negative.json")["confidence_encoding"]:
        assert _conf_u16(c["confidence"]) == c["uint16"]


def test_n_decode_reject_and_accept():
    neg = load("vernot-negative.json")
    for v in neg["n_decode_reject"]:
        with pytest.raises(VernotError) as e:
            decode_n(bytes.fromhex(v["wire_hex"]))
        assert e.value.code == v["expect"], v["description"]
    for v in neg["n_decode_accept"]:
        got = decode_n(bytes.fromhex(v["wire_hex"]))
        if "confidence" in v:
            assert got["confidence"] == v["confidence"], v["description"]


def _nq2_opts(core, now_ms, recipient_ids, broadcast=False, status="active", key_b64=None, key_id=None):
    pk = b64(key_b64)
    kid = key_id
    rec = KeyRecord(kid, pk, "ML-DSA-44")
    if status == "revoked":
        rec.revoked_at = "2026-01-01T00:00:00.000Z"
    if status == "expired":
        rec.expires_at = "2026-01-01T00:00:00.000Z"
    recs = [] if status == "unknown" else [rec]
    return VerifyOptions(StaticKeyResolver(recs), ReplayGuard(now=lambda: now_ms), recipient_ids, broadcast, now=lambda: now_ms)


def test_nq2_vectors():
    core = load("vernot-core.json")
    k = core["keys"]
    for v in core["nq2"]:
        wire = b64(v["wire_b64"])
        now = parse_ts(v["message"]["timestamp"])
        r = verify_nq(wire, _nq2_opts(core, now, [v["to_hex"]], key_b64=k["signer_public_key_b64"], key_id=k["signer_key_id_hex"]))
        assert r.verified, r.reject_reason
        assert r.msg["content"] == v["message"]["content"]
        assert r.msg["metadata"] == v["message"]["metadata"]


def test_negative_verify_vectors_for_nq():
    neg = load("vernot-negative.json")
    k = neg["keys"]
    d = neg["verifier_defaults"]
    ran = 0
    guard = None
    for v in neg["verify"]:
        wire = b64(v["wire_b64"])
        if wire and wire[0] not in (0x11, 0x42, 0x0F):
            continue
        cfg = {**d, **v["verifier"]}
        if cfg.get("allow_legacy_nq"):
            continue  # NQ version 1 is not in the Python SDK
        for dl in v["deliveries"]:
            now = parse_ts(dl["clock"])
            status = cfg.get("signer_status", "active")
            rec = KeyRecord(k["signer_key_id_hex"], b64(k["signer_public_key_b64"]), "ML-DSA-44")
            if status == "revoked":
                rec.revoked_at = "2026-01-01T00:00:00.000Z"
            if status == "expired":
                rec.expires_at = "2026-01-01T00:00:00.000Z"
            if guard is None or (dl is v["deliveries"][0] and not v.get("shares_state_with_previous")):
                guard = ReplayGuard(window_ms=cfg["window_ms"], max_skew_ms=cfg["skew_ms"], now=lambda: clock[0])
            clock = [now]
            guard._now = lambda: clock[0]
            opts = VerifyOptions(StaticKeyResolver([] if status == "unknown" else [rec]), guard, cfg["own_key_ids"],
                                 cfg["accept_broadcast"], now=lambda: clock[0])
            r = verify_nq(wire, opts)
            got = "verified" if r.verified else r.reject_reason
            assert got == dl["expect"], v["description"]
            ran += 1
    assert ran >= 22


def test_sj1_and_nq4_vectors():
    g = load("vernot-sj-nq4.json")
    vf = g["verifier"]
    now = parse_ts(vf["now"])
    recs = [KeyRecord(x["key_id"], bytes.fromhex(x["public_key"]), x["algorithm"]) for x in g["keys"]]
    mk = lambda: VerifyOptions(StaticKeyResolver(recs), ReplayGuard(window_ms=vf["window_ms"], max_skew_ms=vf["skew_ms"], now=lambda: now),  # noqa: E731
                               vf["recipient_key_ids"], vf["accept_broadcast"], now=lambda: now)
    for v in g["sj1"]:
        r = verify_sj(v["envelope"], mk())
        assert ("verified" if r.verified else r.reject_reason) == v["expect"], v["name"]
    for v in g["nq4"]:
        r = verify_nq(bytes.fromhex(v["wire"]), mk())
        assert ("verified" if r.verified else r.reject_reason) == v["expect"], v["name"]


def test_mldsa_seed_matches_typescript_public_key():
    g = load("vernot-sj-nq4.json")
    ml = next(x for x in g["keys"] if x["algorithm"] == "ML-DSA-44")
    assert mldsa44.keygen(bytes.fromhex(ml["seed"]))[0].hex() == ml["public_key"]
