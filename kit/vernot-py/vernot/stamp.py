# SPDX-License-Identifier: Apache-2.0
"""Stamp client with an outage queue, same behaviour as the TypeScript SDK's Stamper.

stamp(wire) sends signed wire bytes to POST /v1/stamp. When the service cannot be
reached (network error, timeout, 5xx, 429) the wire is queued and the call returns
"pending" at once: the message is already valid, only its receipt arrives later. Queued
stamps retry with exponential backoff and full jitter; on_receipt fires when one lands.
Refusals (4xx, cap reached) are never retried, with one exception: a 401 for an API key that has
already worked. The key may come back (a fault on our side, or a rotation), so the stamp is kept and
retried, and on_key_refused tells the app. A key that never worked is refused at once. A retry of a wire that did land returns the
original receipt, billed once (server side dedupe).

Blind by default (spec 10.4.1): each wire is turned into a blind request (key_id, mu,
signature) before it is sent or queued, so message content never leaves this process. It
needs the signer's public key (signer_public_key, or per call). blind=False sends the full
wire, which the VERNOT Cloud account must allow.

mode="background": stamp() only queues and returns "pending" at once, with no network call, so
an agent loop never waits on the service. A worker thread sends the queue; flush() sends what is
due, close() sends everything it can before shutdown. A program that ends on its own waits until each
queued stamp has been tried once, or one is turned away (no answer, a server error, a rate limit). It does not wait to
try again, so call close() when receipts matter. A stamp that will never get a receipt
(refused, cap reached, queue full) is counted in stats()["dropped"] and passed to on_error.
submit() queues the same way and returns a Future of that stamp's outcome.
"""
from __future__ import annotations

import atexit
import base64
import hashlib
import http.client
import json
import os
import random as _random
import re
import threading
import time
import urllib.error
import urllib.request
import weakref
from concurrent.futures import Future
from dataclasses import asdict, dataclass, replace
from typing import Any, Callable, Optional, Protocol

from ._http import with_user_agent
from .n import decode_body
from .blind import BLIND_REQUEST, BLIND_REQUEST_SIZE, KEY_ID_SIZE, MU_SIZE, SIG_SIZE, blind_stamp_request


@dataclass(frozen=True)
class QueuedStamp:
    id: str  # hex SHA-256 of the bytes sent (the wire, or its blind request)
    wire: str  # base64 wire bytes
    queued_at: float
    attempts: int
    next_attempt_at: float
    last_error: str
    reference: Optional[str] = None  # your own reference for the receipt, such as an order number


_QUEUED = frozenset(QueuedStamp.__dataclass_fields__)
STAMP_MANY_MAX = 100  # most messages the service takes in one stamp-many request


@dataclass(frozen=True)
class StampManyOutcome:
    """status: stamped | rejected | cap_reached | unavailable. `receipts` holds one {"receipt", "duplicate"?} per message
    when stamped. rejected: nothing was logged or counted; `failures` names the refused messages. cap_reached: not
    enough of the month's receipts left for all the new messages, nothing logged. unavailable: the service failed;
    `stamped` holds the messages already logged (counted); send the same messages again, they come back as duplicates."""
    status: str
    receipts: Optional[list] = None
    stamps_this_month: Optional[int] = None
    reason: str = ""
    http_status: int = 0
    failures: Optional[list] = None
    stamped: Optional[list] = None


@dataclass(frozen=True)
class StampOutcome:
    status: str  # stamped | pending | rejected | cap_reached | queue_full
    receipt: Any = None
    stamps_this_month: Optional[int] = None
    id: str = ""
    reason: str = ""
    http_status: int = 0
    next: str = ""  # for a rejection: what to do, from the service (e.g. register the key)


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
                return [QueuedStamp(**{k: v for k, v in x.items() if k in _QUEUED}) for x in json.load(f)]
        except FileNotFoundError:
            return []

    def save(self, items: list[QueuedStamp]) -> None:
        # Written beside the file and swapped in, so a crash part way keeps the old queue.
        path = os.path.realpath(self.path)
        tmp = f"{path}.{os.getpid()}.tmp"
        try:
            with open(tmp, "w", encoding="utf-8") as f:
                # No reference, no field, so a version from before references still reads the file.
                json.dump([{k: v for k, v in asdict(x).items() if k != "reference" or v} for x in items], f)
            os.replace(tmp, path)
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise


