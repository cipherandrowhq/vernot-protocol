# SPDX-License-Identifier: Apache-2.0
"""Stamp client with an outage queue, same behaviour as the TypeScript SDK's Stamper.

stamp(wire) sends signed wire bytes to POST /api/vernot/stamp. When the service cannot be
reached (network error, timeout, 5xx, 429) the wire is queued and the call returns
"pending" at once: the message is already valid, only its receipt arrives later. Queued
stamps retry with exponential backoff and full jitter; on_receipt fires when one lands.
Refusals (4xx, cap reached) are never retried. A retry of a wire that did land returns the
original receipt, billed once (server side dedupe).

blind=True sends a blind request (key_id, mu, signature; spec 10.4.1) instead of the wire,
so message content never leaves this process. It needs signer_public_key.
"""
from __future__ import annotations

import base64
import hashlib
import json
import random as _random
import threading
import time
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass, replace
from typing import Any, Callable, Optional, Protocol

from .blind import blind_stamp_request


@dataclass(frozen=True)
class QueuedStamp:
    id: str  # hex SHA-256 of the bytes sent (the wire, or its blind request)
    wire: str  # base64 wire bytes
    queued_at: float
    attempts: int
    next_attempt_at: float
    last_error: str


@dataclass(frozen=True)
class StampOutcome:
    status: str  # stamped | pending | rejected | cap_reached | queue_full
    receipt: Any = None
    stamps_this_month: Optional[int] = None
    id: str = ""
    reason: str = ""
    http_status: int = 0


class StampQueueStore(Protocol):
    def load(self) -> list[QueuedStamp]: ...
    def save(self, items: list[QueuedStamp]) -> None: ...


class MemoryStampStore:
    def __init__(self) -> None:
        self._items: list[QueuedStamp] = []

    def load(self) -> list[QueuedStamp]:
        return list(self._items)

    def save(self, items: list[QueuedStamp]) -> None:
        self._items = list(items)


class JsonFileStampStore:
    """Keeps pending stamps in a JSON file so a restart keeps them."""

    def __init__(self, path: str) -> None:
        self.path = path

    def load(self) -> list[QueuedStamp]:
        try:
            with open(self.path, encoding="utf-8") as f:
                return [QueuedStamp(**x) for x in json.load(f)]
        except FileNotFoundError:
            return []

    def save(self, items: list[QueuedStamp]) -> None:
        with open(self.path, "w", encoding="utf-8") as f:
            json.dump([asdict(x) for x in items], f)


# post(url, headers, body, timeout) -> (status, body bytes); raises OSError on network failure.
Post = Callable[[str, dict, bytes, float], "tuple[int, bytes]"]


def _default_post(url: str, headers: dict, body: bytes, timeout: float) -> tuple[int, bytes]:
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


