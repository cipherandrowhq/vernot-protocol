# SPDX-License-Identifier: Apache-2.0
"""Stamping that never holds up an agent loop: Stamper(mode="background"), Trail(stamp="ends"), session stamps."""
import json
import threading
import time

import pytest

from vernot import SessionStamper, Stamper, Trail, Vernot, create_identity, new_message, public_record, session_head, verify_session
from vernot.message import VernotError
from vernot.stamp import MemoryStampStore
from vernot.verify import StaticKeyResolver, from_envelope

from _trail_helpers import FakeStampService

ME = create_identity(seed=bytes([9]) * 32)
PEER = create_identity(seed=bytes([10]) * 32)
PEERS = [public_record(ME)]


def W(n):
    return bytes([0x11, n, n + 1, n + 2])


class SlowApi:
    """A stamp service that hangs until released, is down, or refuses."""

    def __init__(self, mode="hang"):
        self.mode, self.calls, self.gate = mode, 0, threading.Event()

    def __call__(self, url, headers, body, timeout):
        self.calls += 1
        if self.mode == "down":
            raise OSError("connection refused")
        if self.mode == "refuse":
            return 422, json.dumps({"stamped": False, "reject_reason": "bad_signature"}).encode()
        if self.mode == "hang":
            self.gate.wait(10)
        return 200, json.dumps({"stamped": True, "receipt": {"n": len(body)}}).encode()


def bg(post, **kw):
    return Stamper("https://api.test", "k", post=post, blind=False, mode="background", base_delay_s=0.01, max_delay_s=0.05, **kw)


def test_background_stamp_returns_at_once_while_the_service_hangs_and_close_delivers():
    api = SlowApi("hang")
    got = []
    st = bg(api, on_receipt=lambda i, r: got.append(i))
    t0 = time.perf_counter()
    outs = [st.stamp(W(i)) for i in range(50)]
    assert time.perf_counter() - t0 < 0.5
    assert all(o.status == "pending" for o in outs)
    api.mode = "up"
    api.gate.set()
    assert st.close(timeout_s=5) == 0
    assert len(got) == 50
    assert st.stats() == {"stamped": 50, "dropped": 0, "pending": 0}


def test_network_down_never_blocks_and_flush_delivers_when_back():
    api = SlowApi("down")
    st = bg(api)
    t0 = time.perf_counter()
    for i in range(5):
        assert st.stamp(W(i)).status == "pending"
    assert time.perf_counter() - t0 < 0.5
    time.sleep(0.05)
    assert st.stats()["pending"] == 5
    api.mode = "up"
    assert st.flush(force=True) == 0
    assert st.stats()["stamped"] == 5
    st.close(timeout_s=1)


def test_never_drops_silently():
    api = SlowApi("down")
    errors = []
    st = bg(api, max_queue=2, on_error=lambda i, reason: errors.append(reason))
    st.stamp(W(1))
    st.stamp(W(2))
    assert st.stamp(W(3)).status == "queue_full"
    api.mode = "refuse"
    st.close(timeout_s=1)
    assert errors == ["queue_full", "bad_signature", "bad_signature"]
    assert st.stats() == {"stamped": 0, "dropped": 3, "pending": 0}


def test_close_keeps_what_it_could_not_send_and_refuses_new_stamps():
    store = MemoryStampStore()
    st = bg(SlowApi("down"), store=store)
    st.stamp(W(1))
    assert st.close(timeout_s=0.05) == 1
    assert len(store.load()) == 1
    assert st.stamp(W(2)).status == "queue_full"
    assert st.stats()["dropped"] == 1


def test_trail_stamp_ends_stamps_only_first_and_closing_record():
    fake = FakeStampService()
    stamper = Stamper("https://api.test", "test-key", post=fake, blind=False)
    t = Trail(Vernot(ME, PEERS), stamper=stamper, stamp="ends")
    for i in range(4):
        t.call(f"k{i}", "lookup", {"i": i})
        t.result(f"k{i}", "ok")
    t.seal()
    t.flush()
    assert len(fake.wires) == 2
    assert [r["seq"] for r in t.records] == list(range(9))
    assert [r["seq"] for r in t.records if "stamp" in r] == [0, 8]
    assert fake.wires[0] == from_envelope(t.records[0]["envelope"])
    assert fake.wires[1] == from_envelope(t.records[8]["envelope"])
    # These fake receipts do not verify, so require_stamped_ends refuses; without a resolver it says so.
    from vernot.trail import verify_trail
    assert verify_trail(t.records, PEERS, require_sealed=True).ok
    r = verify_trail(t.records, PEERS, require_stamped_ends=True)
    assert not r.ok and "needs receipt_resolver" in r.problems[0]
    t.close()


def test_submit_resolves_with_the_receipt_a_refusal_or_pending():
    api = SlowApi("up")
    st = bg(api)
    st.base_delay_s = 2.0
    got = st.submit(W(1)).result(5)
    assert (got.status, got.receipt) == ("stamped", {"n": 4})
    api.mode = "refuse"
    got = st.submit(W(2)).result(5)
    assert (got.status, got.reason, got.http_status) == ("rejected", "bad_signature", 422)
    api.mode = "down"
    assert st.submit(W(3)).result(5).status == "pending"
    api.mode = "hang"
    assert st.submit(W(4)).result(1).status == "pending"  # known to be down: no wait for another timeout
    api.mode = "up"
    api.gate.set()
    assert st.close(timeout_s=5) == 0
    assert st.stats() == {"stamped": 3, "dropped": 1, "pending": 0}
    assert st.submit(W(5)).result(1).status == "queue_full"