# post(url, headers, body, timeout) -> (status, body bytes); raises OSError on network failure.
Post = Callable[[str, dict, bytes, float], "tuple[int, bytes]"]


def _default_post(url: str, headers: dict, body: bytes, timeout: float) -> tuple[int, bytes]:
    req = urllib.request.Request(url, data=body, headers=with_user_agent(headers), method="POST")
    try:
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                return res.status, res.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()
    except http.client.HTTPException as e:  # the connection was lost halfway through the answer; not an OSError
        raise ConnectionError(str(e) or type(e).__name__) from e


def _retry_reason(status: int, body: dict) -> str:
    """"http 429: Over 600 requests a minute for this API key. Retry in 12 s." The server's words for a rate limit, when it sent any."""
    said = body.get("message")
    return f"http {status}: {said}" if status == 429 and isinstance(said, str) and said else f"http {status}"


_background: "weakref.WeakSet[Stamper]" = weakref.WeakSet()


def _reset_after_fork() -> None:
    for s in list(_background):
        s._after_fork()


if hasattr(os, "register_at_fork"):  # runs while the child still has only one thread
    os.register_at_fork(after_in_child=_reset_after_fork)


def clean_api_key(key: str) -> str:
    """The key without the line break a copy or a file leaves around it. One inside it raises here: the HTTP client's own error prints the key."""
    if key is None:
        return key
    if isinstance(key, bytes):
        key = key.decode("latin-1")
    k = key.strip() if isinstance(key, str) else ""
    if not isinstance(key, str) or any(not "!" <= c <= "~" for c in k):
        raise ValueError("The API key has a space, a line break or another character inside it that no key has. Copy the key again.")
    return k


