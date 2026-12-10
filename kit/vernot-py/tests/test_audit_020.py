"""Regressions from the 0.2.0 pre-publish audit."""
import json
import time

import vernot
from vernot import approval, delegation
from vernot import verify as V
from vernot.message import iso_ms


def _sj1(alice, bob, ts):
    message = {"id": "msg_ts", "type": "task_request", "content": "pay 100", "confidence": None, "metadata": {}, "timestamp": ts}
    env = {"vernot": 1, "format": "SJ1", "alg": alice.alg, "key_id": alice.key_id, "to": bob.key_id, "message": message}
    env["sig"] = V.b64url(V._sign(alice.alg, V.sj_signing_input(env), alice.secret_key, V.SJ_CONTEXT))
    return json.loads(json.dumps(env))


def test_timestamps_must_be_ascii_digits_and_end_exactly():
    alice, bob = vernot.create_identity(), vernot.create_identity()
    vb = vernot.Vernot(bob, [vernot.public_record(alice)], format="json")
    ok = iso_ms(int(time.time() * 1000))
    assert vb.verify(_sj1(alice, bob, ok), from_=alice.key_id).verified
    for ts in [ok + "\n", ok[:-2] + "٣Z", "２０２６" + ok[4:]]:
        r = vb.verify(_sj1(alice, bob, ts), from_=alice.key_id)
        assert not r.verified and r.reject_reason == "invalid_message", repr(ts)


def test_expired_grant_cannot_back_a_backdated_approval():
    jane, app, agent = vernot.create_identity(), vernot.create_identity(), vernot.create_identity()
    res = V.StaticKeyResolver([vernot.public_record(jane), vernot.public_record(app)])
    day, t0 = 86_400_000, int(time.time() * 1000) - 30 * 86_400_000
    grant = delegation.issue_grant(jane, app.key_id, ["approve:mcp:tool:*"], ttl_ms=3_600_000, now=lambda: t0)
    target = approval.action_target("mcp:tool:transfer_funds", {})
    late = approval.sign_approval(app, agent.key_id, "mcp:tool:transfer_funds", target, chain=[grant], now=lambda: t0 + 60_000)
    assert late["expires_at"] == grant["expires_at"]
    assert approval.verify_approval(late, res, [jane.key_id])["reason"] == "approval_expired"
    assert approval.verify_approval(late, res, [jane.key_id], at=t0 + 120_000)["ok"]
    bare = {k: v for k, v in late.items() if k not in ("expires_at", "sig")}
    bare["sig"] = V.b64url(approval.sign_with_context(app, approval._signing_bytes({**bare, "sig": ""}), approval.APPROVAL_CONTEXT))
    r = approval.verify_approval(bare, res, [jane.key_id], at=t0 + 120_000)
    assert r["reason"] == "approval_untrusted" and "expires_at" in r["detail"]
