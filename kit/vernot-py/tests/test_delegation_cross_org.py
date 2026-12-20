# SPDX-License-Identifier: Apache-2.0
"""Grant revocation (12.8.1), once and budget caveats (12.8.2) and signed acceptance (12.12)."""
import threading

import pytest

from vernot import Vernot, create_identity, public_record
from vernot import mldsa44
from vernot.acceptance import ACCEPT_META_KEY, acceptance_message, check_acceptance, parse_acceptance
from vernot.delegation import ARCHIVE_LEDGER, MemoryGrantLedger, issue_grant, static_grant_status, verify_delegation
from vernot.grant_revocation import (
    GRANT_STATUS_FRESH_MS, read_grant_status, registry_grant_status, revoke_grant, sign_grant_status, verify_grant_revocation,
)
from vernot.jcs import jcs
from vernot.message import iso_ms
from vernot.verify import StaticKeyResolver

T0 = 1800021600000  # 2027-01-15T14:00:00.000Z


def clock(ms=0):
    return lambda: T0 + ms


def cast():
    alice, bot, sub, vendor = create_identity(), create_identity(), create_identity(), create_identity()
    recs = [public_record(alice, "alice", "acme"), public_record(bot, "bot", "acme"), public_record(sub, "sub", "acme"),
            public_record(vendor, "gw", "vendorcorp")]
    return alice, bot, sub, vendor, recs, StaticKeyResolver(recs)


def po(amount, recipient=None):
    return {"action": "a2a:purchase_order", "args": {"amount": amount, "currency": "USD"}, "recipient": recipient}


def test_revoked_grant_anywhere_in_the_chain():
    alice, bot, sub, vendor, _, res = cast()
    g1 = issue_grant(alice, bot.key_id, ["a2a:*"], now=clock())
    g2 = issue_grant(bot, sub.key_id, ["a2a:purchase_order"], parent=g1, now=clock())
    kw = dict(at=T0 + 1000)
    assert verify_delegation([g1, g2], sub.key_id, po(10), res, [alice.key_id], grant_status=static_grant_status([]), **kw)["ok"]
    r = verify_delegation([g1, g2], sub.key_id, po(10), res, [alice.key_id], grant_status=static_grant_status([(alice.key_id, g1["id"])]), **kw)
    assert r["reason"] == "delegation_revoked" and r["detail"] == "grant 0"
    assert verify_delegation([g1], bot.key_id, po(10), res, [alice.key_id], grant_status=static_grant_status([(vendor.key_id, g1["id"])]), **kw)["ok"]
    assert verify_delegation([g1], bot.key_id, po(10), res, [alice.key_id], grant_status=lambda i, g, f: "unavailable", **kw)["reason"] == "unavailable"


def test_live_status_needs_a_fresh_answer():
    alice, bot, _, _, _, res = cast()
    g = issue_grant(alice, bot.key_id, ["a2a:*"], [{"type": "live_status"}], now=clock())
    assert verify_delegation([g], bot.key_id, po(1), res, [alice.key_id], at=T0)["reason"] == "delegation_caveat_unknown"
    seen = []
    assert verify_delegation([g], bot.key_id, po(1), res, [alice.key_id], at=T0, grant_status=lambda i, gid, fresh: seen.append(fresh) or "active")["ok"]
    assert seen == [True]


def test_revocation_signed_by_the_issuer_or_same_owner():
    alice, bot, _, vendor, _, res = cast()
    g = issue_grant(alice, bot.key_id, ["*"], now=clock())
    rev = revoke_grant(alice, g, reason="agent misbehaved", now=clock(5))
    assert "misbehaved" not in jcs(rev)
    assert verify_grant_revocation(rev, res)["ok"]
    team = revoke_grant(bot, g)
    assert team["revoked_by"] == bot.key_id and team["issuer"] == alice.key_id
    assert verify_grant_revocation(team, res)["ok"]
    assert verify_grant_revocation(revoke_grant(vendor, g), res)["reason"] == "not_same_owner"
    forged = {**revoke_grant(bot, g["id"]), "issuer": alice.key_id}
    assert verify_grant_revocation(forged, res)["reason"] == "bad_signature"
    assert verify_grant_revocation({**rev, "x": 1}, res)["reason"] == "invalid"