class Stamper:
    def __init__(self, api_url: str, api_key: str, store: Optional[StampQueueStore] = None,
                 post: Optional[Post] = None, now: Callable[[], float] = time.time,
                 random: Callable[[], float] = _random.random, base_delay_s: float = 2.0,
                 max_delay_s: float = 300.0, timeout_s: float = 10.0, max_queue: int = 10_000,
                 on_receipt: Optional[Callable[[str, Any], None]] = None,
                 on_rejected: Optional[Callable[[str, str], None]] = None,
                 blind: bool = False, signer_public_key: Optional[bytes] = None) -> None:
        self.api_url, self.api_key = api_url.rstrip("/"), api_key
        self.store = store or MemoryStampStore()
        self._post, self._now, self._random = post or _default_post, now, random
        self.base_delay_s, self.max_delay_s, self.timeout_s, self.max_queue = base_delay_s, max_delay_s, timeout_s, max_queue
        self.on_receipt, self.on_rejected = on_receipt, on_rejected
        self.blind, self.signer_public_key = blind, signer_public_key
        self._lock = threading.Lock()
        self._timer: Optional[threading.Event] = None

    def stamp(self, wire: bytes, blind: Optional[bool] = None) -> StampOutcome:
        """Stamps now, or queues and returns "pending" when the service is unreachable.
        blind overrides the Stamper's default for this call."""
        if self.blind if blind is None else blind:
            if self.signer_public_key is None:
                raise ValueError("stamp: blind mode needs signer_public_key")
            wire = blind_stamp_request(wire, self.signer_public_key)
        wid = hashlib.sha256(wire).hexdigest()
        kind, a, b = self._send(wire)
        if kind == "ok":
            return StampOutcome("stamped", receipt=a, stamps_this_month=b)
        if kind == "refused":
            return StampOutcome("rejected", reason=a, http_status=b)
        if kind == "cap":
            return StampOutcome("cap_reached", reason=a or "")
        with self._lock:
            items = self.store.load()
            if any(x.id == wid for x in items):
                return StampOutcome("pending", id=wid, reason=a)
            if len(items) >= self.max_queue:
                return StampOutcome("queue_full", id=wid)
            t = self._now()
            items.append(QueuedStamp(wid, base64.b64encode(wire).decode(), t, 1, t + self._delay(1), a))
            self.store.save(items)
        return StampOutcome("pending", id=wid, reason=a)

    def pending(self) -> list[QueuedStamp]:
        """Stamps still waiting, oldest first."""
        return sorted(self.store.load(), key=lambda x: x.queued_at)

    def flush(self, force: bool = False) -> int:
        """Retries every due stamp once. Returns how many are still pending."""
        with self._lock:
            items = self.pending()
            keep: list[QueuedStamp] = []
            down = False
            for it in items:
                # After one unreachable answer in this run, keep the rest without calling again.
                if down or (not force and it.next_attempt_at > self._now()):
                    keep.append(it)
                    continue
                kind, a, _ = self._send(base64.b64decode(it.wire))
                if kind == "ok":
                    if self.on_receipt:
                        self.on_receipt(it.id, a)
                    continue
                if kind in ("refused", "cap"):
                    if self.on_rejected:
                        self.on_rejected(it.id, a if kind == "refused" else "monthly_cap_reached")
                    continue
                n = it.attempts + 1
                keep.append(replace(it, attempts=n, next_attempt_at=self._now() + self._delay(n), last_error=a))
                down = True
            self.store.save(keep)
            return len(keep)

    def start(self, interval_s: float = 15.0) -> None:
        """Calls flush on a background thread until stop()."""
        if self._timer:
            return
        stop = self._timer = threading.Event()

        def loop() -> None:
            while not stop.wait(interval_s):
                try:
                    self.flush()
                except Exception:
                    pass

        threading.Thread(target=loop, daemon=True).start()

    def stop(self) -> None:
        if self._timer:
            self._timer.set()
        self._timer = None

    def _delay(self, attempt: int) -> float:
        ceiling = min(self.max_delay_s, self.base_delay_s * 2 ** min(attempt - 1, 30))
        return max(self.base_delay_s / 2, self._random() * ceiling)

    def _send(self, wire: bytes) -> tuple[str, Any, Any]:
        headers = {"Content-Type": "application/octet-stream", "X-API-Key": self.api_key}
        try:
            status, raw = self._post(f"{self.api_url}/api/vernot/stamp", headers, wire, self.timeout_s)
        except TimeoutError:
            return "retry", "timeout", None
        except OSError as e:
            return "retry", f"network: {e}", None
        try:
            body = json.loads(raw) if raw else None
        except ValueError:
            body = None
        body = body if isinstance(body, dict) else {}
        if 200 <= status < 300 and body.get("stamped") is True:
            return "ok", body.get("receipt"), body.get("stamps_this_month")
        if status == 402:
            return "cap", body.get("message"), None
        if status == 429 or status >= 500:
            return "retry", f"http {status}", None
        return "refused", str(body.get("reject_reason") or body.get("error") or f"http {status}"), status
