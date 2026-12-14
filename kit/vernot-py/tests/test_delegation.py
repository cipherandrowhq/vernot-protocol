# SPDX-License-Identifier: Apache-2.0
"""Delegation grants (spec 12.8), and the chain carried in signed messages."""
import pytest

from vernot import Vernot, create_identity, public_record
from vernot.delegation import (
    DELEGATION_META_KEY, MAX_CHAIN, check_message_delegation, encode_chain, grant_hash, issue_grant, parse_chain,
    scope_allows, verify_delegation,
)
from vernot.verify import StaticKeyResolver

T0 = 1796551200000  # 2026-12-06T10:00:00.000Z


def clock(ms=0):
    return lambda: T0 + ms


def cast(hybrid_person=False):
    jane, bot, sub, bank = create_identity(hybrid_person), create_identity(), create_identity(), create_identity()
    recs = [public_record(jane, "jane", "acme"), public_record(bot, "bot", "acme"), public_record(sub, "sub", "acme"), public_record(bank, "bank", "bank")]
    return jane, bot, sub, bank, recs, StaticKeyResolver(recs)


def transfer(amount, recipient=None, currency="USD"):
    return {"action": "mcp:tool:transfer_funds", "args": {"amount": amount, "currency": currency}, "recipient": recipient}


@pytest.mark.parametrize("hybrid", [False, True])
def test_grant_with_a_limit(hybrid):
    jane, bot, _, _, _, res = cast(hybrid)
    g = issue_grant(jane, bot.key_id, ["mcp:tool:transfer_funds"], [{"type": "max", "field": "/amount", "value": 1000}],
                    principal="did:web:acme.com:users:jane", now=clock())
    ok = verify_delegation([g], bot.key_id, transfer(500), res, [jane.key_id], at=T0 + 1000)
    assert ok["ok"] and ok["principal"] == "did:web:acme.com:users:jane" and ok["root_key_id"] == jane.key_id
    assert verify_delegation([g], bot.key_id, transfer(1500), res, [jane.key_id], at=T0)["reason"] == "delegation_caveat"
    assert verify_delegation([g], bot.key_id, {"action": "mcp:tool:close", "args": {}}, res, [jane.key_id], at=T0)["reason"] == "delegation_scope"
    assert verify_delegation([g], bot.key_id, {"action": "mcp:tool:transfer_funds", "args": {}}, res, [jane.key_id], at=T0)["reason"] == "delegation_caveat"


def test_trust_signer_and_forgery():
    jane, bot, sub, _, _, res = cast()
    g = issue_grant(jane, bot.key_id, ["*"], now=clock())
    assert verify_delegation([g], bot.key_id, transfer(1), res, [], at=T0)["reason"] == "delegation_untrusted"
    assert verify_delegation([g], sub.key_id, transfer(1), res, [jane.key_id], at=T0)["reason"] == "delegation_invalid"
    assert verify_delegation([{**g, "scope": ["*", "a2a:*"]}], bot.key_id, transfer(1), res, [jane.key_id], at=T0)["reason"] == "delegation_signature"
    assert verify_delegation([g], bot.key_id, transfer(1), res, lambda r: r.agent_id == "jane", at=T0)["ok"]


def test_time_window_and_revocation():
    jane, bot, _, _, recs, res = cast()
    g = issue_grant(jane, bot.key_id, ["*"], ttl_ms=3_600_000, now=clock())
    assert verify_delegation([g], bot.key_id, transfer(1), res, [jane.key_id], at=T0 + 3_599_999)["ok"]
    assert verify_delegation([g], bot.key_id, transfer(1), res, [jane.key_id], at=T0 + 3_600_000)["reason"] == "delegation_expired"
    with pytest.raises(ValueError, match="lifetime"):
        issue_grant(jane, bot.key_id, ["*"], ttl_ms=8 * 24 * 3_600_000, now=clock())
    recs[0].revoked_at = "2026-12-06T10:00:01.000Z"
    assert verify_delegation([g], bot.key_id, transfer(1), res, [jane.key_id], at=T0 + 2000)["reason"] == "delegation_untrusted"


def test_unavailable_registry():
    jane, bot, *_ = cast()
    g = issue_grant(jane, bot.key_id, ["*"], now=clock())

    class Down:
        def resolve(self, key_id):
            raise RuntimeError("down")
    assert verify_delegation([g], bot.key_id, transfer(1), Down(), [jane.key_id], at=T0)["reason"] == "unavailable"


