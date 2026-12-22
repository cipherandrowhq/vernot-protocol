# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable, Iterable, Optional

from vernot import BROADCAST, Vernot, fresh_id
from vernot.verify import VerifyOptions, VerifyResult, verify_envelope

MAX_ENVELOPE_BYTES = 256 * 1024


def _string_type():
    from std_msgs.msg import String  # imported late so the logic is testable without ROS
    return String


def _now_iso() -> str:
    t = datetime.now(timezone.utc)
    return t.strftime("%Y-%m-%dT%H:%M:%S.") + f"{t.microsecond // 1000:03d}Z"


@dataclass(frozen=True)
class Rejected:
    reason: str  # a VERNOT reject reason, "sender_not_allowed", "bad_envelope" or "too_large"
    key_id: Optional[str] = None


class SignedPublisher:
    """Publishes signed messages on a topic. `to` is one recipient key id, or BROADCAST for every subscriber."""

    def __init__(self, node: Any, topic: str, vernot: Vernot, to: str = BROADCAST, qos: Any = 10, msg_type: Any = None):
        self._type = msg_type or _string_type()
        self._pub = node.create_publisher(self._type, topic, qos)
        self._vernot = vernot
        self._to = to

    def publish(self, type: str, content: str, metadata: Optional[dict] = None) -> dict:
        env = self._vernot.sign({"id": fresh_id(), "type": type, "content": content, "confidence": None,
                                 "metadata": metadata or {}, "timestamp": _now_iso()}, self._to)
        m = self._type()
        m.data = json.dumps(env, separators=(",", ":"))
        self._pub.publish(m)
        return env


class VerifiedSubscription:
    """Delivers only verified messages from allowed keys to `callback(msg, result)`; the rest go to `on_reject`.

    allow_key_ids: the keys that may publish on this topic (for a command topic, the fleet operator's).
    Every peer known to `vernot` verifies, so leave this unset only when any known peer may publish.
    """

    def __init__(self, node: Any, topic: str, vernot: Vernot, callback: Callable[[dict, VerifyResult], None],
                 allow_key_ids: Optional[Iterable[str]] = None, on_reject: Optional[Callable[[Rejected], None]] = None,
                 qos: Any = 10, msg_type: Any = None, trail: Any = None):
        self._vernot = vernot
        self._trail = trail  # optional vernot.Trail: the robot's own signed log of what it ran and what it refused
        self._topic = topic
        self._allow = None if allow_key_ids is None else frozenset(allow_key_ids)
        self._callback = callback
        self._on_reject = on_reject or (lambda r: node.get_logger().warning(f"vernot: dropped message on {topic}: {r.reason}"))
        self._opts = VerifyOptions(vernot.resolver, vernot.replay_guard, [vernot.identity.key_id], accept_broadcast=True, now=vernot.now)
        self.sub = node.create_subscription(msg_type or _string_type(), topic, self.handle, qos)

    def _reject(self, r: Rejected) -> None:
        if self._trail is not None:
            key = fresh_id()
            self._trail.call(key, f"rejected:{self._topic}", {"key_id": r.key_id})
            self._trail.result(key, {"reason": r.reason}, is_error=True)
        self._on_reject(r)

    def handle(self, m: Any) -> None:
        data = getattr(m, "data", None)
        if not isinstance(data, str) or len(data) > MAX_ENVELOPE_BYTES:
            return self._reject(Rejected("too_large" if isinstance(data, str) else "bad_envelope"))
        try:
            env = json.loads(data)
        except ValueError:
            return self._reject(Rejected("bad_envelope"))
        try:
            r = verify_envelope(env, self._opts)
        except Exception:
            return self._reject(Rejected("bad_envelope"))
        if not r.verified:
            return self._reject(Rejected(r.reject_reason or "bad_signature", r.key_id))
        if self._allow is not None and r.key_id not in self._allow:
            return self._reject(Rejected("sender_not_allowed", r.key_id))
        if self._trail is None:
            return self._callback(r.msg, r)
        key = r.msg.get("id") or fresh_id()
        self._trail.call(key, f"command:{self._topic}", {"from": r.key_id, "type": r.msg.get("type"), "content": r.msg.get("content")})
        try:
            self._callback(r.msg, r)
        except Exception as e:
            self._trail.result(key, str(e), is_error=True)
            raise
        self._trail.result(key, "ok")
