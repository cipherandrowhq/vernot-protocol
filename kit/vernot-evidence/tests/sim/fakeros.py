# SPDX-License-Identifier: Apache-2.0
"""Stand-in for an rclpy node: topics with a QoS depth queue. ROS 2 itself is NOT used."""
from __future__ import annotations

from collections import deque
from typing import Any, Callable


class LostEvent:
    def __init__(self, total: int, change: int = 1) -> None:
        self.total_count, self.total_count_change = total, change


class FakeNode:
    """create_subscription mirrors rclpy's signature (event_callbacks optional). publish() queues; spin() delivers.
    A full queue drops the oldest message and fires message_lost, as a best-effort QoS subscription does."""

    def __init__(self, depth: int = 10, support_events: bool = True) -> None:
        self.depth, self.support_events = depth, support_events
        self.subs: dict[str, tuple[Callable[[bytes], None], Any]] = {}
        self.q: dict[str, deque[bytes]] = {}
        self.lost: dict[str, int] = {}
        self.callback_errors: list[Exception] = []

    def create_subscription(self, msg_type: Any, topic: str, cb: Callable[[bytes], None], qos: Any, raw: bool = False,
                            **kw: Any) -> object:
        if kw and not self.support_events:
            raise TypeError("unexpected keyword")
        assert raw
        self.subs[topic] = (cb, kw.get("event_callbacks"))
        self.q[topic] = deque()
        return object()

    def publish(self, topic: str, data: bytes) -> None:
        q = self.q[topic]
        if len(q) >= self.depth:
            q.popleft()
            self.lost[topic] = self.lost.get(topic, 0) + 1
            ev = self.subs[topic][1]
            lost_cb = getattr(ev, "message_lost", None) if ev is not None else None
            if lost_cb:
                lost_cb(LostEvent(self.lost[topic]))
        q.append(data)

    def spin(self) -> None:
        for topic, q in self.q.items():
            cb = self.subs[topic][0]
            while q:
                try:
                    cb(q.popleft())
                except Exception as e:  # an executor would log and keep going
                    self.callback_errors.append(e)


class FakeEventCallbacks:
    """Stand-in for rclpy's SubscriptionEventCallbacks."""
    def __init__(self, message_lost: Callable[[Any], None] | None = None, **more: Any) -> None:
        self.message_lost, self.matched = message_lost, more.get("matched")