def test_signed_status_answers_and_client_cache():
    pk, sk = mldsa44.keygen(bytes([9]) * 32)
    other_pk, _ = mldsa44.keygen(bytes([8]) * 32)
    issuer = "a" * 64
    active = sign_grant_status({"issuer": issuer, "grant_id": "grt_1", "revoked": False}, sk, T0)
    assert read_grant_status(active, pk, issuer, "grt_1", T0 + 1000) == "active"
    assert read_grant_status(active, other_pk, issuer, "grt_1", T0 + 1000) == "unavailable"
    assert read_grant_status(active, pk, issuer, "grt_2", T0 + 1000) == "unavailable"
    assert read_grant_status(active, pk, issuer, "grt_1", T0 + 301_000) == "unavailable"
    assert read_grant_status(active, pk, issuer, "grt_1", T0 + GRANT_STATUS_FRESH_MS + 1, GRANT_STATUS_FRESH_MS) == "unavailable"
    state = {"revoked": False, "t": T0, "calls": 0}

    def fetch(url):
        state["calls"] += 1
        assert url == f"https://api.example/api/vernot/grant-revocations/{issuer}/grt_1"
        st = {"issuer": issuer, "grant_id": "grt_1", "revoked": state["revoked"]}
        if state["revoked"]:
            st["revoked_at"] = iso_ms(state["t"])
        return sign_grant_status(st, sk, state["t"])

    check = registry_grant_status("https://api.example/", pk, fetch=fetch, now=lambda: state["t"], cache_ms=10_000)
    assert check(issuer, "grt_1", False) == "active" and check(issuer, "grt_1", False) == "active" and state["calls"] == 1
    assert check(issuer, "grt_1", True) == "active" and state["calls"] == 2
    state["revoked"], state["t"] = True, state["t"] + 11_000
    assert check(issuer, "grt_1", False) == "revoked"
    state["t"] += 1_000_000
    assert check(issuer, "grt_1", True) == "revoked" and state["calls"] == 3