class Stamper:
    def __init__(self, api_url: str, api_key: str, store: Optional[StampQueueStore] = None,
                 post: Optional[Post] = None, now: Callable[[], float] = time.time,
                 random: Callable[[], float] = _random.random, base_delay_s: float = 2.0,
                 max_delay_s: float = 300.0, timeout_s: float = 10.0, max_queue: int = 10_000,
                 on_receipt: Optional[Callable[[str, Any], None]] = None,
                 on_rejected: Optional[Callable[[str, str], None]] = None,
                 blind: bool = True, signer_public_key: Optional[bytes] = None,
                 mode: str = "inline", on_error: Optional[Callable[[str, str], None]] = None,
                 fallback_url: Optional[str] = None, fallback_sticky_s: float = 60.0,
                 on_key_refused: Optional[Callable[[str], None]] = None) -> None:
        if mode not in ("inline", "background"):
            raise ValueError("mode must be 'inline' or 'background'")
        self.api_url, self.api_key = api_url.rstrip("/"), clean_api_key(api_key)
        # A second address for the same API on another domain and DNS provider (docs/vernot/STANDBY.md): tried when the first does not answer.
        self.fallback_url = fallback_url.rstrip("/") if fallback_url else None
        self.fallback_sticky_s = fallback_sticky_s
        self._sticky_until = 0.0
        self.store = store or MemoryStampStore()
        self._post, self._now, self._random = post or _default_post, now, random
        self.base_delay_s, self.max_delay_s, self.timeout_s, self.max_queue = base_delay_s, max_delay_s, timeout_s, max_queue
        self.on_receipt, self.on_rejected = on_receipt, on_rejected
        self.blind, self.signer_public_key = blind, signer_public_key
        self.mode, self.on_error = mode, on_error
        # Called once when the service starts refusing an API key while stamps are kept for it; again only after the key has worked.
        self.on_key_refused = on_key_refused
        self._key_worked = False  # the service has accepted this API key since the Stamper was made
        self._key_refusal_told = False
        self._lock = threading.Lock()  # the store: held only for a read-modify-write, never across a network call
        self._flush_lock = threading.Lock()  # one flush at a time
        self._last_next = ""
        self._timer: Optional[threading.Event] = None
        self._counts = {"stamped": 0, "dropped": 0}
        self._count_lock = threading.Lock()  # caller and worker thread both count
        self._closed = False
        self._wake = threading.Event()
        self._exiting = False  # the exit hook has run, or is running
        self._exit_down = False  # the service turned a stamp away during exit: later ones only queue
        self._forked = False  # copied by a fork, and no stamp made since
        self._flusher: Optional[int] = None  # the thread a run is on, while there is one
        self._landed: "set[str]" = set()  # sent again only to add their reference: the receipt was counted the first time
        self._skipped: "set[str]" = set()  # not tried by the last run, because the service turned an earlier stamp away
        self._worker: Optional[threading.Thread] = None
        self._waiting: "dict[str, list[Future[StampOutcome]]]" = {}  # submit() futures by stamp id; guarded by _lock
        if mode == "background":
            _background.add(self)
            ref = weakref.ref(self)

            def at_exit() -> None:
                me = ref()
                if me is not None:
                    me._exiting = True
                    if not me._forked:
                        me._exit_flush()

            # Registered here, not at the first stamp: exit handlers added later run first, so what they stamp is sent too.
            atexit.register(at_exit)
            self._at_exit = at_exit

    def stamp(self, wire: "bytes | str | dict", blind: Optional[bool] = None, signer_public_key: Optional[bytes] = None,
              reference: Optional[str] = None) -> StampOutcome:
        """Stamps now, or queues and returns "pending" when the service is unreachable. A queued stamp is
        retried on a background thread while the process runs; call close() before it exits.
        wire is the signed wire bytes, an envelope's base64url "wire" string, or the envelope dict.
        blind and signer_public_key override the Stamper's settings for this call.
        reference is your own reference for this receipt, such as an order number, so you can find it in the
        dashboard: 1 to 64 letters, numbers, spaces and . _ : / # -. It is kept beside the receipt, never in it.
        Do not send names or other personal data."""
        reference = _reference(reference)
        wire = self._to_send(wire, blind, signer_public_key)
        wid = hashlib.sha256(wire).hexdigest()
        if self.mode == "background":
            return self._queue(wid, wire, reference=reference)
        kind, a, b = self._send(wire, reference)
        if kind == "ok":
            self._bump("stamped")
            return StampOutcome("stamped", receipt=a, stamps_this_month=b)
        if kind == "refused" and not (b == 401 and self._key_worked):
            self._drop(wid, a)
            return StampOutcome("rejected", reason=a, http_status=b, next=self._last_next)
        if kind == "cap":
            self._drop(wid, "monthly_cap_reached")
            return StampOutcome("cap_reached", reason=a or "")
        if kind == "refused":
            self._tell_key_refused(a)
        out = self._enqueue(wid, wire, a, self._delay(1), 1, reference=reference)
        if out.status == "queue_full":
            self._drop(wid, "queue_full")
        elif not self._closed:
            self._start_retries()
        return out

    def submit(self, wire: "bytes | str | dict", blind: Optional[bool] = None, signer_public_key: Optional[bytes] = None,
               reference: Optional[str] = None) -> "Future[StampOutcome]":
        """As stamp(), but in background mode the Future resolves after the queued stamp's first attempt: "stamped"
        with its receipt, refused, or "pending" when the service cannot be reached (the queue keeps trying). The
        stamp is queued before this returns, so close() still sends it."""
        done: "Future[StampOutcome]" = Future()
        if self.mode != "background":
            done.set_result(self.stamp(wire, blind=blind, signer_public_key=signer_public_key, reference=reference))
            return done
        reference = _reference(reference)
        wire = self._to_send(wire, blind, signer_public_key)
        wid = hashlib.sha256(wire).hexdigest()
        down = self._last_run_down
        out = self._queue(wid, wire, done, reference)
        # Not queued, or the service did not answer last time: do not make the caller wait out another timeout.
        if out.status != "pending":
            done.set_result(out)
        elif down:
            self._settle(wid, out)
        return done

    def _to_send(self, wire: "bytes | str | dict", blind: Optional[bool], signer_public_key: Optional[bytes]) -> bytes:
        """The wire bytes, or their blind request (the default)."""
        wire = _wire_bytes(wire)
        if not (self.blind if blind is None else blind):
            return wire
        pk = signer_public_key if signer_public_key is not None else self.signer_public_key
        if pk is None:
            raise ValueError("stamp: blind stamps (the default) need signer_public_key; pass blind=False to send the full wire")
        return blind_stamp_request(wire, pk)

    def _queue(self, wid: str, wire: bytes, waiter: "Optional[Future[StampOutcome]]" = None, reference: Optional[str] = None) -> StampOutcome:
        """Background mode: queues the stamp and wakes the worker."""
        self._forked = False
        if self._closed:
            self._drop(wid, "stamper_closed")
            return StampOutcome("queue_full", id=wid)
        out = self._enqueue(wid, wire, "queued", 0.0, 0, waiter, reference)
        if out.status == "queue_full":
            self._drop(wid, "queue_full")
        else:
            if not self._exiting:
                self._start_retries()
            if self._exiting and self._flusher != threading.get_ident():  # queued by another exit handler, after the hook ran
                self._exit_flush()
                self._settle(wid, out)  # nothing else will: the worker is gone
        return out

    def _exit_flush(self) -> None:
        """At exit: tries once each queued stamp that no run has tried yet, unless the service turns one away. The worker
        is a daemon thread, which Python stops without a word. Repeats for stamps a callback makes meanwhile, ten times at most."""
        for _ in range(10):
            if self._closed or self._exit_down:
                return
            try:
                left = self._run_flush(untried_only=True)
                self._exit_down = self._last_run_down
                if not left:
                    return
            except Exception as e:  # the store failed; there is nobody left to tell
                self._settle_all(f"flush failed: {e}")
                return

    def _after_fork(self) -> None:
        """In a forked child: the worker thread is gone, and a lock it held would stay locked. The child's copy of the
        queue still holds the parent's stamps, so its exit waits for them only once it has made one of its own."""
        self._lock, self._flush_lock, self._count_lock = threading.Lock(), threading.Lock(), threading.Lock()
        self._wake, self._worker, self._waiting = threading.Event(), None, {}
        self._flusher, self._last_run_down, self._skipped, self._forked = None, False, set(), True

    def _settle(self, wid: str, out: StampOutcome) -> None:
        with self._lock:
            waiting = self._waiting.pop(wid, [])
        for f in waiting:
            f.set_result(out)

    def _settle_all(self, reason: str) -> None:
        with self._lock:
            ids = list(self._waiting)
        for wid in ids:
            self._settle(wid, StampOutcome("pending", id=wid, reason=reason))

    def stats(self) -> dict[str, int]:
        """Receipts received, stamps dropped (never to get a receipt) and stamps still queued."""
        with self._lock:
            pending = len(self.store.load())
        with self._count_lock:
            return {**self._counts, "pending": pending}

    def close(self, timeout_s: float = 10.0) -> int:
        """For shutdown: sends every queued stamp, retrying until the queue is empty or timeout_s
        passes, then stops. Returns how many are still pending; a durable store keeps them."""
        self._closed = True
        self.stop()
        self._wake.set()
        if self._worker:
            self._worker.join(timeout_s)
        end = self._now() + timeout_s
        left = self.flush(force=True)
        while left and self._now() < end:
            time.sleep(min(self.base_delay_s, max(0.0, end - self._now())))
            left = self.flush(force=True)
        self._settle_all("stamper_closed")
        if self.mode == "background":
            atexit.unregister(self._at_exit)
        return left

    def _enqueue(self, wid: str, wire: bytes, reason: str, wait: float, attempts: int,
                 waiter: "Optional[Future[StampOutcome]]" = None, reference: Optional[str] = None) -> StampOutcome:
        with self._lock:
            items = self.store.load()
            if any(x.id == wid for x in items):
                if reference and any(x.id == wid and not x.reference for x in items):
                    self.store.save([replace(x, reference=reference) if x.id == wid else x for x in items])
                if waiter is not None:
                    self._waiting.setdefault(wid, []).append(waiter)
                return StampOutcome("pending", id=wid, reason=reason)
            if len(items) >= self.max_queue:
                return StampOutcome("queue_full", id=wid)
            t = self._now()
            items.append(QueuedStamp(wid, base64.b64encode(wire).decode(), t, attempts, t + wait, reason, reference))
            self.store.save(items)
            # Added under the queue's lock, so the run that sends this stamp always finds the waiter.
            if waiter is not None:
                self._waiting.setdefault(wid, []).append(waiter)
        return StampOutcome("pending", id=wid, reason=reason)

    def _bump(self, key: str) -> None:
        with self._count_lock:
            self._counts[key] += 1

    def _tell_key_refused(self, reason: str) -> None:
        if self._key_refusal_told:
            return
        self._key_refusal_told = True
        if self.on_key_refused:
            try:
                self.on_key_refused(reason)
            except Exception:
                pass  # the caller's error must not stop the queue

    def _drop(self, wid: str, reason: str) -> None:
        self._bump("dropped")
        if self.on_error:
            try:
                self.on_error(wid, reason)
            except Exception:
                pass

    def _start_retries(self) -> None:
        with self._lock:
            if not (self._worker and self._worker.is_alive()):
                worker = threading.Thread(target=self._run, name="vernot-stamper", daemon=True)
                try:
                    worker.start()
                    self._worker = worker
                except RuntimeError as e:  # Python 3.12 and later start no thread once the program is ending: _queue sends
                    if "shutdown" not in str(e):
                        raise
                    self._exiting = True
        self._wake.set()

    def _run(self) -> None:
        """Sends due stamps, then sleeps until the next is due or a new one arrives."""
        while not self._closed and not self._exiting:  # at exit the hook takes over after the run in progress
            self._wake.clear()
            try:
                self.flush()
                with self._lock:
                    items = self.store.load()
            except Exception:  # the store failed: try again later
                self._wake.wait(self.max_delay_s)
                continue
            if not items:
                self._wake.wait()
                continue
            wait = min(x.next_attempt_at for x in items) - self._now()
            if self._last_run_down:
                wait = max(wait, self.base_delay_s / 2)
            if wait > 0:
                self._wake.wait(wait)

    def stamp_many(self, wires: list[bytes], references: "Optional[list[Optional[str]]]" = None) -> StampManyOutcome:
        """Stamps messages through POST /api/vernot/stamp-many: the wires of a batch (0x14) or from
        stream_stamp_wires. Each new message is one stamp. The whole request is checked first: one bad wire or too
        little cap left refuses all of it. Not queued: on "unavailable", send the same wires again. More than 100
        wires go as several requests in order, stopping at the first one that is not "stamped".
        references gives each wire its own reference, in the same order (see stamp())."""
        if not wires:
            raise ValueError("stamp_many: no wires")
        refs = [_reference(x) for x in references] if references is not None else None
        if refs is not None and len(refs) != len(wires):
            raise ValueError("stamp_many: references must hold one entry per wire")
        receipts: list = []
        month = None
        for i in range(0, len(wires), STAMP_MANY_MAX):
            r = self._send_many(wires[i:i + STAMP_MANY_MAX], i, refs[i:i + STAMP_MANY_MAX] if refs else None)
            if r.status == "unavailable":
                done = [{"index": k, "receipt": x.get("receipt")} for k, x in enumerate(receipts)]
                return replace(r, stamped=done + (r.stamped or []))
            if r.status != "stamped":
                return r
            receipts.extend(r.receipts or [])
            month = r.stamps_this_month
        return StampManyOutcome("stamped", receipts=receipts, stamps_this_month=month)

    def _post_api(self, path: str, headers: dict, body: bytes, timeout: float) -> "tuple[int, bytes]":
        """POST to the API, then to the fallback address if the first did not answer (network error, timeout, 502/503/504).

        A 4xx, 402 or 429 is the account's answer and is final. When both fail the first failure is what the caller sees.
        A fallback that answered after the first failed stays first for fallback_sticky_s.
        """
        primary, fallback = self.api_url, self.fallback_url
        bases = [primary]
        if fallback:
            bases = [fallback, primary] if self._now() < self._sticky_until else [primary, fallback]
        first_fail: "Optional[tuple[str, Any]]" = None
        for i, base in enumerate(bases):
            try:
                status, raw = self._post(f"{base}{path}", headers, body, timeout)
            except OSError as e:  # TimeoutError is an OSError
                first_fail = first_fail or ("err", e)
                continue
            if status in (502, 503, 504):
                first_fail = first_fail or ("res", (status, raw))
                continue
            if fallback and base == fallback and i > 0:
                self._sticky_until = self._now() + self.fallback_sticky_s
            elif base == primary:
                self._sticky_until = 0.0
            return status, raw
        assert first_fail is not None
        if first_fail[0] == "res":
            return first_fail[1]
        raise first_fail[1]

    def _send_many(self, wires: list[bytes], offset: int, references: "Optional[list[Optional[str]]]" = None) -> StampManyOutcome:
        headers = {"Content-Type": "application/json", "X-API-Key": self.api_key}
        sent: dict = {"wires": [base64.b64encode(w).decode() for w in wires]}
        if references and any(references):
            sent["references"] = references
        body = json.dumps(sent).encode()
        try:
            status, raw = self._post_api("/api/vernot/stamp-many", headers, body, self.timeout_s * 3)
        except TimeoutError:
            return StampManyOutcome("unavailable", reason="timeout", stamped=[])
        except OSError as e:
            return StampManyOutcome("unavailable", reason=f"network: {e}", stamped=[])
        try:
            data = json.loads(raw) if raw else None
        except ValueError:
            data = None
        data = data if isinstance(data, dict) else {}
        if 200 <= status < 300 and data.get("stamped") is True:
            return StampManyOutcome("stamped", receipts=data.get("receipts") or [], stamps_this_month=data.get("stamps_this_month"))
        if status == 402:
            return StampManyOutcome("cap_reached", reason=data.get("message") or "", http_status=402)
        if status == 429 or status >= 500:
            items = [{"index": x["index"] + offset, "receipt": x.get("receipt")} for x in data.get("stamped_items") or []]
            return StampManyOutcome("unavailable", reason=_retry_reason(status, data), http_status=status, stamped=items)
        if 200 <= status < 300 and not data:
            return StampManyOutcome("unavailable", reason=f"http {status}, unreadable answer", http_status=status, stamped=[])
        failures = [{"index": x["index"] + offset, "code": x["code"]} for x in data.get("failures") or []]
        return StampManyOutcome("rejected", reason=str(data.get("reject_reason") or data.get("error") or f"http {status}"),
                                http_status=status, failures=failures)

    def pending(self) -> list[QueuedStamp]:
        """Stamps still waiting, oldest first."""
        return sorted(self.store.load(), key=lambda x: x.queued_at)

    _last_run_down = False

    def flush(self, force: bool = False) -> int:
        """Retries every due stamp once. Returns how many are still pending. Called from inside a run (a callback, or a
        signal handler that interrupted one), it sends nothing: that run holds the queue."""
        if self._flusher == threading.get_ident():
            return len(self.pending())
        try:
            return self._run_flush(force)
        except Exception as e:
            self._settle_all(f"flush failed: {e}")
            raise

    def _run_flush(self, force: bool = False, untried_only: bool = False) -> int:
        with self._flush_lock:
            self._flusher = threading.get_ident()
            try:
                return self._run_locked(force, untried_only)
            finally:
                self._flusher = None

    def _run_locked(self, force: bool, untried_only: bool) -> int:
        with self._lock:
            items = self.pending()
        if untried_only and not any(x.attempts == 0 and x.id not in self._skipped for x in items):
            return 0
        keep: list[QueuedStamp] = []
        sent: dict[str, QueuedStamp] = {}
        down = False
        for it in items:
            # After one unreachable answer in this run, keep the rest without calling again.
            if down or (not force and it.next_attempt_at > self._now()):
                keep.append(it)
                self._settle(it.id, StampOutcome("pending", id=it.id, reason=it.last_error))
                continue
            kind, a, b = self._send(base64.b64decode(it.wire), it.reference)
            if kind == "ok":
                self._settle(it.id, StampOutcome("stamped", receipt=a, stamps_this_month=b))
                if it.id in self._landed:  # its receipt was counted already, this only added the reference
                    self._landed.discard(it.id)
                    continue
                try:
                    if self.on_receipt:
                        self.on_receipt(it.id, a)
                    self._bump("stamped")
                    sent[it.id] = it
                    continue
                except Exception as e:
                    # The receipt was not taken, so the stamp stays queued: sending it again returns the same receipt, unbilled.
                    a = f"on_receipt: {e}"
            elif kind == "refused" and b == 401 and (self._key_worked or it.attempts > 0):
                # Kept: the key worked before, or this stamp was already waiting out an earlier failure.
                self._tell_key_refused(a)
                down = True
            elif kind in ("refused", "cap") and it.id in self._landed:
                self._landed.discard(it.id)
                continue
            elif kind in ("refused", "cap"):
                reason = a if kind == "refused" else "monthly_cap_reached"
                self._settle(it.id, StampOutcome("rejected", reason=a, http_status=b, next=self._last_next)
                             if kind == "refused" else StampOutcome("cap_reached", reason=a or ""))
                try:
                    if self.on_rejected:
                        self.on_rejected(it.id, reason)
                except Exception:
                    pass  # the caller's error must not stop the queue
                self._drop(it.id, reason)
                continue
            else:
                down = True
            n = it.attempts + 1
            keep.append(replace(it, attempts=n, next_attempt_at=self._now() + self._delay(n), last_error=a))
            if down:
                self._last_run_down = True
                self._settle_all(a)
        self._last_run_down = down
        # Stamps queued while this run was sending are kept too.
        with self._lock:
            seen = {x.id for x in items}
            stored = self.store.load()
            added = [x for x in stored if x.id not in seen]
            # A reference given while its message was on its way: kept, and sent again when the message already landed.
            late = {x.id: x.reference for x in stored if x.reference}
            keep = [replace(x, reference=x.reference or late.get(x.id)) for x in keep]
            for wid, it in sent.items():
                if not it.reference and late.get(wid):
                    added.append(replace(it, reference=late[wid], attempts=0, next_attempt_at=self._now()))
                    self._landed.add(wid)
            self.store.save(keep + added)
            self._skipped = {x.id for x in keep + added if x.attempts == 0} if down else set()
            left = {x.id for x in keep + added}
            again = [w for w in self._waiting if w not in left]
        # The same bytes submitted again while this run was finishing them: they are in the log already.
        for wid in again:
            self._settle(wid, StampOutcome("pending", id=wid, reason="already_sent"))
        return len(keep) + len(added)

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

    def _send(self, wire: bytes, reference: Optional[str] = None) -> tuple[str, Any, Any]:
        r = self._send_once(wire, reference)
        # Only answers that come after the key check: a proxy or a wrong address can say 403 or 404 to any key.
        if r[0] in ("ok", "cap") or (r[0] == "refused" and r[2] == 422):
            self._key_worked, self._key_refusal_told = True, False
        return r

    def _send_once(self, wire: bytes, reference: Optional[str] = None) -> tuple[str, Any, Any]:
        headers = {"Content-Type": "application/octet-stream", "X-API-Key": self.api_key}
        idem = stamp_idempotency_key(wire)
        if idem:
            headers["Idempotency-Key"] = idem
        if reference:
            headers["Vernot-Reference"] = reference
        try:
            status, raw = self._post_api("/v1/stamp", headers, wire, self.timeout_s)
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
            return "retry", _retry_reason(status, body), None
        if 200 <= status < 300 and not body:
            # A success we can't read (cut short, or a proxy's own page): the stamp may have landed. The retry gets its receipt.
            return "retry", f"http {status}, unreadable answer", None
        self._last_next = str(body.get("next") or "")
        return "refused", str(body.get("reject_reason") or body.get("error") or f"http {status}"), status