def test_chain_narrows():
    jane, bot, sub, _, _, res = cast()
    g1 = issue_grant(jane, bot.key_id, ["mcp:tool:*"], [{"type": "max", "field": "/amount", "value": 1000}], now=clock())
    g2 = issue_grant(bot, sub.key_id, ["mcp:tool:transfer_funds"], [{"type": "max", "field": "/amount", "value": 200}], ttl_ms=600_000, parent=g1, now=clock())
    assert g2["parent"] == grant_hash(g1)
    assert verify_delegation([g1, g2], sub.key_id, transfer(150), res, [jane.key_id], at=T0 + 1000)["ok"]
    assert verify_delegation([g1, g2], sub.key_id, transfer(500), res, [jane.key_id], at=T0 + 1000)["reason"] == "delegation_caveat"
    wide = issue_grant(bot, sub.key_id, ["*"], ttl_ms=60_000, parent=g1, now=clock())
    assert "widens" in verify_delegation([g1, wide], sub.key_id, transfer(1), res, [jane.key_id], at=T0)["detail"]
    long = issue_grant(bot, sub.key_id, ["mcp:tool:x"], ttl_ms=7_200_000, parent=g1, now=clock())
    assert "outlives" in verify_delegation([g1, long], sub.key_id, {"action": "mcp:tool:x"}, res, [jane.key_id], at=T0)["detail"]
    assert verify_delegation([g2, g1], sub.key_id, transfer(1), res, [jane.key_id], at=T0)["reason"] == "delegation_invalid"
    assert parse_chain(encode_chain([g1] * (MAX_CHAIN + 1))) is None


def test_caveats():
    jane, bot, _, bank, _, res = cast()
    g = issue_grant(jane, bot.key_id, ["mcp:tool:transfer_funds"], [
        {"type": "eq", "field": "/currency", "value": "USD"}, {"type": "in", "field": "/amount", "values": [10, 20]},
        {"type": "min", "field": "/amount", "value": 10}, {"type": "to", "key_ids": [bank.key_id]}], now=clock())
    assert verify_delegation([g], bot.key_id, transfer(20, bank.key_id), res, [jane.key_id], at=T0)["ok"]
    assert not verify_delegation([g], bot.key_id, transfer(30, bank.key_id), res, [jane.key_id], at=T0)["ok"]
    assert not verify_delegation([g], bot.key_id, transfer(20, bot.key_id), res, [jane.key_id], at=T0)["ok"]
    assert not verify_delegation([g], bot.key_id, transfer(20, bank.key_id, "EUR"), res, [jane.key_id], at=T0)["ok"]
    g2 = issue_grant(jane, bot.key_id, ["*"], [{"type": "eq", "field": "/flag", "value": True}], now=clock())
    assert verify_delegation([g2], bot.key_id, {"action": "x", "args": {"flag": 1}}, res, [jane.key_id], at=T0)["reason"] == "delegation_caveat"
    g3 = issue_grant(jane, bot.key_id, ["*"], [{"type": "geo_fence"}], now=clock())
    assert verify_delegation([g3], bot.key_id, transfer(1), res, [jane.key_id], at=T0)["reason"] == "delegation_caveat_unknown"
    assert scope_allows(["mcp:tool:*"], "mcp:tool:x") and not scope_allows(["mcp:tool:x"], "mcp:tool:xy")


@pytest.mark.parametrize("fmt", ["binary", "json"])
def test_chain_in_a_signed_message(fmt):
    jane, bot, sub, bank, recs, res = cast()
    g = issue_grant(jane, bot.key_id, ["mcp:tool:transfer_funds"], [{"type": "max", "field": "/amount", "value": 1000}], now=clock())
    msg = {"id": "call_" + "ab" * 16, "type": "tool_call", "content": "{}", "confidence": None, "metadata": {},
           "timestamp": "2026-12-06T10:00:01.000Z", "signature": ""}
    r = Vernot(bank, recs, now=clock(1000)).verify(Vernot(bot, recs, format=fmt, delegation=[g], now=clock(1000)).sign(msg, bank.key_id), any_sender=True)
    assert r.verified and isinstance(r.msg["metadata"][DELEGATION_META_KEY], str)
    assert check_message_delegation(r.msg, r.key_id, transfer(999, bank.key_id), res, [jane.key_id], required=True, at=T0 + 1000)["ok"]
    assert not check_message_delegation(r.msg, r.key_id, transfer(1001, bank.key_id), res, [jane.key_id], at=T0 + 1000)["ok"]
    stolen = Vernot(bank, recs, now=clock(1000)).verify(Vernot(sub, recs, format=fmt, delegation=[g], now=clock(1000)).sign({**msg, "id": "call_" + "cd" * 16}, bank.key_id), any_sender=True)
    assert check_message_delegation(stolen.msg, stolen.key_id, transfer(1), res, [jane.key_id], at=T0 + 1000)["reason"] == "delegation_invalid"
    plain = Vernot(bank, recs, now=clock(1000)).verify(Vernot(bot, recs, format=fmt, now=clock(1000)).sign({**msg, "id": "call_" + "ef" * 16}, bank.key_id), any_sender=True)
    assert check_message_delegation(plain.msg, plain.key_id, transfer(1), res, [jane.key_id], required=True)["reason"] == "delegation_required"


def test_resolver_record_must_be_the_issuers_key():
    import dataclasses
    jane, bot, _, _, recs, _ = cast()
    mallory = create_identity()
    g = issue_grant(mallory, bot.key_id, ["*"], now=clock())

    class Swapped:
        def resolve(self, key_id):
            # A faulty resolver answers Mallory's key id with Jane's key, relabelled.
            return dataclasses.replace(recs[0], key_id=mallory.key_id) if key_id == mallory.key_id else None
    r = verify_delegation([g], bot.key_id, transfer(1), Swapped(), lambda _r: True, at=T0)
    assert r["reason"] == "delegation_untrusted"