def test_submit_answers_everyone_with_the_same_bytes_and_never_hangs():
    st = bg(SlowApi("up"))
    for _ in range(200):  # the same bytes again, at every point of the run that sends them
        assert st.submit(W(1)).result(5).status in ("stamped", "pending")
    assert not st._waiting

    class Broken(MemoryStampStore):
        def load(self):
            raise OSError("disk full")

    with pytest.raises(OSError):
        bg(SlowApi("up"), store=Broken()).submit(W(1))


@pytest.mark.parametrize("mode", ["best_effort", "required", "ends"])
def test_trail_on_a_background_stamper_keeps_the_receipts(mode):
    t = Trail(Vernot(ME, PEERS), stamper=bg(SlowApi("up")), stamp=mode)
    t.call("k", "lookup", {})
    t.result("k", "ok")
    t.seal()
    t.close()
    assert [r.get("stamp", {}).get("status") for r in t.records] == ["stamped", None if mode == "ends" else "stamped", "stamped"]
    assert t.records[0]["stamp"]["receipt"]


def test_best_effort_trail_queues_each_stamp_at_once():
    api, store = SlowApi("hang"), MemoryStampStore()
    t = Trail(Vernot(ME, PEERS), stamper=bg(api, store=store))
    for i in range(3):
        t.call(f"k{i}", "lookup", {"i": i})
    assert len(store.load()) == 3
    api.gate.set()
    t.close()
    assert [(r["seq"], r["stamp"]["status"]) for r in t.records] == [(0, "stamped"), (1, "stamped"), (2, "stamped")]


def test_required_fails_closed():
    with pytest.raises(ValueError, match="needs a stamper"):
        Trail(Vernot(ME, PEERS), stamp="required")
    t = Trail(Vernot(ME, PEERS), stamper=bg(SlowApi("down")), stamp="required")
    with pytest.raises(VernotError):
        t.call("k", "pay", {})
    assert t.records[0]["stamp"]["status"] == "pending"


def test_session_on_a_background_stamper_keeps_both_receipts():
    s, _, _ = session(bg(SlowApi("up")))
    proof = s.flush(5)
    assert proof["start_stamp"]["status"] == proof["end_stamp"]["status"] == "stamped"


def session(stamper=None):
    v, p = Vernot(ME, PEERS), Vernot(PEER, [])
    s = SessionStamper(v, stamper=stamper)
    s.start()
    msgs = []
    for i in range(6):
        env = (p if i % 2 else v).sign(new_message("agent_message", f"step {i}"), ME.key_id)
        msgs.append(env)
        s.add(env)
    proof = s.end()
    return s, msgs, proof


def test_session_two_stamps_cover_every_message():
    fake = FakeStampService()
    s, msgs, _ = session(Stamper("https://api.test", "test-key", post=fake, signer_public_key=ME.public_key))
    proof = json.loads(json.dumps(s.flush()))
    assert len(fake.wires) == 2
    assert proof["count"] == 6 and proof["start_stamp"]["status"] == "stamped" and proof["end_stamp"]["status"] == "stamped"
    r = verify_session(proof, msgs, PEERS)
    assert r.ok, r.problems
    assert session_head(proof["start"], [from_envelope(m) for m in msgs]) == proof["head"]
    # A receipt that is required but cannot be checked here fails closed.
    assert not verify_session({**proof, "start_stamp": {"status": "pending"}}, msgs, PEERS,
                              receipt_resolver=StaticKeyResolver([]), require_stamps=True).ok


@pytest.mark.parametrize("case", ["changed", "removed", "added", "reordered"])
def test_session_fails_when_a_middle_message_changes(case):
    _, msgs, proof = session()
    other = Vernot(ME, PEERS).sign(new_message("agent_message", "step 2 (edited)"), ME.key_id)
    lists = {
        "changed": [other if i == 2 else m for i, m in enumerate(msgs)],
        "removed": [m for i, m in enumerate(msgs) if i != 3],
        "added": msgs[:3] + [other] + msgs[3:],
        "reordered": [msgs[0], msgs[2], msgs[1], *msgs[3:]],
    }
    assert verify_session(proof, msgs, PEERS).ok
    assert not verify_session(proof, lists[case], PEERS).ok


def test_session_refuses_a_forged_end_and_misuse():
    s, msgs, proof = session()
    other = SessionStamper(Vernot(ME, PEERS))
    other.start()
    for m in msgs:
        other.add(m)
    forged = {**proof, "end": other.end()["end"]}  # another session's end
    assert not verify_session(forged, msgs, PEERS).ok
    with pytest.raises(VernotError):
        s.add(msgs[0])
    with pytest.raises(VernotError):
        SessionStamper(Vernot(ME, PEERS)).add(msgs[0])


def test_session_loop_does_not_wait_on_a_hanging_service():
    api = SlowApi("hang")
    s = SessionStamper(Vernot(ME, PEERS), stamper=Stamper("https://api.test", "k", post=api, signer_public_key=ME.public_key))
    t0 = time.perf_counter()
    s.start()
    for i in range(100):
        s.add(W(i))
    s.end()
    assert time.perf_counter() - t0 < 2
    api.mode = "up"
    api.gate.set()
    proof = s.flush(timeout=10)
    assert proof["start_stamp"]["status"] == "stamped" and proof["end_stamp"]["status"] == "stamped"


def test_chain_head_parity_vector():
    # Same vector as src/vernot/__tests__/latencyStamp.spec.ts.
    assert session_head(bytes([1, 2, 3]), [bytes([4]), bytes([5, 6])]) == "b5f27914650c856bedabcff9c27e3887c63812a0d8a9f3bf3a02420866e70478"
