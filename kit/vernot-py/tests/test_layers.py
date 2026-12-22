# SPDX-License-Identifier: Apache-2.0
"""Stamp queue, SPIFFE binding and verified owners: the same cases as the TypeScript SDK."""
import json

from vernot import (OwnerDomainChecker, Stamper, Vernot, check_spiffe_caller, create_identity, fresh_id,
                    owner_document, parse_spiffe_id, public_record)
from vernot.verify import from_envelope


def signed_pair():
    a, b = create_identity(), create_identity()
    peers = [public_record(a), public_record(b)]
    msg = {"id": fresh_id(), "type": "task_request", "content": "Move ACME-42 to Dock 7", "confidence": None,
           "metadata": {}, "timestamp": "", "signature": ""}
    from datetime import datetime, timezone
    msg["timestamp"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{datetime.now(timezone.utc).microsecond // 1000:03d}Z"
    env = Vernot(a, peers).sign(msg, b.key_id)
    return a, b, env, Vernot(b, peers)


# SPIFFE
def test_spiffe_parse():
    assert parse_spiffe_id("spiffe://acme.com/ns/prod/sa/planner").trust_domain == "acme.com"
    for bad in ["spiffe://acme.com:443/x", "spiffe://u@acme.com/x", "spiffe://acme.com/a/../b", "https://acme.com/x", "spiffe://acme.com//x", 7]:
        assert parse_spiffe_id(bad) is None


def test_spiffe_binding():
    a, _, env, rx = signed_pair()
    r = rx.verify(env, any_sender=True)
    assert r.verified
    sid = "spiffe://acme.com/planner"
    assert check_spiffe_caller(r, sid, {sid: [a.key_id]}).ok
    assert check_spiffe_caller(r, sid, {sid: ["0" * 64]}).reason == "signer_not_caller"
    assert check_spiffe_caller(r, sid, {}).reason == "no_binding"
    assert check_spiffe_caller(r, sid, {sid: [a.key_id]}, trust_domains=["other.org"]).reason == "untrusted_domain"
    assert check_spiffe_caller(r, "spiffe://acme.com/../x", {}).reason == "bad_spiffe_id"
    bad = rx.verify(env, any_sender=True)  # replay
    assert check_spiffe_caller(bad, sid, {sid: [a.key_id]}).reason == "not_verified"


# Verified owners
KEY = "a" * 64


def fetcher(status=200, body=None, calls=None):
    def f(url, timeout):
        if calls is not None:
            calls.append(url)
        if isinstance(status, Exception):
            raise status
        return status, body if body is not None else json.dumps(owner_document("acme.com", [{"key_id": KEY, "agent_id": "planner"}])).encode()
    return f


def test_owner_verified_and_cached():
    calls = []
    c = OwnerDomainChecker(fetch=fetcher(calls=calls))
    assert c.check("ACME.com.", KEY, "planner").owner_verified
    assert c.check("acme.com", KEY, "planner").owner_verified
    assert calls == ["https://acme.com/.well-known/vernot-keys.json"]


def test_owner_refusals():
    ok = fetcher()
    assert OwnerDomainChecker(fetch=ok).check("acme.com", "b" * 64).reason == "key_not_listed"
    assert OwnerDomainChecker(fetch=ok).check("acme.com", KEY, "other").reason == "agent_mismatch"
    assert OwnerDomainChecker(fetch=ok).check("evil.com", KEY, "planner").reason == "domain_mismatch"
    assert OwnerDomainChecker(fetch=ok).check("127.0.0.1", KEY).reason == "bad_domain"
    assert OwnerDomainChecker(fetch=fetcher(404)).check("acme.com", KEY).reason == "fetch_failed"
    assert OwnerDomainChecker(fetch=fetcher(OSError("down"))).check("acme.com", KEY).reason == "fetch_failed"
    assert OwnerDomainChecker(fetch=fetcher(body=b"x" * 70000)).check("acme.com", KEY).reason == "fetch_failed"
    assert OwnerDomainChecker(fetch=fetcher(body=b"{nope")).check("acme.com", KEY).reason == "bad_document"


def test_owner_failures_not_cached():
    state = {"up": False}
    good = fetcher()

    def f(url, t):
        if not state["up"]:
            raise OSError("down")
        return good(url, t)

    c = OwnerDomainChecker(fetch=f)
    assert c.check("acme.com", KEY, "planner").reason == "fetch_failed"
    state["up"] = True
    assert c.check("acme.com", KEY, "planner").owner_verified


# Stamp queue
class FakeApi:
    def __init__(self):
        self.mode, self.calls = "down", []

    def post(self, url, headers, body, timeout):
        self.calls.append((url, headers["X-API-Key"], body))
        if self.mode == "down":
            raise OSError("connection refused")
        if self.mode == "500":
            return 503, b"{}"
        if self.mode == "cap":
            return 402, b'{"message":"cap"}'
        if self.mode == "bad":
            return 400, b'{"reject_reason":"bad_signature"}'
        return 200, json.dumps({"stamped": True, "receipt": {"seq": 6}, "stamps_this_month": 7}).encode()


def test_stamp_now_and_refusals():
    api = FakeApi()
    s = Stamper("https://api.example/", "k", post=api.post, blind=False)
    api.mode = "up"
    r = s.stamp(b"\x07wire")
    assert (r.status, r.receipt, r.stamps_this_month) == ("stamped", {"seq": 6}, 7)
    assert api.calls[0][0] == "https://api.example/v1/stamp"
    api.mode = "bad"
    assert (s.stamp(b"x").status, s.stamp(b"x").reason) == ("rejected", "bad_signature")
    api.mode = "cap"
    assert s.stamp(b"x").status == "cap_reached"
    assert s.pending() == []


def test_stamp_queue_and_flush():
    api, got, t = FakeApi(), [], [1000.0]
    s = Stamper("https://api.example", "k", post=api.post, blind=False, now=lambda: t[0], random=lambda: 1.0,
                on_receipt=lambda i, r: got.append((i, r)))
    s._start_retries = lambda: None  # flush() by hand only: the retry thread would race the fake clock below
    r1, r2 = s.stamp(b"one"), s.stamp(b"two")
    assert r1.status == r2.status == "pending"
    assert s.stamp(b"one").status == "pending" and len(s.pending()) == 2  # no duplicate
    assert s.flush() == 2  # not due yet: nothing sent
    n = len(api.calls)
    api.mode = "500"
    t[0] += 10
    assert s.flush() == 2 and len(api.calls) == n + 1  # stops after first unreachable
    assert s.pending()[0].attempts == 2
    api.mode = "up"
    assert s.flush(force=True) == 0
    assert [g[0] for g in got] == [r1.id, r2.id]


def test_stamp_queue_full_and_file_store(tmp_path):
    from vernot import JsonFileStampStore
    api = FakeApi()
    store = JsonFileStampStore(str(tmp_path / "q.json"))
    s = Stamper("https://api.example", "k", post=api.post, store=store, max_queue=1, blind=False)
    assert s.stamp(b"a").status == "pending"
    assert s.stamp(b"b").status == "queue_full"
    again = Stamper("https://api.example", "k", post=api.post, store=JsonFileStampStore(str(tmp_path / "q.json")), blind=False)
    assert len(again.pending()) == 1


def test_stamp_real_signed_wire():
    _, _, env, _ = signed_pair()
    api = FakeApi()
    api.mode = "up"
    assert Stamper("https://api.example", "k", post=api.post, blind=False).stamp(from_envelope(env)).status == "stamped"


def test_owner_cache_is_bounded():
    from vernot.owner import MAX_CACHED_DOMAINS
    c = OwnerDomainChecker(fetch=fetcher())
    for i in range(MAX_CACHED_DOMAINS + 50):
        c.check(f"d{i}.example.com", KEY)
    assert len(c._cache) == MAX_CACHED_DOMAINS
