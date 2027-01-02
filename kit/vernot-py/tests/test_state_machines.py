# SPDX-License-Identifier: Apache-2.0
"""The arrows of docs/vernot/security/STATE-MACHINES.md against the Python code. The TypeScript twin is
src/vernot/__tests__/stateMachines.spec.ts. Python has no registry of its own, so K1, K2 and K5 are not here."""
import pytest

from vernot import create_identity, public_record
from vernot.delegation import (
    DELEGATION_META_KEY, GRANT_CONTEXT, MemoryGrantLedger, _signing_bytes, check_message_delegation, encode_chain,
    grant_hash, iso_ms, issue_grant, sign_with_context, static_grant_status, verify_delegation,
)
from vernot.verify import ReplayGuard, StaticKeyResolver, _key_status, b64url

T0 = 1798804800000  # 2027-01-01T12:00:00.000Z
SEC, MIN, HOUR, DAY = 1_000, 60_000, 3_600_000, 86_400_000
KEY, OTHER = "a" * 64, "b" * 64


def guard(**kw):
    t = [T0]
    return ReplayGuard(now=lambda: t[0], **kw), t


def test_r1_r2_r3_r6_window_edges():
    g, t = guard()
    assert g.check(KEY, "old", T0 - 5 * MIN) is None
    assert g.check(KEY, "old", T0 - 5 * MIN) == "replay"
    assert g.check(OTHER, "old", T0 - 5 * MIN) is None
    assert g.check(KEY, "late", T0 - 5 * MIN - 1) == "stale"
    assert g.check(KEY, "ahead", T0 + 30 * SEC + 1) == "future"
    t[0] = T0 + 1
    assert g.check(KEY, "ahead", T0 + 30 * SEC + 1) is None


def test_r2_clock_stepped_back():
    g, t = guard()
    assert g.check(KEY, "m", T0) is None
    t[0] = T0 - 30 * SEC
    assert g.check(KEY, "x", T0 - 30 * SEC) is None
    t[0] -= 1
    assert g.check(KEY, "y", T0 - 30 * SEC) == "stale"


def test_r5_cap():
    g, _ = guard(per_key_cap=1)
    assert [g.check(KEY, "one", T0), g.check(KEY, "two", T0), g.check(KEY, "one", T0), g.check(OTHER, "two", T0)] == [None, "replay", "replay", None]


def test_r7_r8_dropped_then_stale():
    g, t = guard()
    g.check(KEY, "m", T0)
    end = T0 + 24 * HOUR + 30 * SEC
    t[0] = end
    g.check(OTHER, "sweep1", end)
    assert any(k.endswith(":m") for k in g._seen)
    t[0] = end + MIN
    g.check(OTHER, "sweep2", end + MIN)
    assert not any(k.endswith(":m") for k in g._seen)
    assert g.check(KEY, "m", T0) == "stale"


def test_r9_restart_forgets():
    assert guard()[0].check(KEY, "m", T0) is None
    assert guard()[0].check(KEY, "m", T0) is None


@pytest.fixture(scope="module")
def cast():
    jane, bot, sub = create_identity(), create_identity(), create_identity()
    return jane, bot, sub, lambda: [public_record(jane, "jane", "acme"), public_record(bot, "bot", "acme"), public_record(sub, "sub", "acme")]


def pay(amount):
    return {"action": "mcp:tool:pay", "args": {"amount": amount}}


def run(cast, chain, amount=1, signer=None, recs=None, at=T0, roots=None, resolver=None, **kw):
    res = resolver or StaticKeyResolver(cast[3]() if recs is None else recs)
    r = verify_delegation(chain, signer or chain[-1]["subject"], pay(amount), res, [cast[0].key_id] if roots is None else roots, at=at, **kw)
    return "ok" if r["ok"] else r["reason"]


def grant(cast, caveats=None, **kw):
    return issue_grant(cast[0], cast[1].key_id, ["mcp:tool:pay"], caveats, now=lambda: T0, **kw)


def child(cast, parent, /, by=None, **change):
    body = {k: v for k, v in parent.items() if k != "sig"}
    body.update({"id": "grt_child", "issuer": cast[1].key_id, "subject": cast[2].key_id, "caveats": [], "parent": grant_hash(parent), **change})
    return {**body, "sig": b64url(sign_with_context(by or cast[1], _signing_bytes(body), GRANT_CONTEXT))}


class Down:
    def resolve(self, key_id):
        raise RuntimeError("down")

    def reserve(self, entries):
        raise RuntimeError("down")


def test_g1_g2_g3_g6_grant_times(cast):
    later = grant(cast, not_before=T0 + HOUR)
    assert run(cast, [later], at=T0 + HOUR - 30 * SEC - 1) == "delegation_expired"
    assert run(cast, [later], at=T0 + HOUR - 30 * SEC) == "ok"
    week = grant(cast, ttl_ms=7 * DAY)
    assert run(cast, [week], at=T0 + 7 * DAY - 1) == "ok"
    assert run(cast, [week], at=T0 + 7 * DAY) == "delegation_expired"
    with pytest.raises(ValueError):
        grant(cast, ttl_ms=7 * DAY + 1)


