# SPDX-License-Identifier: Apache-2.0
"""ROS 2 adapter: record raw serialized messages from topics as evidence samples.

    rec = EvidenceRecorder(v, "drive.jsonl", "car-17")
    subs = attach(node, rec, [("/camera/front", Image), ("/lidar", PointCloud2), ("/imu", Imu)])
    # in the planner callback:
    rec.decision(inputs=[refs...], model={"name": "planner", "version": "4.2"}, plan=plan_bytes, command=cmd_bytes)
    ...
    rec.close()            # before destroy_node() and rclpy.shutdown()

Uses rclpy's raw subscriptions (`raw=True`), so the bytes hashed are the serialized message exactly
as it went over the wire. Needs rclpy at run time.

A recording with lost messages is never "complete". Each message carries its publisher's sequence number, and a jump
becomes a gap record with the count. Where a loss could not be seen, the log says "cannot tell" for that topic, with
one of these reasons, and verify_evidence() lists it in `loss_unknown`:

    no_sequence_numbers    the middleware sends none (Cyclone DDS), or this rclpy does not pass them on
    several_publishers     more than one publisher on the topic, and rclpy does not say which one sent a message
    publisher_restarted    the publisher was replaced: what the old one sent last, or the new one first, is not known
    queue_full_at_start    the queue was full when it was first read, so messages before the first one may have been lost
    no_messages            a publisher was there and nothing arrived
    no_publisher           nobody published on the topic: check its name
    qos_incompatible       a publisher's QoS does not fit the one passed as qos=
    queue_not_read         the messages still waiting at close() could not be read (close the recorder first)

A topic whose first recorded message is not its publisher's number 1 is listed in `started_late` instead: nothing is
missing after that message, and nothing is known about the ones before it. That is normal for a sensor that was
already running, or that publishes before the recorder has found it. The log's status is then "started_late", which is
not "complete".

Not covered: a message the network lost after the last one received, unless the middleware reports it. On a latched
topic the publisher's clock tells what was sent before recording began, so its machine must agree on the time.
A callback error never reaches the executor: it is counted in `subs.errors`, kept in `subs.last_error`, and
logged as a gap.
"""
from __future__ import annotations

import time
from typing import Any, Callable, Iterable, Optional

from .core import EvidenceRecorder

__all__ = ["attach", "Attached"]

_NO_SEQUENCE = 2**64 - 1  # RMW_MESSAGE_INFO_SEQUENCE_NUMBER_UNSUPPORTED
_SETTLE_S = 0.2  # after the publishers are matched: the first messages are read here, so a slow start cannot overflow the queue
_DRAIN_S = 10.0
DEPTH = 100


class Attached(list):
    """The subscriptions, plus what went wrong while recording."""
    errors = 0
    last_error: Optional[str] = None
    lost = 0

    def __init__(self) -> None:
        super().__init__()
        #: topic -> why losses on it could not be ruled out. Empty after close(): every loss would have been seen.
        self.unknown: dict[str, str] = {}
        #: topics joined after their publisher's first message.
        self.started_late: list[str] = []

    @property
    def loss_reporting(self) -> bool:
        """False when drops can have gone unseen. Read it after the recorder is closed."""
        return not self.unknown


def _default_factory() -> Optional[Callable[..., Any]]:
    for mod in ("rclpy.event_handler", "rclpy.qos_event"):
        try:
            return __import__(mod, fromlist=["SubscriptionEventCallbacks"]).SubscriptionEventCallbacks
        except Exception:
            continue
    return None


def _message_info_supported() -> bool:
    """Whether rclpy passes message info to a callback that takes two arguments."""
    try:
        return hasattr(__import__("rclpy.subscription", fromlist=["Subscription"]).Subscription, "CallbackType")
    except Exception:
        return False


def _matching_qos(node: Any, topic: str) -> Any:
    """QoS that every publisher on the topic can serve. A fixed one gets nothing at all from a best-effort sensor."""
    try:
        from rclpy.qos import DurabilityPolicy, HistoryPolicy, QoSProfile, ReliabilityPolicy
        found = [i.qos_profile for i in node.get_publishers_info_by_topic(topic)]
    except Exception:
        return 10
    every = lambda f, v: bool(found) and all(getattr(q, f) == v for q in found)  # noqa: E731
    return QoSProfile(history=HistoryPolicy.KEEP_LAST, depth=DEPTH,
                      reliability=ReliabilityPolicy.RELIABLE if every("reliability", ReliabilityPolicy.RELIABLE) else ReliabilityPolicy.BEST_EFFORT,
                      durability=DurabilityPolicy.TRANSIENT_LOCAL if every("durability", DurabilityPolicy.TRANSIENT_LOCAL) else DurabilityPolicy.VOLATILE)


