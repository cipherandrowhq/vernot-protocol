# SPDX-License-Identifier: Apache-2.0
"""test-vectors/vernot-v1.json (spec Section 19). The receive policy vectors run in TypeScript only: Python has no receive()."""
import base64
import json
from pathlib import Path

import pytest

from vernot import bqe
from vernot.bindings import bind_tool_result, tool_result_message
from vernot.message import parse_ts
from vernot.verify import KeyRecord, ReplayGuard, StaticKeyResolver, VerifyOptions, parse_envelope_text, verify_bqe, verify_envelope

FX = json.loads((Path(__file__).resolve().parents[3] / "test-vectors" / "vernot-v1.json").read_text("utf-8"))
K, V = FX["keys"], FX["verifier"]
XW = bqe.XWingKey(bytes.fromhex(K["recipient_xwing_seed_hex"]))
SENDER_PK = base64.b64decode(K["signer_public_key_b64"])


def opts() -> VerifyOptions:
    now = lambda: parse_ts(V["now"])  # noqa: E731
    rec = KeyRecord(key_id=K["signer_key_id_hex"], public_key=SENDER_PK, algorithm="ML-DSA-44", registered_at="2026-12-01T00:00:00.000Z")
    return VerifyOptions(resolver=StaticKeyResolver([rec]), replay_guard=ReplayGuard(window_ms=V["window_ms"], max_skew_ms=V["skew_ms"], now=now),
                         recipient_key_ids=V["own_key_ids"], now=now, xwing_keys=[XW])


def code(r) -> str:
    return "verified" if r.verified else r.reject_reason


def test_key_schedule():
    s = FX["bqe3_key_schedule"]
    p = bqe.parse(base64.b64decode(FX["bqe3"][0]["wire_b64"]))
    assert XW.key_id.hex() == K["recipient_xwing_key_id_hex"]
    assert XW.decapsulate(p.ct).hex() == s["ss_hex"]
    k = bqe.message_key(p, bytes.fromhex(K["signer_key_id_hex"]), XW)
    assert k.hex() == s["k_hex"]
    assert p.kc.hex() == s["kc_hex"]
    assert bqe.verify_disclosure(base64.b64decode(FX["bqe3"][0]["wire_b64"]), SENDER_PK, k)[0]


@pytest.mark.parametrize("v", FX["bqe3"], ids=lambda v: v["description"])
def test_bqe3(v):
    assert code(verify_bqe(base64.b64decode(v["wire_b64"]), opts())) == v["expect"]


@pytest.mark.parametrize("v", FX["envelope"], ids=lambda v: v["description"])
def test_envelope(v):
    assert code(verify_envelope(parse_envelope_text(v["json"]), opts())) == v["expect"]


# Python names the expected signer by key_id only, so the agent and owner cases do not apply.
@pytest.mark.parametrize("v", [v for v in FX["reply_signer"] if "agent_id" not in v["expected"]], ids=lambda v: v["description"])
def test_reply_signer(v):
    result = {"content": [{"type": "text", "text": "ok"}]}
    ok, got = bind_tool_result(result, tool_result_message(result, "q", "r", V["now"]), "q", v["signer"]["key_id"], v["expected"].get("key_ids", []))
    assert ("ok" if ok else got) == v["expect"]