def queue_stamp(stamper: Any, wire: bytes, **kw: Any) -> Callable[[], StampOutcome]:
    """A function that waits for one stamp and returns its outcome. A background Stamper has the stamp in its
    queue when this returns; an inline one sends it when the function is called."""
    if getattr(stamper, "mode", "") == "background" and hasattr(stamper, "submit"):
        return stamper.submit(wire, **kw).result
    return lambda: stamper.stamp(wire, **kw)


_IDEM_OK = re.compile(r"^[\x21-\x7e]{1,255}$")


def stamp_idempotency_key(body: bytes) -> Optional[str]:
    """The Idempotency-Key for the bytes about to be sent, the same on every retry, so a stamp
    retried or signed again after a crash is billed once. A blind request: hex of mu, which is
    fixed for a message and key. A full NQ2 or NQ3 wire: "<message id>.<signer key id>". Other
    formats: None (the service then dedupes on the wire's hash alone)."""
    if len(body) == BLIND_REQUEST_SIZE and body[0] == BLIND_REQUEST:
        return body[2 + KEY_ID_SIZE:2 + KEY_ID_SIZE + MU_SIZE].hex()
    if not body or body[0] not in (0x11, 0x12) or len(body) < 4 + 2 * KEY_ID_SIZE + SIG_SIZE:
        return None
    sig_start = len(body) - SIG_SIZE
    kid_start = sig_start - KEY_ID_SIZE
    try:
        msg = decode_body(body, kid_start - KEY_ID_SIZE)
    except Exception:
        return None
    key = f"{msg['id']}.{body[kid_start:sig_start].hex()}"
    return key if _IDEM_OK.match(key) else None


