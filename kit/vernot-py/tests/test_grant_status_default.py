"""A receiver that was given no status source still learns that a grant was cancelled (spec 12.8.1). Same cases as
src/vernot/__tests__/grantStatusDefault.spec.ts."""
import asyncio
import io
import json
import pathlib
import threading
import time
import urllib.error
import urllib.request

import pytest

from vernot import mldsa44
from vernot import grant_status_default as gsd
from vernot.delegation import (
    ARCHIVE_LEDGER, DELEGATION_META_KEY, DelegationPolicy, MemoryGrantLedger, check_message_delegation, check_policy_async, encode_chain, issue_grant,
    static_grant_status,
)
from vernot.grant_revocation import registry_grant_status, sign_grant_status
from vernot.sdk import create_identity, public_record
from vernot.verify import StaticKeyResolver

PK, SEED = mldsa44.keygen(bytes([3]) * 32)
A = "a" * 64
MIN = 60_000


class Registry:
    def __init__(self):
        self.t, self.down, self.revoked, self.asked = 1_800_000_000_000, False, set(), 0

    def fetch(self, url):
        self.asked += 1
        if self.down:
            raise OSError("down")
        issuer, grant_id = url.split("/")[-2:]
        return sign_grant_status({"issuer": issuer, "grant_id": grant_id, "revoked": grant_id in self.revoked}, SEED, self.t)

    def check(self, lenient):
        return gsd.cloud_grant_status(lenient, registry_public_key=PK, fetch=self.fetch, now=lambda: self.t)


def test_notices_a_cancelled_grant_within_30_seconds():
    w = Registry()
    c = w.check(True)
    assert c(A, "g1", False) == "active"
    w.revoked.add("g1")
    w.t += 29_000
    assert c(A, "g1", False) == "active" and w.asked == 1
    w.t += 1_000
    assert c(A, "g1", False) == "revoked"


def test_an_outage_uses_the_last_answer_for_5_minutes_then_refuses():
    w = Registry()
    c = w.check(True)
    c(A, "g1", False)
    w.down = True
    assert c(A, "g2", False) == "unavailable"  # never answered for
    w.t += 5 * MIN - 1
    assert c(A, "g1", False) == "active"
    w.t += 1
    assert c(A, "g1", False) == "unavailable"
    w.down = False
    w.t += 2_000
    assert c(A, "g1", False) == "active"


def test_an_offline_receiver_keeps_working_and_is_told_once(caplog):
    w = Registry()
    c = w.check(True)
    w.down = True
    assert [c(A, "g1", False), c(A, "g2", False)] == ["active", "active"]
    assert (w.asked, len(caplog.records)) == (1, 1)
    assert c(A, "g1", True) == "unavailable"  # live_status never passes unanswered
    w.down = False
    w.revoked.add("g1")
    w.t += MIN
    assert c(A, "g1", False) == "revoked"
    w.down = True
    assert c(A, "g3", False) == "unavailable"  # reached once: an outage refuses


def test_a_receiver_that_asked_for_the_check_is_refused_from_the_start_and_retries_after_2_seconds():
    w = Registry()
    c = w.check(False)
    w.down = True
    assert c(A, "g1", False) == "unavailable"
    w.t += 1_999
    c(A, "g1", False)
    assert w.asked == 1
    w.t += 1
    c(A, "g1", False)
    assert w.asked == 2


def test_a_lookup_that_fails_for_one_odd_grant_does_not_stop_the_others():
    w = Registry()

    def fetch(url):
        if url.endswith("/.."):
            raise urllib.error.HTTPError(url, 404, "not found", {}, io.BytesIO(b'{"error":"not_found"}'))
        return w.fetch(url)
    for lenient in (True, False):
        c = gsd.cloud_grant_status(lenient, registry_public_key=PK, fetch=fetch, now=lambda: w.t)
        w.revoked = {"g2"}
        assert c(A, "\ud800", False) == ("active" if lenient else "unavailable")
        assert c(A, "g2", False) == "revoked"
        assert c(A, "..", False) == "unavailable"


def test_a_cancellation_is_not_undone_by_a_lookup_already_running():
    w = Registry()
    during = []

    def fetch(url):
        old = w.fetch(url)
        if during:
            then = during.pop()
            w.revoked.add("g1")
            assert c(A, "g1", True) == "revoked"  # a second lookup, while this one waits
            if then == "fails":
                raise OSError("timeout")
        return old
    for then in ("fails", "old answer"):
        w.revoked.clear()
        c = gsd.cloud_grant_status(False, registry_public_key=PK, fetch=fetch, now=lambda: w.t)
        assert c(A, "g1", False) == "active"
        w.t += 40_000
        during.append(then)
        assert c(A, "g1", False) == "revoked"
        assert c(A, "g1", False) == "revoked"