def test_once_and_budget():
    alice, bot, sub, vendor, _, res = cast()
    g = issue_grant(alice, bot.key_id, ["a2a:purchase_order"], [{"type": "once"}, {"type": "max", "field": "/amount", "value": 5000}], now=clock())
    assert verify_delegation([g], bot.key_id, po(10), res, [alice.key_id], at=T0)["reason"] == "delegation_caveat_unknown"
    led = MemoryGrantLedger(clock(1000))
    assert verify_delegation([g], bot.key_id, po(9000), res, [alice.key_id], at=T0, ledger=led)["reason"] == "delegation_caveat"
    assert verify_delegation([g], bot.key_id, po(4900), res, [alice.key_id], at=T0, ledger=led)["ok"]
    assert verify_delegation([g], bot.key_id, po(4900), res, [alice.key_id], at=T0, ledger=led)["reason"] == "delegation_exhausted"
    b = issue_grant(alice, bot.key_id, ["a2a:*"], [{"type": "budget", "field": "/amount", "value": 5000}], now=clock())
    led = MemoryGrantLedger(clock(1000))
    out = []
    ts = [threading.Thread(target=lambda: out.append(verify_delegation([b], bot.key_id, po(4900), res, [alice.key_id], at=T0, ledger=led)))
          for _ in range(10)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert sum(1 for r in out if r["ok"]) == 1 and sum(1 for r in out if r.get("reason") == "delegation_exhausted") == 9
    assert verify_delegation([b], bot.key_id, po(100), res, [alice.key_id], at=T0, ledger=led)["ok"]
    assert verify_delegation([b], bot.key_id, po(0.01), res, [alice.key_id], at=T0, ledger=led)["reason"] == "delegation_exhausted"
    assert verify_delegation([b], bot.key_id, po(-5), res, [alice.key_id], at=T0, ledger=led)["reason"] == "delegation_caveat"
    # A sub-agent spends from the same budget.
    g2 = issue_grant(bot, sub.key_id, ["a2a:*"], parent=b, now=clock())
    assert verify_delegation([b, g2], sub.key_id, po(1), res, [alice.key_id], at=T0, ledger=led)["reason"] == "delegation_exhausted"
    assert verify_delegation([b], bot.key_id, po(1), res, [alice.key_id], at=T0, ledger=ARCHIVE_LEDGER)["ok"]


def test_cached_active_answer_never_outlives_five_minutes():
    """Red team: a stale active answer (edge cache, replay) must not be served from cache past issued_at + 5 min."""
    from vernot.grant_revocation import GRANT_STATUS_MAX_AGE_MS
    reg_pk, reg_sk = mldsa44.keygen(bytes([9]) * 32)
    issuer = "c" * 64
    old = sign_grant_status({"issuer": issuer, "grant_id": "grt_1", "revoked": False}, reg_sk, T0 - GRANT_STATUS_MAX_AGE_MS + 1000)
    t = [T0]
    calls = []

    def fetch(url):
        calls.append(url)
        if len(calls) > 1:
            raise OSError("down")
        return old

    check = registry_grant_status("https://r.example", reg_pk, fetch=fetch, now=lambda: t[0], cache_ms=30_000)
    assert check(issuer, "grt_1", False) == "active"
    t[0] = T0 + 20_000
    assert check(issuer, "grt_1", False) == "unavailable"


def _respellings(sig):
    """Other base64url spellings of the same signature bytes (unused low bits of the last character)."""
    a = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    spare = {2: 0b1111, 3: 0b11}.get(len(sig) % 4, 0)
    i = a.index(sig[-1])
    return [sig[:-1] + a[(i & ~spare) | b] for b in range(1, spare + 1) if sig[:-1] + a[(i & ~spare) | b] != sig]


def test_use_limits_survive_a_respelled_signature():
    """Red team: re-spelling a grant's sig must not start a fresh once/budget count."""
    alice, bot, _, _, _, res = cast()
    for caveat, amount in (({"type": "once"}, 1), ({"type": "budget", "field": "/amount", "value": 100}, 100)):
        g = issue_grant(alice, bot.key_id, ["a2a:*"], [caveat], now=clock())
        variants = [{**g, "sig": s} for s in _respellings(g["sig"])]
        assert variants
        led = MemoryGrantLedger(clock(1000))
        assert verify_delegation([g], bot.key_id, po(amount), res, [alice.key_id], at=T0, ledger=led)["ok"]
        for v in variants:
            r = verify_delegation([v], bot.key_id, po(amount), res, [alice.key_id], at=T0, ledger=led)
            assert r["reason"] == "delegation_exhausted", r


@pytest.mark.parametrize("fmt", ["json", "binary"])
def test_signed_acceptance(fmt):
    _, bot, _, vendor, recs, _ = cast()
    offer = {"id": "deal_01", "type": "deal_proposal", "content": "CHI to DAL, dry van, $2.41 per mile", "confidence": None,
             "metadata": {"rate_per_mile": 2.41}, "timestamp": iso_ms(T0 + 1000), "signature": ""}
    a, b = Vernot(bot, recs, format=fmt, now=clock(1000)), Vernot(vendor, recs, format=fmt, now=clock(2000))
    env = a.sign(offer, vendor.key_id)
    got = b.verify(env, any_sender=True)
    assert got.verified
    reply = acceptance_message(env, got.msg, got.key_id, "accepted", type="deal_accept", receipt="rcpt_42", now=clock(2000))
    back = Vernot(bot, recs, format=fmt, now=clock(2000)).verify(b.sign(reply, bot.key_id), any_sender=True)
    assert back.verified and back.msg["metadata"]["in_reply_to"] == "deal_01"
    ok = check_acceptance(back.msg, env, signer=bot.key_id, decision="accepted")
    assert ok["ok"] and ok["acceptance"]["receipt"] == "rcpt_42"
    assert check_acceptance(back.msg, env, signer=vendor.key_id)["reason"] == "acceptance_mismatch"
    # Red team: an acceptance counts as the partner's only when the partner's key signed the reply.
    assert check_acceptance(back.msg, env, responder=vendor.key_id, reply_signer=back.key_id)["ok"]
    assert check_acceptance(back.msg, env, responder=bot.key_id, reply_signer=back.key_id)["detail"] == "responder"
    assert check_acceptance(back.msg, env, responder=vendor.key_id)["detail"] == "responder"
    other = a.sign({**offer, "content": "$2.49 per mile"}, vendor.key_id)
    assert check_acceptance(back.msg, other)["detail"] == "wire_sha256"


def test_acceptance_parses_one_encoding():
    a = {"v": 1, "wire_sha256": "c" * 64, "signer": "d" * 64, "message_id": "m", "decision": "rejected"}
    assert parse_acceptance(jcs(a)) == a
    assert parse_acceptance('{"v": 1}') is None
    assert parse_acceptance(jcs({**a, "x": 1})) is None
    assert ACCEPT_META_KEY == "vernot.accepts"