def _depth(qos: Any) -> Optional[int]:
    if getattr(getattr(qos, "history", None), "name", "") == "KEEP_ALL":
        return None
    return max(1, int(qos if isinstance(qos, int) else getattr(qos, "depth", 1) or 1))


class _Topic:
    """One topic: writes its messages, counts the ones missing between them, and says when it cannot."""

    def __init__(self, name: str, given: str, rec: EvidenceRecorder, subs: Attached, on_ref: Optional[Callable[[str, dict], None]]) -> None:
        self.name, self.given, self.rec, self.subs, self.on_ref = name, given, rec, subs, on_ref
        self.sub: Any = None
        self.last: dict[Any, int] = {}
        self.depth: Optional[int] = 1  # of the queue; None if it keeps everything
        self.late = False  # the first message was not its publisher's number 1
        self.first_read_ns = 0
        self.waiting = 0  # messages already in the queue when it was first read
        self.usable: Optional[bool] = None  # whether the numbers can be used; None until the first message
        self.matched_ns: Optional[int] = None  # when the first publisher was matched, if that was during attach()
        self.received = 0
        self.reported = 0  # losses the middleware told us about
        self.counted = 0  # losses in the log

    # ---- what goes in the log ----
    def cannot_tell(self, reason: str) -> None:
        """Logged once per topic: the first reason is enough to know that the topic may not be whole."""
        if self.name in self.subs.unknown:
            return
        self.subs.unknown[self.name] = reason
        self._try(lambda: self.rec.loss_unknown(self.name, reason))

    def drop(self, n: int) -> None:
        self.subs.lost += n
        self.counted += n
        self._try(lambda: self.rec.gap(self.name, n, reason="qos_message_lost"))

    def _try(self, f: Callable[[], Any]) -> bool:
        try:
            f()
            return True
        except Exception as e:  # never into the executor; visible in subs
            self.subs.errors += 1
            self.subs.last_error = f"{type(e).__name__}: {e}"
            return False

    # ---- what rclpy calls ----
    def message(self, raw: Any, info: Any = None) -> None:
        self.received += 1
        self.first_read_ns = self.first_read_ns or time.time_ns()
        self._number(info)
        if self.late and self.depth and self.waiting < self.depth:
            self._queue_at_start(info)

        def write() -> None:
            ref = self.rec.sample(self.name, raw, kind="ros2")
            if self.on_ref:
                self.on_ref(self.given, ref)
        if not self._try(write):
            try:
                self.rec.gap(self.name, 1, reason="recorder_error")
            except Exception:
                pass

    def message_lost(self, ev: Any) -> None:
        n = max(1, int(getattr(ev, "total_count_change", 1) or 1))
        self.reported += n
        if not self.usable:  # with sequence numbers the same loss shows as a jump, or in finish() if nothing follows it
            self.drop(n)

    def incompatible_qos(self, _ev: Any) -> None:
        self.cannot_tell("qos_incompatible")

    def matched(self, ev: Any) -> None:
        total, now = int(getattr(ev, "total_count", 0) or 0), int(getattr(ev, "current_count", 0) or 0)
        if total <= 1 or None not in self.last and self.last:  # one publisher so far, or each message names its publisher
            return
        self.cannot_tell("several_publishers" if now > 1 else "publisher_restarted")
        if now > 1:
            self.usable = False

    # ---- sequence numbers ----
    def _number(self, info: Any) -> None:
        if self.usable is False:
            return
        get = info.get if isinstance(info, dict) else lambda k: getattr(info, k, None)
        n, who = get("publication_sequence_number"), get("publisher_gid")
        if not isinstance(n, int) or isinstance(n, bool) or not 0 <= n < _NO_SEQUENCE:
            self.usable = False
            return self.cannot_tell("no_sequence_numbers")
        self.usable = True
        key = str(who) if who is not None else None
        last = self.last.get(key)
        self.last[key] = n
        if last is None:
            return self._first(n, get("source_timestamp"))
        if n == last + 1:
            return
        if n <= last:
            return self.cannot_tell("publisher_restarted")
        self.drop(n - last - 1)

    def _first(self, n: int, sent: Any) -> None:
        """The first message of a publisher. If it is not number 1, only one sent before we were there is no loss."""
        if n > 1 and not (self.matched_ns is not None and self.received == 1 and isinstance(sent, int) and 0 < sent <= self.matched_ns):
            if self.received > 1:  # another publisher's messages came first, so this is not where the topic begins
                return self.cannot_tell("several_publishers")
            self.late = True
            self.subs.started_late.append(self.name)
            self._try(lambda: self.rec.started_late(self.name))

    def _queue_at_start(self, info: Any) -> None:
        """A queue that was full when it was first read has probably thrown messages away while we were recording."""
        at = info.get("received_timestamp") if isinstance(info, dict) else getattr(info, "received_timestamp", None)
        if not isinstance(at, int) or at <= self.first_read_ns or at > time.time_ns():  # a time to come: the clock was set back
            self.waiting += 1
            if self.waiting >= self.depth:
                self.cannot_tell("queue_full_at_start")

    # ---- reading the queue without an executor ----
    def take(self, until_ns: Optional[int] = None) -> bool:
        """Reads one waiting message. False when there is none, or it came after `until_ns`."""
        with self.sub.handle:
            got = self.sub.handle.take_message(self.sub.msg_type, True)
        if got is None:
            return False
        self.message(got[0], got[1])
        at = got[1].get("received_timestamp") if isinstance(got[1], dict) else None
        return until_ns is None or not isinstance(at, int) or at <= until_ns

    def finish(self) -> None:
        """Before the closing signature: what still waits in the queue belongs in the log, and shows what was dropped before it."""
        end, stop = time.time_ns(), time.monotonic() + _DRAIN_S
        try:
            while self.take(end):
                if time.monotonic() > stop:
                    raise TimeoutError
        except Exception:
            self.cannot_tell("queue_not_read")
        if self.reported > self.counted:
            self.drop(self.reported - self.counted)
        if not self.received:
            self.cannot_tell("no_messages" if self.publishers() else "no_publisher")

    def publishers(self) -> int:
        try:
            return int(self.sub.get_publisher_count())
        except Exception:
            return 0