def test_g4_g5_refused_use_records_nothing(cast):
    g = grant(cast, [{"type": "max", "field": "/amount", "value": 60}, {"type": "budget", "field": "/amount", "value": 100}])
    led = MemoryGrantLedger(lambda: T0)
    assert [run(cast, [g], a, ledger=led) for a in (60, 41, 61, 40, 1)] == ["ok", "delegation_exhausted", "delegation_caveat", "ok", "delegation_exhausted"]


def test_g7_g8_revoked_and_issuer_key_ended(cast):
    g, later = grant(cast), grant(cast, not_before=T0 + HOUR)
    status = static_grant_status([(cast[0].key_id, g["id"]), (cast[0].key_id, later["id"])])
    assert run(cast, [g], grant_status=status) == "delegation_revoked"
    assert run(cast, [later], at=T0 + HOUR, grant_status=status) == "delegation_revoked"
    assert run(cast, [g]) == "ok"
    for field in ("revoked_at", "expires_at"):
        recs = cast[3]()
        setattr(recs[0], field, iso_ms(T0))
        assert run(cast, [g], recs=recs) == "delegation_untrusted"
        assert run(cast, [later], recs=recs, at=T0 + HOUR) == "delegation_untrusted"


def test_c1_c5_links(cast):
    g = grant(cast, ttl_ms=HOUR)
    assert run(cast, [g, child(cast, g)]) == "ok"
    for broken in ({"parent": "0" * 64}, {"issuer": cast[2].key_id}, {"scope": ["mcp:tool:*"]},
                   {"not_before": iso_ms(T0 - 1)}, {"expires_at": iso_ms(T0 + HOUR + 1)}):
        assert run(cast, [g, child(cast, g, **broken)]) == "delegation_invalid"
    assert run(cast, [g], signer=cast[2].key_id) == "delegation_invalid"
    long = [g]
    while len(long) < 9:
        long.append(child(cast, long[-1], subject=cast[1].key_id))
    assert run(cast, long[:8]) == "ok"
    assert run(cast, long) == "delegation_invalid"
    res = StaticKeyResolver(cast[3]())
    assert check_message_delegation({"metadata": {}}, cast[1].key_id, pay(1), res, [cast[0].key_id], required=True, at=T0)["reason"] == "delegation_required"
    assert check_message_delegation({"metadata": {DELEGATION_META_KEY: encode_chain([g])}}, cast[1].key_id, pay(1), res, [cast[0].key_id], required=True, at=T0)["ok"]


def test_c2_c6_each_grant(cast):
    g = grant(cast, [{"type": "max", "field": "/amount", "value": 10}])
    loose = child(cast, g, caveats=[{"type": "max", "field": "/amount", "value": 1000}])
    assert [run(cast, [g, loose], a) for a in (10, 11)] == ["ok", "delegation_caveat"]
    assert run(cast, [g, child(cast, g)], 11) == "delegation_caveat"
    assert run(cast, [g, child(cast, g, by=cast[2])]) == "delegation_signature"
    assert run(cast, [g], roots=[]) == "delegation_untrusted"
    assert run(cast, [g], recs=[]) == "delegation_untrusted"
    assert run(cast, [g], resolver=Down()) == "unavailable"
    for kind in ("new_kind", "once", "live_status"):
        assert run(cast, [grant(cast, [{"type": kind}])]) == "delegation_caveat_unknown"


def test_c3_c4_c7_c8_status_then_uses(cast):
    g = grant(cast, [{"type": "live_status"}, {"type": "budget", "field": "/amount", "value": 100}])
    kid = child(cast, g, caveats=[{"type": "budget", "field": "/amount", "value": 50}])
    led, asked = MemoryGrantLedger(lambda: T0), []

    def active(issuer, gid, fresh):
        asked.append((gid, fresh))
        return "active"

    def down(*_):
        raise RuntimeError("down")
    assert run(cast, [g, kid], 50, ledger=led, grant_status=static_grant_status([(cast[1].key_id, kid["id"])])) == "delegation_revoked"
    assert run(cast, [g, kid], 50, ledger=led, grant_status=down) == "unavailable"
    assert run(cast, [g, kid], 50, ledger=led, grant_status=active) == "ok"
    assert asked == [(g["id"], True), (kid["id"], True)]
    assert run(cast, [g, kid], 1, ledger=led, grant_status=active) == "delegation_exhausted"
    assert run(cast, [g], 51, ledger=led, grant_status=active) == "delegation_exhausted"
    assert run(cast, [g], 50, ledger=led, grant_status=active) == "ok"
    assert run(cast, [g], ledger=Down(), grant_status=active) == "unavailable"


def test_k3_k4_live_key_states(cast):
    rec = cast[3]()[0]
    rec.expires_at = iso_ms(T0)
    assert [_key_status(rec, T0 - 1), _key_status(rec, T0)] == ["active", "expired"]
    rec.revoked_at = iso_ms(T0 - DAY)
    assert _key_status(rec, T0) == "revoked"