_REFERENCE_OK = re.compile(r"[A-Za-z0-9#][A-Za-z0-9 ._:/#-]{0,63}")


def _reference(x: Optional[str]) -> Optional[str]:
    """The reference to send, or None. A bad one raises here, before anything is sent."""
    ref = x.strip() if isinstance(x, str) else x
    if ref is None or ref == "":
        return None
    if not isinstance(ref, str) or not _REFERENCE_OK.fullmatch(ref):
        raise ValueError("stamp: a reference is 1 to 64 letters, numbers, spaces and . _ : / # -, such as an order number. "
                         "No names or email addresses.")
    return ref


def _wire_bytes(x: "bytes | str | dict") -> bytes:
    if isinstance(x, (bytes, bytearray)):
        return bytes(x)
    w = x.get("wire") if isinstance(x, dict) else x
    if not isinstance(w, str):
        raise TypeError("stamp: pass the envelope, its wire (base64url) or the wire bytes")
    try:
        return base64.urlsafe_b64decode(w + "=" * (-len(w) % 4))
    except ValueError as e:
        raise TypeError("stamp: wire is not base64url") from e


def register_agent_key(api_url: str, api_key: str, identity: Any, agent_id: str,
                       post: Optional[Post] = None, timeout_s: float = 10.0,
                       formats: Optional[list[str]] = None) -> dict:
    """Registers an agent's public key with VERNOT Cloud, so its messages can be stamped (a stamp
    for an unregistered key is refused with key_unknown). Reads the account id the proof must name
    from GET /v1/account/usage, signs the proof of possession (spec 12.2) here and sends only
    the public key and the proof. The API key needs the "keys" permission. ML-DSA-44 keys only.
    To stamp batches or streams, pass formats, for example ["NQ2", "SJ1", "NB", "NS"]: a key keeps the
    formats it was registered with.
    Returns {"status": "registered"|"already_registered"|"failed", "key_id", ...}."""
    from datetime import datetime, timezone
    from . import mldsa44
    from .jcs import jcs
    base = api_url.rstrip("/")
    if identity.alg != "ML-DSA-44":
        raise ValueError("register_agent_key: ML-DSA-44 keys only here; register others with the TypeScript SDK or the dashboard")
    api_key = clean_api_key(api_key)

    def unreachable(e: Exception) -> dict:
        return {"status": "failed", "key_id": identity.key_id, "http_status": 0, "error": f"could not reach {base}: {getattr(e, 'reason', None) or e}",
                "reason": None, "message": None, "next": "Check the connection, then run it again. Registering twice is fine."}

    req = urllib.request.Request(f"{base}/v1/account/usage", headers=with_user_agent({"X-API-Key": api_key}))
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as res:
            status, raw = res.status, res.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
    except OSError as e:
        return unreachable(e)

    def failed(st: int, body: bytes) -> dict:
        try:
            b = json.loads(body) if body else {}
        except ValueError:
            b = {}
        return {"status": "failed", "key_id": identity.key_id, "http_status": st,
                "error": str(b.get("error") or b.get("message") or f"http {st}"), "reason": b.get("reason"),
                "message": b.get("message"), "next": b.get("next")}

    if status != 200:
        return failed(status, raw)
    owner = (json.loads(raw) or {}).get("company_id")
    if not owner:
        return {"status": "failed", "key_id": identity.key_id, "http_status": 0,
                "error": "account id missing from /v1/account/usage (server older than 0.2.0)", "reason": None, "message": None, "next": None}
    issued_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{datetime.now(timezone.utc).microsecond // 1000:03d}Z"
    claim = jcs({"owner": owner, "agent_id": agent_id, "key_id": identity.key_id, "algorithm": "ML-DSA-44", "issued_at": issued_at}).encode()
    sig = mldsa44.sign(claim, identity.secret_key, b"vernot-register-v1")
    body = json.dumps({"public_key_b64": base64.b64encode(identity.public_key).decode(), "algorithm": "ML-DSA-44", "agent_id": agent_id,
                       **({"formats": list(formats)} if formats is not None else {}),
                       "pop": {"issued_at": issued_at, "signature_b64": base64.b64encode(sig).decode()}}).encode()
    try:
        st, raw = (post or _default_post)(f"{base}/v1/keys", {"Content-Type": "application/json", "X-API-Key": api_key}, body, timeout_s)
    except OSError as e:
        return unreachable(e)
    if st == 201:
        return {"status": "registered", "key_id": identity.key_id, "record": json.loads(raw)}
    if st == 409:
        return {"status": "already_registered", "key_id": identity.key_id}
    return failed(st, raw)