def test_same_key_and_default_as_typescript():
    ts = (pathlib.Path(__file__).parents[3] / "src/vernot/grantStatusDefault.ts")
    if not ts.exists():
        pytest.skip("not in the source repo")
    text = ts.read_text()
    joined = "".join(text.split('"'))
    assert all(part in joined for part in [gsd.CLOUD_REGISTRY_PUBLIC_KEY[:100], gsd.CLOUD_REGISTRY_PUBLIC_KEY[-20:]])
    assert f'DEFAULT_GRANT_STATUS: GrantStatusMode = {json.dumps(gsd.DEFAULT_GRANT_STATUS)}' in text
    assert len(gsd.CLOUD_REGISTRY_PUBLIC_KEY) == 1750


JANE, BOT = create_identity(), create_identity()
RES = StaticKeyResolver([public_record(JANE), public_record(BOT)])


def _msg(caveats=()):
    g = issue_grant(JANE, subject=BOT.key_id, scope=["*"], caveats=list(caveats))
    return {"metadata": {DELEGATION_META_KEY: encode_chain([g])}}


def _run(msg, status, action="a2a:chat", args=None):
    return check_message_delegation(msg, BOT.key_id, {"action": action, "args": args}, RES, [JANE.key_id], grant_status=status)


def test_modes(monkeypatch, caplog):
    asked = []
    monkeypatch.setattr(gsd, "_made", {k: (lambda i, g, f: asked.append(g) or "revoked") for k in ("default", "chosen")})
    assert _run(_msg(), None)["reason"] == "delegation_revoked"
    assert _run(_msg(), "every")["reason"] == "delegation_revoked"
    assert _run(_msg(), "risky", "mcp:tool:read_calendar")["ok"]
    assert _run(_msg(), "risky", "mcp:tool:pay_invoice")["reason"] == "delegation_revoked"
    assert _run(_msg([{"type": "live_status"}]), "risky")["reason"] == "delegation_revoked"
    asked.clear()
    assert _run(_msg(), "off")["ok"] and _run(_msg(), static_grant_status([]))["ok"]
    monkeypatch.setattr(gsd, "_told", set())
    assert _run(_msg(), "warn")["ok"] and _run(_msg(), "warn")["ok"]
    assert len(caplog.records) == 1
    assert asked == []
    with pytest.raises(ValueError):
        _run(_msg(), "of")
    with pytest.raises(ValueError):
        DelegationPolicy([JANE.key_id], grant_status="of")


def test_async_check_does_not_hold_the_loop_and_spends_a_budget_once(monkeypatch):
    threads = []

    def slow(_i, _g, _f):
        threads.append(threading.current_thread())
        time.sleep(0.2)
        return "active"
    monkeypatch.setattr(gsd, "_made", {"default": slow})
    policy = DelegationPolicy([JANE.key_id], ledger=MemoryGrantLedger())
    msg = _msg([{"type": "budget", "field": "/amount", "value": 10}])
    now = int(time.time() * 1000)

    async def main():
        ticks = 0

        async def tick():
            nonlocal ticks
            while True:
                await asyncio.sleep(0.01)
                ticks += 1
        t = asyncio.create_task(tick())
        out = [await check_policy_async(policy, msg, BOT.key_id, "a2a:pay", {"amount": 5}, "x", RES, now) for _ in range(3)]
        t.cancel()
        return out, ticks
    out, ticks = asyncio.run(main())
    assert out == [None, None, "delegation_exhausted"]
    assert ticks > 10 and threading.main_thread() not in threads


def test_an_archive_check_is_judged_from_the_record_alone(monkeypatch):
    asked = []
    monkeypatch.setattr(gsd, "_made", {"default": lambda i, g, f: asked.append(g) or "revoked"})
    then = int(time.time() * 1000) - 24 * 60 * MIN
    g = issue_grant(JANE, subject=BOT.key_id, scope=["*"], now=lambda: then)
    msg = {"metadata": {DELEGATION_META_KEY: encode_chain([g])}}
    for ledger in (None, ARCHIVE_LEDGER):
        assert check_message_delegation(msg, BOT.key_id, {"action": "a2a:chat"}, RES, [JANE.key_id], at=then + 1000, ledger=ledger)["ok"]
    assert asked == []


def test_a_lookup_ends_after_its_time_limit_even_if_the_name_lookup_hangs(monkeypatch):
    monkeypatch.setattr(urllib.request, "urlopen", lambda *a, **k: time.sleep(5))
    c = registry_grant_status("https://registry.example", PK, timeout_s=0.1)
    t = time.monotonic()
    assert c(A, "g1", False) == "unavailable"
    assert time.monotonic() - t < 2