def attach(node: Any, recorder: EvidenceRecorder, topics: Iterable[tuple[str, Any]], qos: Any = None,
           on_ref: Callable[[str, dict], None] | None = None, event_callbacks_factory: Optional[Callable[..., Any]] = None,
           message_info: Optional[bool] = None, wait_s: float = 2.0) -> Attached:
    """Records every message on `topics` until the recorder is closed.

    qos: leave it out to match each topic's publishers (depth 100). wait_s: how long to wait for publishers to be found.
    A publisher that starts later is recorded too, but what it sent before it was found cannot be."""
    subs = Attached()
    factory = event_callbacks_factory or _default_factory()
    with_info = _message_info_supported() if message_info is None else message_info
    resolve = getattr(node, "resolve_topic_name", None)
    todo = [(_Topic(resolve(n) if resolve else n, n, recorder, subs, on_ref), t) for n, t in topics]
    stop = time.monotonic() + wait_s

    def until(ready: Callable[[], bool]) -> None:
        while not ready() and time.monotonic() < stop:
            time.sleep(0.01)

    if hasattr(node, "count_publishers"):
        until(lambda: all(node.count_publishers(t.name) > 0 for t, _ in todo))
    for t, msg_type in todo:
        def call(raw: Any, info: Any, _t: _Topic = t) -> None:
            _t.message(raw, info)

        def call_bare(raw: Any, _t: _Topic = t) -> None:
            _t.message(raw)

        profile = _matching_qos(node, t.name) if qos is None else qos
        t.depth = _depth(profile)
        cb = _two_args(call) if with_info else _one_arg(call_bare)
        for events in ({"message_lost": t.message_lost, "incompatible_qos": t.incompatible_qos, "matched": t.matched}, {"message_lost": t.message_lost}, None):
            if events is not None and factory is None:
                continue
            try:
                t.sub = node.create_subscription(msg_type, t.name, cb, profile, raw=True, **({"event_callbacks": factory(**events)} if events and factory else {}))
                break
            except TypeError:  # this rclpy has no such event
                if events is None:
                    raise
        if events is None or "matched" not in events:  # a second publisher could come and go unseen
            t.cannot_tell("no_sequence_numbers")
        subs.append(t.sub)
    if hasattr(recorder, "on_close"):
        recorder.on_close.extend(t.finish for t, _ in todo)
    seen = [t for t, _ in todo if hasattr(t.sub, "get_publisher_count")]
    until(lambda: all(t.publishers() for t in seen))
    now = time.time_ns()
    for t in seen:
        if t.publishers():
            t.matched_ns = now
    if with_info and seen and getattr(node, "executor", None) is None:  # nobody reads the queues yet
        end = time.monotonic() + _SETTLE_S
        while time.monotonic() < end:
            if not any([t.take() for t in seen]):
                time.sleep(0.002)
    return subs


def _two_args(f: Callable[[Any, Any], None]) -> Callable[[Any, Any], None]:
    """rclpy looks at the number of arguments to decide whether to pass the message info."""
    def cb(raw: Any, info: Any) -> None:
        f(raw, info)
    return cb


def _one_arg(f: Callable[[Any], None]) -> Callable[[Any], None]:
    def cb(raw: Any) -> None:
        f(raw)
    return cb
