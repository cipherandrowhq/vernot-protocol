# SPDX-License-Identifier: Apache-2.0
"""ML-DSA-44 signatures on A2A Agent Cards (spec 12.5), and TypeScript interop."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from vernot.verify import b64url

from vernot import create_identity, public_record
from vernot.a2a_card import sign_agent_card, verify_agent_card
from vernot.verify import StaticKeyResolver

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/card-interop.ts"
TSX = ROOT / "node_modules/.bin/tsx"
needs_ts = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")
CARD = {"name": "Acme billing agent — café ✓", "version": "1.0.0", "capabilities": {"streaming": True}, "skills": [{"id": "refund", "name": "Refund"}]}


def tsx(*args):
    r = subprocess.run([str(TSX), str(SCRIPT), *args], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_sign_verify_and_tamper():
    me = create_identity()
    res = StaticKeyResolver([public_record(me, "billing", "acme")])
    signed = sign_agent_card(CARD, me)
    assert verify_agent_card(signed, res, key_ids=[me.key_id]) == {"ok": True, "key_id": me.key_id, "agent_id": "billing", "owner": "acme"}
    assert verify_agent_card({**signed, "name": "Evil"}, res, key_ids=[me.key_id]) == {"ok": False, "reason": "bad_signature"}
    assert verify_agent_card(signed, StaticKeyResolver([]), key_ids=[me.key_id]) == {"ok": False, "reason": "key_unknown"}
    assert verify_agent_card(CARD, res, key_ids=[me.key_id]) == {"ok": False, "reason": "signature_required"}
    with pytest.raises(TypeError):
        sign_agent_card(CARD, create_identity(hybrid=True))


def test_expected_signer_and_strict_header():
    me, them = create_identity(), create_identity()
    res = StaticKeyResolver([public_record(me, "billing", "acme"), public_record(them, "other", "mallory")])
    signed = sign_agent_card(CARD, them)
    assert verify_agent_card(signed, res, key_ids=[me.key_id]) == {"ok": False, "reason": "wrong_signer"}
    assert verify_agent_card(signed, res, owner="acme") == {"ok": False, "reason": "wrong_signer"}
    assert verify_agent_card(signed, res, agent_id="other", owner="mallory")["ok"]
    with pytest.raises(TypeError):
        verify_agent_card(signed, res)
    mine = sign_agent_card(CARD, me)
    dup = b64url(f'{{"alg":"ML-DSA-44","typ":"JOSE","kid":"{them.key_id}","kid":"{me.key_id}"}}'.encode())
    forged = {**mine, "signatures": [{**mine["signatures"][0], "protected": dup}]}
    assert verify_agent_card(forged, res, key_ids=[me.key_id]) == {"ok": False, "reason": "bad_signature"}


@needs_ts
def test_python_verifies_typescript_card():
    ts = create_identity(seed=bytes([0x51]) * 32)
    assert verify_agent_card(tsx("sign"), StaticKeyResolver([public_record(ts, "ts", "acme")]), key_ids=[ts.key_id])["ok"]


@needs_ts
def test_typescript_verifies_python_card(tmp_path):
    py = create_identity(seed=bytes([0x52]) * 32)
    f = tmp_path / "card.json"
    f.write_text(json.dumps(sign_agent_card(CARD, py)))
    assert tsx("verify", str(f)) == {"ok": True, "keyId": py.key_id, "agentId": "py", "owner": "acme"}
