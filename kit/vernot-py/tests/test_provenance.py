# SPDX-License-Identifier: Apache-2.0
"""Model provenance (spec 12.9): signed model records, hashes only."""
import json
import os

import pytest

from vernot import Vernot, create_identity, public_record
from vernot.provenance import (
    MODEL_META_KEY, check_provenance, encode_provenance, model_provenance, parse_provenance, prompt_hash,
)
from vernot.trail import Trail, verify_trail
from vernot.verify import ReplayGuard, VerifyOptions, from_envelope, verify_envelope

ME = create_identity(seed=bytes(range(32)))
PEERS = [public_record(ME)]
SYSTEM = "You are a freight pricing agent."
VECTORS = os.path.join(os.path.dirname(__file__), "..", "..", "..", "test-vectors", "vernot-provenance.json")



def test_hashes_prompts_and_never_carries_text():
    p = model_provenance("anthropic", "claude-opus-5-5", "2026-11-01", prompt=[{"role": "user", "content": "quote CHI-DAL"}],
                         system_prompt=SYSTEM)
    assert p["system_prompt_sha256"] == prompt_hash(SYSTEM)
    text = encode_provenance(p)
    assert "freight" not in text and "CHI-DAL" not in text
    assert parse_provenance(text) == p


def test_refuses_bad_records():
    with pytest.raises(ValueError, match="prompt_sha256"):
        model_provenance("a", "b", prompt_sha256="abc")
    with pytest.raises(ValueError, match="provider"):
        model_provenance("", "b")
    with pytest.raises(ValueError, match="not both"):
        model_provenance("a", "b", prompt="x", prompt_sha256="0" * 64)
    with pytest.raises(ValueError):
        Vernot(ME, PEERS, model={"vernot_model": 1, "provider": "a"})


def test_signed_on_every_message_and_checked():
    model = model_provenance("anthropic", "claude-opus-5-5", system_prompt=SYSTEM)
    v = Vernot(ME, PEERS, model=model)
    env = v.sign({"id": "msg_1", "type": "agent_output", "content": "ok", "confidence": None,
                  "timestamp": "2026-12-10T08:00:00.000Z", "signature": "", "metadata": {}}, ME.key_id)
    v2 = Vernot(ME, PEERS, now=lambda: 1796889600000)
    r = verify_envelope(env, VerifyOptions(v2.resolver, ReplayGuard(now=lambda: 1796889600000), [ME.key_id]))
    assert r.verified, r.reject_reason
    assert check_provenance(r.msg, required=True, model="claude-opus-5-5", system_prompt_sha256=prompt_hash(SYSTEM)) == {"ok": True, "model": model}
    assert check_provenance(r.msg, model=["gpt-x"]) == {"ok": False, "reason": "provenance_mismatch", "detail": "model"}
    assert check_provenance({"metadata": {}}, required=True) == {"ok": False, "reason": "provenance_required"}
    assert check_provenance({"metadata": {MODEL_META_KEY: "{}"}}) == {"ok": False, "reason": "provenance_invalid"}
    wire = bytearray(from_envelope(env))
    at = wire.find(b"claude-opus-5-5")
    assert at > 0
    wire[at] = ord("X")
    from vernot.verify import to_envelope
    forged = verify_envelope(to_envelope(bytes(wire)), VerifyOptions(v2.resolver, ReplayGuard(now=lambda: 1796889600000), [ME.key_id]))
    assert not forged.verified


def test_trail_reports_and_requires_models():
    model = model_provenance("anthropic", "claude-opus-5-5")
    t = Trail(Vernot(ME, PEERS, model=model))
    t.call("k", "quote", {"lane": "CHI-DAL"})
    t.result("k", "$2150")
    t.seal()
    rep = verify_trail(t.records, PEERS, model={"required": True, "provider": "anthropic"})
    assert rep.ok, rep.problems
    assert rep.models == [model]
    plain = Trail(Vernot(ME, PEERS))
    plain.output("hi")
    rep2 = verify_trail(plain.records, PEERS, model={"required": True})
    assert not rep2.ok and "provenance_required" in rep2.problems[0]
    assert verify_trail(plain.records, PEERS).models == []


def test_shared_vectors():
    d = json.load(open(VECTORS, encoding="utf-8"))
    for vec in d["vectors"]:
        i = vec["input"]
        kw = {"prompt": i["prompt"]}
        if "system_prompt" in i:
            kw["system_prompt"] = i["system_prompt"]
        p = model_provenance(i["provider"], i["model"], i.get("version"), **kw)
        assert p["prompt_sha256"] == vec["prompt_sha256"]
        assert encode_provenance(p) == vec["metadata"]
        assert parse_provenance(vec["metadata"]) == p
    for bad in d["invalid_metadata"]:
        assert parse_provenance(bad) is None