def test_an_outage_is_met_once_per_call_not_once_per_grant(monkeypatch):
    asked = []
    monkeypatch.setattr(gsd, "_made", {"default": lambda i, g, f: asked.append(g) or "unavailable"})
    third = create_identity()
    res = StaticKeyResolver([public_record(i) for i in (JANE, BOT, third)])
    t = int(time.time() * 1000)
    first = issue_grant(JANE, subject=BOT.key_id, scope=["*"], caveats=[{"type": "live_status"}], now=lambda: t)
    second = issue_grant(BOT, subject=third.key_id, scope=["*"], parent=first, caveats=[{"type": "live_status"}], now=lambda: t)
    msg = {"metadata": {DELEGATION_META_KEY: encode_chain([first, second])}}
    why = asyncio.run(check_policy_async(DelegationPolicy([JANE.key_id]), msg, third.key_id, "a2a:pay", {}, "x", res, int(time.time() * 1000)))
    assert why == "unavailable" and len(asked) == 1


def test_many_calls_at_once_under_one_known_grant_cost_one_lookup():
    w = Registry()
    inside = []

    def fetch(url):
        if w.asked:
            inside.append([c(A, "g1", False) for _ in range(5)])  # other calls, while this lookup runs
        return w.fetch(url)
    c = gsd.cloud_grant_status(False, registry_public_key=PK, fetch=fetch, now=lambda: w.t)
    c(A, "g1", False)
    w.t += 30_000
    assert c(A, "g1", False) == "active"
    assert (inside, w.asked) == ([["active"] * 5], 2)


def test_a_receiver_that_just_started_is_refused_when_the_registry_is_busy_and_passes_when_something_else_answers():
    def answers(code, body):
        def fetch(url):
            raise urllib.error.HTTPError(url, code, "x", {}, io.BytesIO(body))
        return gsd.cloud_grant_status(True, fetch=fetch)
    assert answers(429, b'{"error":"Rate limit exceeded"}')(A, "g1", False) == "unavailable"
    assert answers(503, b"<h1>Blocked</h1>")(A, "g1", False) == "active"


def test_whoever_holds_one_grant_cannot_use_up_the_lookups_of_the_others():
    w = Registry()
    c = w.check(False)
    one, two = c.with_root("r1"), c.with_root("r2")
    assert {one(A, f"child{i}", False) for i in range(300)} == {"active"}
    assert one(A, "child300", False) == "unavailable"
    assert w.asked == 300
    assert two(A, "other", False) == "active"
    w.t += MIN
    assert one(A, "child300", False) == "active"


def test_a_source_made_here_never_runs_on_the_event_loop(monkeypatch):
    threads = []

    def urlopen(*_a, **_k):
        raise OSError("down")
    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    for make in (lambda f: gsd.cloud_grant_status(fetch=f), lambda f: registry_grant_status("https://r.example", PK, fetch=f)):
        def fetch(_url):
            threads.append(threading.current_thread())
            raise OSError("down")
        policy = DelegationPolicy([JANE.key_id], grant_status=make(fetch))
        assert asyncio.run(check_policy_async(policy, _msg(), BOT.key_id, "a2a:x", {}, "x", RES, int(time.time() * 1000))) == "unavailable"
    assert len(threads) == 2 and threading.main_thread() not in threads


def test_looks_risky():
    assert gsd.looks_risky({"action": "a2a:agent_message", "args": {"parts": []}}, [])
    no = {"action": "mcp:tool:read_calendar", "args": {"day": 1}}
    assert not gsd.looks_risky(no, [])
    for a in ("mcp:tool:pay_invoice", "mcp:tool:deleteUser", "json:refund"):
        assert gsd.looks_risky({"action": a}, [])
    for args in ({"total": 5}, {"totalAmount": 5}, {"unit_price": 5}, {"amountCents": 5}):
        assert gsd.looks_risky({"action": "mcp:tool:book", "args": args}, [])
    for a in ("json:refunds", "json:orders", "mcp:tool:listInvoices", "json:payouts"):
        assert gsd.looks_risky({"action": a}, [])
    assert not gsd.looks_risky({"action": "mcp:tool:read", "args": {"totalPages": 5}}, [])
    assert gsd.looks_risky(no, [{"caveats": [{"type": "max", "field": "/order/amount", "value": 5}]}])
    assert not gsd.looks_risky(no, [{"caveats": [{"type": "max", "field": "/pages", "value": 5}]}])
