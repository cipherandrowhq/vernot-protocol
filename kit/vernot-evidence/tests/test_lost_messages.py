"""Losses that must never read as "complete", and names that must not hide tampering."""
import time

import pytest
from vernot import Vernot, create_identity, public_record

from sim.fakeros import FakeEventCallbacks, LostEvent
from vernot_evidence import EvidenceRecorder, ros2, verify_evidence

S = 1_000_000_000


def recorder(tmp_path, run="r"):
    me, path = create_identity(), str(tmp_path / "e.jsonl")
    return EvidenceRecorder(Vernot(me, [], format="binary"), path, "car", run=run), path, [public_record(me, "car", "ops")]


class Queue:
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def take_message(self, *_):
        return None


class Sub:
    handle, msg_type = Queue(), object

    def get_publisher_count(self):
        return 1


class Node:
    executor = object()

    def create_subscription(self, _type, _name, cb, _qos, raw=False, event_callbacks=None):
        self.cb, self.events = cb, event_callbacks
        return Sub()


@pytest.fixture
def cam(tmp_path):
    rec, path, peers = recorder(tmp_path)
    node = Node()
    ros2.attach(node, rec, [("/cam", object)], qos=10, event_callbacks_factory=FakeEventCallbacks, message_info=True, wait_s=0.01)

    def report():
        rec.close()
        return verify_evidence(path, peers)
    node.report = report
    return node


def info(n, at, sent=None):
    return {"publication_sequence_number": n, "received_timestamp": at, "source_timestamp": sent or at}


def test_every_message_from_the_first(cam):
    t = time.time_ns()
    for i in (1, 2, 3):
        cam.cb(b"x", info(i, t + i))
    assert cam.report().status == "complete"


def test_loss_reported_by_the_middleware_with_nothing_after_it(cam):
    cam.cb(b"x", info(1, time.time_ns()))
    cam.events.message_lost(LostEvent(1))
    r = cam.report()
    assert r.status == "incomplete" and r.lost == 1


def test_loss_seen_both_ways_is_counted_once(cam):
    t = time.time_ns()
    cam.cb(b"x", info(1, t))
    cam.events.message_lost(LostEvent(2))
    cam.cb(b"x", info(4, t + 1))
    assert cam.report().lost == 2


@pytest.mark.parametrize("phase", [0.1, 0.3, 0.45, 0.6, 0.9])
def test_first_message_after_joining_a_steady_topic_is_lost(cam, phase):
    t = time.time_ns()
    for i in range(1, 6):
        cam.cb(b"x", info(100 + i, t + int((phase + i) * S / 10)))
    r = cam.report()
    assert r.status == "started_late" and not r.clean and r.started_late == {"/cam": int(r.samples["/cam", 0]["t"])}


def test_first_message_after_joining_an_event_topic_is_lost(cam):
    t = time.time_ns()
    for n, at in ((6, 5), (7, 60), (8, 61)):  # number 5 was sent one second in
        cam.cb(b"x", info(n, t + at * S))
    assert cam.report().status == "started_late"


def test_a_queue_that_was_full_when_first_read(cam):
    """300 sent before the node first read its queue of 10: the last ten are there, and 290 were dropped on our watch."""
    t = time.time_ns() - S
    for i in range(291, 301):
        cam.cb(b"x", info(i, t + i, sent=t + 2 * S))  # sent after we joined
    r = cam.report()
    assert r.status == "incomplete" and r.loss_unknown == {"/cam": "queue_full_at_start"}


def test_a_full_queue_is_seen_when_the_clock_was_set_back(cam):
    t = time.time_ns() + 3600 * S
    for i in range(291, 301):
        cam.cb(b"x", info(i, t + i))
    assert cam.report().loss_unknown == {"/cam": "queue_full_at_start"}


def test_a_queue_that_keeps_everything_is_never_full():
    from types import SimpleNamespace as Q
    assert ros2._depth(Q(history=Q(name="KEEP_ALL"), depth=0)) is None
    assert [ros2._depth(q) for q in (10, Q(history=Q(name="KEEP_LAST"), depth=5), Q(depth=0))] == [10, 5, 1]


def test_a_late_start_does_not_hide_a_restart(cam):
    t = time.time_ns() + S
    for i, n in enumerate((50, 51, 1, 2)):
        cam.cb(b"x", info(n, t + i))
    r = cam.report()
    assert r.status == "incomplete" and r.loss_unknown == {"/cam": "publisher_restarted"}


def test_started_late_after_a_sample_is_a_possible_loss(tmp_path):
    rec, path, peers = recorder(tmp_path)
    rec.sample("a", b"a", t_ns=1)
    rec.started_late("a")
    rec.close()
    assert verify_evidence(path, peers).status == "incomplete"


def test_latched_message_sent_before_recording_is_no_loss(cam):
    t = time.time_ns()
    cam.cb(b"x", info(7, t, sent=t - 60 * S))
    cam.cb(b"x", info(8, t + S))
    assert cam.report().status == "complete"


@pytest.mark.parametrize("name", ["(torn last line)", "x (torn last line)"])
def test_a_stream_name_cannot_hide_changed_data(tmp_path, name):
    rec, path, peers = recorder(tmp_path)
    rec.sample(name, b"a", t_ns=1)
    rec.close()
    assert verify_evidence(path, peers, data=lambda s, q: b"b", salt=rec.salt).status == "invalid"


def test_a_run_name_cannot_hide_the_wrong_run(tmp_path):
    rec, path, peers = recorder(tmp_path, "x (torn last line)")
    rec.sample("a", b"a", t_ns=1)
    rec.close()
    assert verify_evidence(path, peers, run="expected").status == "invalid"
    assert verify_evidence(path, peers, run="expected (torn last line)").status == "invalid"


def test_a_refused_sample_leaves_nothing_behind(tmp_path):
    rec, path, peers = recorder(tmp_path)
    rec.sample("a", b"a", t_ns=100)
    with pytest.raises(ValueError):
        rec.sample("a", b"b", t_ns=50, meta={"x": "y" * 70000})
    rec.sample("a", b"c", t_ns=60)
    rec.close()
    r = verify_evidence(path, peers)
    assert r.status == "complete" and r.clock_steps == [("a", 40)], r.problems


def test_a_clock_step_must_fit_the_times_around_it(tmp_path):
    rec, path, peers = recorder(tmp_path)
    rec.sample("a", b"a", t_ns=100)
    rec.sample("a", b"b", t_ns=50)
    rec.close()
    raw = open(path, "rb").read()
    assert verify_evidence(path, peers).status == "complete"
    for a, b in ((b'"to":"50"', b'"to":"40"'), (b'"t":"50"', b'"t":"40"'), (b'"from":"100"', b'"from":"900"')):
        open(path, "wb").write(raw.replace(a, b, 1))
        assert verify_evidence(path, peers).status == "invalid"
