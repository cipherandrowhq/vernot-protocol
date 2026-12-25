# SPDX-License-Identifier: Apache-2.0
"""register_agent_key: proof names the account and verifies; Stamper.stamp takes envelope, str or bytes."""
import base64
import io
import json
import urllib.request

from vernot import Stamper, Vernot, create_identity, new_message, public_record, register_agent_key
from vernot import mldsa44
from vernot.jcs import jcs


class _Res(io.BytesIO):
    status = 200
    def __enter__(self): return self
    def __exit__(self, *a): return False


def test_register_sends_public_key_and_valid_proof(monkeypatch):
    me = create_identity()
    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=0: _Res(json.dumps({"company_id": "co_9"}).encode()))
    sent = {}
    def post(url, headers, body, timeout):
        sent.update(url=url, headers=headers, body=json.loads(body))
        return 201, b'{"key_id":"x"}'
    out = register_agent_key("https://api.test/", "vn_live_x", me, "claims-agent", post=post)
    assert out["status"] == "registered"
    b = sent["body"]
    assert sent["url"] == "https://api.test/v1/keys" and sent["headers"]["X-API-Key"] == "vn_live_x"
    assert base64.b64decode(b["public_key_b64"]) == me.public_key
    claim = jcs({"owner": "co_9", "agent_id": "claims-agent", "key_id": me.key_id, "algorithm": "ML-DSA-44", "issued_at": b["pop"]["issued_at"]}).encode()
    assert mldsa44.verify(base64.b64decode(b["pop"]["signature_b64"]), claim, me.public_key, b"vernot-register-v1")
    assert b["pop"]["issued_at"].endswith("Z") and len(b["pop"]["issued_at"]) == 24


def test_register_sends_formats_only_when_asked(monkeypatch):
    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=0: _Res(json.dumps({"company_id": "co_9"}).encode()))
    sent = []
    def post(url, headers, body, timeout):
        sent.append(json.loads(body))
        return 201, b'{"key_id":"x"}'
    register_agent_key("https://a", "k", create_identity(), "a", post=post)
    register_agent_key("https://a", "k", create_identity(), "a", post=post, formats=["NQ2", "SJ1", "NB", "NS"])
    assert "formats" not in sent[0] and sent[1]["formats"] == ["NQ2", "SJ1", "NB", "NS"]


def test_register_existing_and_denied(monkeypatch):
    me = create_identity()
    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=0: _Res(json.dumps({"company_id": "co_9"}).encode()))
    assert register_agent_key("https://a", "k", me, "a", post=lambda *a: (409, b"{}"))["status"] == "already_registered"
    out = register_agent_key("https://a", "k", me, "a", post=lambda *a: (403, b'{"error":"scope_required","next":"use keys"}'))
    assert out["status"] == "failed" and out["error"] == "scope_required" and out["next"] == "use keys"
    out = register_agent_key("https://a", "k", me, "a", post=lambda *a: (400, b'{"error":"custody_invalid","reason":"chain_untrusted","message":"The proof does not chain to the maker."}'))
    assert (out["error"], out["reason"], out["message"], out["next"]) == ("custody_invalid", "chain_untrusted", "The proof does not chain to the maker.", None)


def test_stamp_accepts_envelope_str_and_bytes():
    me, them = create_identity(), create_identity()
    peers = [public_record(me, "a", "o"), public_record(them, "b", "o")]
    env = Vernot(me, peers).sign(new_message("task_request", "x"), them.key_id)
    bodies = []
    def post(url, headers, body, timeout):
        bodies.append(body)
        return 200, b'{"stamped":true,"receipt":{}}'
    s = Stamper("https://a", "k", post=post, signer_public_key=me.public_key)
    w = env["wire"] if isinstance(env, dict) else env.wire
    for x in (env if isinstance(env, dict) else {"wire": w}, w, base64.urlsafe_b64decode(w + "=" * (-len(w) % 4))):
        assert s.stamp(x).status == "stamped"
    assert len(set(bodies)) == 1


def test_no_network_is_a_failed_status_not_an_error(monkeypatch):
    import urllib.error
    def down(req, timeout=0): raise urllib.error.URLError("connection refused")
    monkeypatch.setattr(urllib.request, "urlopen", down)
    out = register_agent_key("https://api.test", "vn_live_x", create_identity(), "a")
    assert out["status"] == "failed" and out["http_status"] == 0 and "connection refused" in out["error"] and out["next"]
    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=0: _Res(json.dumps({"company_id": "co_9"}).encode()))
    def late(url, headers, body, timeout): raise TimeoutError("timed out")
    out = register_agent_key("https://api.test", "vn_live_x", create_identity(), "a", post=late)
    assert out["status"] == "failed" and out["http_status"] == 0 and "vn_live_x" not in json.dumps(out)
