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
import logging
import os
import queue
import random as _random
import re
import threading
import time
import urllib.error
import urllib.request
import weakref
from concurrent.futures import Future
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
from typing import TYPE_CHECKING, Any, Callable, Iterator, Optional, Protocol

from ._http import with_user_agent
from .n import decode_body
from .blind import BLIND_REQUEST, BLIND_REQUEST_SIZE, KEY_ID_SIZE, MU_SIZE, SIG_SIZE, blind_stamp_request

if TYPE_CHECKING:
    from .tool_refused import StopAnswer


@dataclass(frozen=True)
class QueuedStamp:
    id: str  # hex SHA-256 of the bytes sent (the wire, or its blind request)
    wire: str  # base64 wire bytes
    queued_at: float
    attempts: int
    next_attempt_at: float
    last_error: str
    reference: Optional[str] = None  # your own reference for the receipt, such as an order number
    summary: Optional[str] = None  # the agent's signed line for the receipt (vernot/summary.py)


_QUEUED = frozenset(QueuedStamp.__dataclass_fields__)
STAMP_MANY_MAX = 100  # most messages the service takes in one stamp-many request


@dataclass(frozen=True)
class StampManyOutcome:
    """status: stamped | rejected | cap_reached | unavailable. `receipts` holds one {"receipt", "duplicate"?} per message
    when stamped. rejected: nothing was logged or counted; `failures` names the refused messages. cap_reached: not
    enough of the month's receipts left for all the new messages, nothing logged. unavailable: the service failed;
    `stamped` holds the messages already logged (counted); send the same messages again, they come back as duplicates.
    With more than 100 messages, rejected and cap_reached speak of the request that was refused: `stamped` then holds the
    receipts of the requests before it."""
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
    """Keeps pending stamps in a JSON file so a restart keeps them. Processes may share the file: each change is made
    under a lock on `path`.lock. While the file cannot be read or written, changes stay in memory and are written later.
    A damaged file is renamed (`path`.damaged-<time>) and the queue starts empty."""

    def __init__(self, path: str) -> None:
        self.path = path
        self._disk: dict[str, QueuedStamp] = {}  # the file when it was last read
        self._unread = False  # the file is there but cannot be read, so it must not be replaced
        self._held: dict[str, QueuedStamp] = {}  # new or changed stamps a failed save should have written
        self._gone: set[str] = set()  # ids a failed save should have removed
        self._told = self._told_lock = False

    @contextmanager
    def locked(self) -> Iterator[None]:
        """Holds the file for one read and write, against other processes."""
        name = f"{os.path.realpath(self.path)}.lock"
        try:
            try:
                fd = os.open(name, os.O_RDWR | os.O_CREAT, 0o664)
            except PermissionError:  # made by another user: reading it is enough to lock it
                fd = os.open(name, os.O_RDONLY)
        except OSError as e:
            if not self._told_lock and not isinstance(e, FileNotFoundError):  # a missing folder is told by save
                self._told_lock = True
                logging.getLogger("vernot").warning("stamp queue %s: %s cannot be opened (%s), so do not share this queue between processes", self.path, name, e)
            yield
            return
        _lock_fds.add(fd)
        try:
            _lock_file(fd)
            yield
        finally:
            _unlock_file(fd)
            _lock_fds.discard(fd)
            os.close(fd)

    def _warn(self, what: str) -> None:
        if not self._told:
            self._told = True
            logging.getLogger("vernot").warning("stamp queue %s: %s", self.path, what)

    def load(self) -> list[QueuedStamp]:
        items: list[QueuedStamp] = []
        self._unread = False
        try:
            for looks_left in (4, 3, 2, 1, 0):
                try:
                    items = self._read()
                    break
                except (ValueError, TypeError, AttributeError, RecursionError):
                    if not looks_left:
                        raise
                    time.sleep(0.02)  # something may be writing it in place right now: look again
        except FileNotFoundError:
            pass
        except OSError as e:
            self._warn(f"cannot be read ({e}); new stamps are kept in memory until it can")
            self._unread, items = True, list(self._disk.values())
        except (ValueError, TypeError, AttributeError, RecursionError):
            items, aside = [], f"{self.path}.damaged-{time.time_ns()}"
            try:
                os.replace(self.path, aside)
                self._told = False
                self._warn(f"the file was damaged; it is now {aside} and the queue starts empty")
            except OSError:
                pass
        before, self._disk = self._disk, {x.id: x for x in items}
        # A changed stamp that has left the file was finished by another process.
        self._held = {i: x for i, x in self._held.items() if i in self._disk or i not in before}
        return [self._held.get(x.id, x) for x in items if x.id not in self._gone] + [x for i, x in self._held.items() if i not in self._disk]

    def _read(self) -> list[QueuedStamp]:
        with open(self.path, encoding="utf-8") as f:
            items = [QueuedStamp(**{k: v for k, v in x.items() if k in _QUEUED}) for x in json.load(f)]
        for x in items:
            base64.b64decode(x.wire)
            x.next_attempt_at + x.queued_at + x.attempts
        return items

    def save(self, items: list[QueuedStamp]) -> None:
        if not (self._held or self._gone or self._unread) and items and items == list(self._disk.values()):
            return  # nothing changed since the read
        try:
            if not self._unread:
                self._write(items)
        except OSError as e:
            self._warn(f"cannot be written ({e}); stamps are kept in memory until it can")
        else:
            if not self._unread:
                self._disk = {x.id: x for x in items}
                self._held, self._gone, self._told = {}, set(), False
                return
        self._gone = self._disk.keys() - {x.id for x in items}
        self._held = {x.id: x for x in items if self._disk.get(x.id) != x}

    def _write(self, items: list[QueuedStamp]) -> None:
        # Written beside the file and swapped in, so a crash part way keeps the old queue.
        path = os.path.realpath(self.path)
        tmp = f"{path}.{os.getpid()}.tmp"
        try:
            with open(tmp, "w", encoding="utf-8") as f:
                # Empty ones leave no field, so a version from before them still reads the file.
                json.dump([{k: v for k, v in asdict(x).items() if k not in ("reference", "summary") or v} for x in items], f)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise


_lock_fds: "set[int]" = set()  # lock files held now, which a forked child has to let go of


def _unlock_file(fd: int) -> None:
    """Lets go of the lock itself. Closing the file is not enough while a forked child holds a copy of it."""
    try:
        import fcntl
    except ImportError:
        import msvcrt
        try:
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)  # type: ignore[attr-defined]
        except OSError:
            pass
        return
    try:
        fcntl.flock(fd, fcntl.LOCK_UN)
    except OSError:
        pass


def _lock_file(fd: int) -> None:
    """Waits for this process's exclusive lock on fd. A filesystem without locks goes on without one."""
    try:
        import fcntl
    except ImportError:
        import msvcrt  # Windows: waits 10 s at a time, then raises
        os.lseek(fd, 0, os.SEEK_SET)
        for _ in range(3):
            try:
                msvcrt.locking(fd, msvcrt.LK_LOCK, 1)  # type: ignore[attr-defined]
                return
            except OSError:
                pass
        return
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
    except OSError:
        pass


# post(url, headers, body, timeout) -> (status, body bytes); raises OSError on network failure.
Post = Callable[[str, dict, bytes, float], "tuple[int, bytes]"]


_ANSWER_MAX = 32 * 1024 * 1024  # far above the largest real answer, 100 receipts


def _read_answer(res: Any, end: float) -> bytes:
    """The whole answer, or an error once `end` has passed: the socket's own timeout starts again with every byte."""
    got = bytearray()
    while True:
        part = res.read1(65536)
        if not part:
            if getattr(res, "length", None):  # cut short
                raise ConnectionError("the connection was lost halfway through the answer")
            return bytes(got)
        got += part
        if len(got) > _ANSWER_MAX:
            raise ConnectionError("the answer is too large")
        if time.monotonic() > end:
            raise TimeoutError("timed out reading the answer")


def _default_post(url: str, headers: dict, body: bytes, timeout: float) -> tuple[int, bytes]:
    end = time.monotonic() + timeout
    req = urllib.request.Request(url, data=body, headers=with_user_agent(headers), method="POST")
    try:
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                return res.status, _read_answer(res, end)
        except urllib.error.HTTPError as e:
            return e.code, _read_answer(e.fp, end)
    except http.client.HTTPException as e:  # the connection was lost halfway through the answer; not an OSError
        raise ConnectionError(str(e) or type(e).__name__) from e


def _retry_reason(status: int, body: dict) -> str:
    """"http 429: Over 600 requests a minute for this API key. Retry in 12 s." The server's words for a rate limit, when it sent any."""
    said = body.get("message")
    return f"http {status}: {said}" if status == 429 and isinstance(said, str) and said else f"http {status}"


_live: "weakref.WeakSet[Stamper]" = weakref.WeakSet()  # every Stamper: an inline one has locks and a retry thread too


def _reset_after_fork() -> None:
    for fd in list(_lock_fds):
        os.close(fd)
    _lock_fds.clear()
    for s in list(_live):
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


class _Wake:
    """An Event whose set() may interrupt another set() on the same thread, as a signal handler does. wait() uses it up."""

    def __init__(self) -> None:
        self._q: "queue.SimpleQueue[None]" = queue.SimpleQueue()

    def set(self) -> None:
        if self._q.empty():
            self._q.put(None)

    def clear(self) -> None:
        while self.wait(0):
            pass

    def wait(self, timeout: Optional[float] = None) -> bool:
        try:
            self._q.get(timeout=timeout) if timeout != 0 else self._q.get_nowait()
            return True
        except queue.Empty:
            return False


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
        self._no_stop_answer: "dict[str, tuple[float, StopAnswer]]" = {}  # keys Cloud has no answer for, until when agent_stopped() does not ask for them, and what it says meanwhile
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
        # Re-entrant, so a signal handler can use the Stamper whatever it interrupted on the same thread.
        self._lock = threading.RLock()  # the store: held only for a read-modify-write, never across a network call
        self._flush_lock = threading.RLock()  # one flush at a time
        self._in_store = False  # this thread, further up, has the store open; guarded by _lock
        self._last_next = ""
        self._timer: Optional[threading.Event] = None
        self._counts = {"stamped": 0, "dropped": 0}
        # Whether the tool calls recorded so far wait for Cloud's word on Stop. None until the first; one that does not wait settles it.
        self._holds: Optional[bool] = None
        self._count_lock = threading.RLock()  # caller and worker thread both count
        self._closed = False
        self._wake = _Wake()
        self._exiting = False  # the exit hook has run, or is running
        self._exit_down = False  # the service turned a stamp away during exit: later ones only queue
        self._forked = False  # copied by a fork, and no stamp made since
        self._flusher: Optional[int] = None  # the thread a run is on, while there is one
        self._landed: "set[str]" = set()  # sent again only to add their reference: the receipt was counted the first time
        self._skipped: "set[str]" = set()  # not tried by the last run, because the service turned an earlier stamp away
        self._worker: Optional[threading.Thread] = None
        self._waiting: "dict[str, list[Future[StampOutcome]]]" = {}  # submit() futures by stamp id; guarded by _lock
        self._wires: "dict[str, tuple[bytes, Optional[str]]]" = {}  # what each of them sent, with its reference
        _live.add(self)
        if mode == "background":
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

    def agent_stopped(self, key_id: str, sure: bool = False) -> "StopAnswer":
        """Whether someone stopped the agent with this signing key in the VERNOT Cloud dashboard. No receipt is made, so the
        answer comes at once. None: no answer. "unknown": this Cloud, or a proxy before it, does not know the question.
        sure: always asks, and once more after a passing error."""
        until, says = self._no_stop_answer.get(key_id, (0.0, None))
        if not sure and self._now() < until:
            return says
        for last in ((False, True) if sure else (True,)):
            status, raw = 0, b""
            try:
                # Never the second address: its accounts can be minutes old, and a slow answer here says nothing about receipts.
                status, raw = self._post_api("/api/vernot/agent/stopped", {"Content-Type": "application/json", "X-API-Key": self.api_key},
                                             json.dumps({"key": key_id}).encode(), 6.0, [self.api_url])
            except OSError:
                pass
            try:
                body = json.loads(raw)
            except ValueError:
                body = None
            body = body if isinstance(body, dict) else {}
            if status == 200 and isinstance(body.get("stopped"), bool):
                self._no_stop_answer.pop(key_id, None)
                return body["stopped"]
            if 400 <= status < 500 and status != 429:
                says = "unknown" if status in (404, 405) and body.get("error") != "key_unknown" else None
                self._no_stop_answer[key_id] = (self._now() + 60.0, says)
                return says
            if not last:
                time.sleep(0.5)
        return None

    def stamp(self, wire: "bytes | str | dict", blind: Optional[bool] = None, signer_public_key: Optional[bytes] = None,
              reference: Optional[str] = None, summary: Optional[str] = None) -> StampOutcome:
        """Stamps now, or queues and returns "pending" when the service is unreachable. A queued stamp is
        retried on a background thread while the process runs; call close() before it exits.
        wire is the signed wire bytes, an envelope's base64url "wire" string, or the envelope dict.
        blind and signer_public_key override the Stamper's settings for this call.
        reference is your own reference for this receipt, such as an order number, so you can find it in the
        dashboard: 1 to 64 letters, numbers, spaces and . _ : / # -. It is kept beside the receipt, never in it.
        Do not send names or other personal data.
        summary is a signed line for the receipt, made by Trail from its summary option."""
        reference = _reference(reference)
        wire = self._to_send(wire, blind, signer_public_key)
        wid = hashlib.sha256(wire).hexdigest()
        if self.mode == "background":
            return self._queue(wid, wire, reference=reference, summary=summary)
        kind, a, b = self._send(wire, reference, summary)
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
        out = self._enqueue(wid, wire, a, self._delay(1), 1, reference=reference, summary=summary)
        if out.status == "queue_full":
            self._drop(wid, "queue_full")
        elif not self._closed:
            self._start_retries()
        return out

    def submit(self, wire: "bytes | str | dict", blind: Optional[bool] = None, signer_public_key: Optional[bytes] = None,
               reference: Optional[str] = None, summary: Optional[str] = None) -> "Future[StampOutcome]":
        """As stamp(), but in background mode the Future resolves after the queued stamp's first attempt: "stamped"
        with its receipt, refused, or "pending" when the service cannot be reached (the queue keeps trying). The
        stamp is queued before this returns, so close() still sends it."""
        done: "Future[StampOutcome]" = Future()
        if self.mode != "background":
            done.set_result(self.stamp(wire, blind=blind, signer_public_key=signer_public_key, reference=reference, summary=summary))
            return done
        reference = _reference(reference)
        wire = self._to_send(wire, blind, signer_public_key)
        wid = hashlib.sha256(wire).hexdigest()
        down = self._last_run_down
        out = self._queue(wid, wire, done, reference, summary)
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

    def _queue(self, wid: str, wire: bytes, waiter: "Optional[Future[StampOutcome]]" = None, reference: Optional[str] = None,
               summary: Optional[str] = None) -> StampOutcome:
        """Background mode: queues the stamp and wakes the worker."""
        self._forked = False
        if self._closed:
            self._drop(wid, "stamper_closed")
            return StampOutcome("queue_full", id=wid)
        out = self._enqueue(wid, wire, "queued", 0.0, 0, waiter, reference, summary)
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
        self._lock, self._flush_lock, self._count_lock, self._in_store = threading.RLock(), threading.RLock(), threading.RLock(), False
        self._wake, self._worker, self._waiting = _Wake(), None, {}
        self._wires, self._timer = {}, None
        self._flusher, self._last_run_down, self._skipped, self._forked = None, False, set(), True

    @contextmanager
    def _store_lock(self) -> Iterator[None]:
        """For one read and write of the store: against this process's threads, and other processes when the store can."""
        locked = getattr(self.store, "locked", None)
        with self._lock:
            if locked is None or self._in_store:
                yield
                return
            self._in_store = True
            try:
                with locked():
                    yield
            finally:
                self._in_store = False

    def _wait(self, it: QueuedStamp) -> float:
        """Seconds until this stamp is due. A wait longer than any we set means the clock was put back: due now."""
        wait = it.next_attempt_at - self._now()
        return 0.0 if wait > max(self.max_delay_s, self.base_delay_s) else wait

    def _settle(self, wid: str, out: StampOutcome) -> None:
        with self._lock:
            waiting = self._waiting.pop(wid, [])
            self._wires.pop(wid, None)
        for f in waiting:
            f.set_result(out)

    def _settle_all(self, reason: str) -> None:
        with self._lock:
            ids = list(self._waiting)
        for wid in ids:
            self._settle(wid, StampOutcome("pending", id=wid, reason=reason))

    def stats(self) -> dict[str, int]:
        """Receipts received, stamps dropped (never to get a receipt) and stamps still queued."""
        with self._store_lock():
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
            left = self._flush(force=True, least_tried_first=True)  # one message that always fails cannot hold back the rest
        self._settle_all("stamper_closed")
        if self.mode == "background":
            atexit.unregister(self._at_exit)
        return left

    def _enqueue(self, wid: str, wire: bytes, reason: str, wait: float, attempts: int,
                 waiter: "Optional[Future[StampOutcome]]" = None, reference: Optional[str] = None,
                 summary: Optional[str] = None) -> StampOutcome:
        with self._store_lock():
            items = self.store.load()
            if any(x.id == wid for x in items):
                if reference and any(x.id == wid and not x.reference for x in items):
                    self.store.save([replace(x, reference=reference) if x.id == wid else x for x in items])
                self._add_waiter(wid, wire, reference, waiter)
                return StampOutcome("pending", id=wid, reason=reason)
            if len(items) >= self.max_queue:
                return StampOutcome("queue_full", id=wid)
            t = self._now()
            items.append(QueuedStamp(wid, base64.b64encode(wire).decode(), t, attempts, t + wait, reason, reference, summary))
            self.store.save(items)
            # Added under the queue's lock, so the run that sends this stamp always finds the waiter.
            self._add_waiter(wid, wire, reference, waiter)
        return StampOutcome("pending", id=wid, reason=reason)

    def _add_waiter(self, wid: str, wire: bytes, reference: Optional[str], waiter: "Optional[Future[StampOutcome]]") -> None:
        if waiter is not None:
            self._waiting.setdefault(wid, []).append(waiter)
            self._wires[wid] = (wire, reference or self._wires.get(wid, (b"", None))[1])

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
                with self._store_lock():
                    items = self.store.load()
            except Exception:  # the store failed: try again later
                self._wake.wait(self.max_delay_s)
                continue
            if not items:
                self._wake.wait()
                continue
            wait = min(self._wait(x) for x in items)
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
            if r.status != "stamped":  # what the requests before this one logged is counted: hand over its receipts
                return replace(r, stamped=[{"index": k, "receipt": x.get("receipt")} for k, x in enumerate(receipts)]) if receipts else r
            receipts.extend(r.receipts or [])
            month = r.stamps_this_month
        return StampManyOutcome("stamped", receipts=receipts, stamps_this_month=month)

    def note_call(self, held: bool) -> None:
        """A Trail says so before it signs each call, so the dashboard never shows "Stop works" for calls that are only recorded."""
        self._holds = held and self._holds is not False

    def _post_api(self, path: str, headers: dict, body: bytes, timeout: float, only: "Optional[list[str]]" = None) -> "tuple[int, bytes]":
        """POST to the API, then to the fallback address if the first did not answer (network error, timeout, 502/503/504).

        A 4xx, 402 or 429 is the account's answer and is final. When both fail the first failure is what the caller sees.
        A fallback that answered after the first failed stays first for fallback_sticky_s. `only`: these addresses instead.
        """
        if self._holds is not None:
            headers = with_user_agent(headers, " stop" if self._holds else " records")
        primary, fallback = self.api_url, self.fallback_url
        bases = only or [primary]
        if fallback and not only:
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
        if status in (408, 425, 429) or status >= 500:
            items = [{"index": x["index"] + offset, "receipt": x.get("receipt")} for x in data.get("stamped_items") or []]
            return StampManyOutcome("unavailable", reason=_retry_reason(status, data), http_status=status, stamped=items)
        if 200 <= status < 300 and not data:
            return StampManyOutcome("unavailable", reason=f"http {status}, unreadable answer", http_status=status, stamped=[])
        failures = [{"index": x["index"] + offset, "code": x["code"]} for x in data.get("failures") or []]
        return StampManyOutcome("rejected", reason=str(data.get("reject_reason") or data.get("error") or f"http {status}"),
                                http_status=status, failures=failures)

    def pending(self) -> list[QueuedStamp]:
        """Stamps still waiting, oldest first."""
        with self._store_lock():
            return self._oldest_first()

    def _oldest_first(self) -> list[QueuedStamp]:  # under the queue's lock
        return sorted(self.store.load(), key=lambda x: x.queued_at)

    _last_run_down = False

    def flush(self, force: bool = False) -> int:
        """Retries every due stamp once. Returns how many are still pending. Called from inside a run (a callback, or a
        signal handler that interrupted one), it sends nothing: that run holds the queue."""
        return self._flush(force)

    def _flush(self, force: bool, least_tried_first: bool = False) -> int:
        if self._flusher == threading.get_ident():
            return len(self.pending())
        try:
            return self._run_flush(force, least_tried_first=least_tried_first)
        except Exception as e:
            self._settle_all(f"flush failed: {e}")
            raise

    def _run_flush(self, force: bool = False, untried_only: bool = False, least_tried_first: bool = False) -> int:
        # A signal handler that interrupted a change to the queue cannot wait for the run of another thread: that run waits for it.
        if not self._flush_lock.acquire(blocking=not self._lock._is_owned()):  # type: ignore[attr-defined]
            return len(self.pending())
        try:
            self._flusher = threading.get_ident()
            return self._run_locked(force, untried_only, least_tried_first)
        finally:
            self._flusher = None
            self._flush_lock.release()

    def _run_locked(self, force: bool, untried_only: bool, least_tried_first: bool) -> int:
        with self._store_lock():
            items = self._oldest_first()
        if least_tried_first:
            items.sort(key=lambda x: x.attempts)
        if untried_only and not any(x.attempts == 0 and x.id not in self._skipped for x in items):
            return 0
        tried: dict[str, QueuedStamp] = {}  # sent without an answer, with their next attempt
        done: set[str] = set()  # answered for good
        sent: dict[str, QueuedStamp] = {}
        down = False
        for it in items:
            # After one unreachable answer in this run, keep the rest without calling again.
            if down or (not force and self._wait(it) > 0):
                self._settle(it.id, StampOutcome("pending", id=it.id, reason=it.last_error))
                continue
            kind, a, b = self._send(base64.b64decode(it.wire), it.reference, it.summary)
            if kind == "ok":
                self._settle(it.id, StampOutcome("stamped", receipt=a, stamps_this_month=b))
                if it.id in self._landed:  # its receipt was counted already, this only added the reference
                    self._landed.discard(it.id)
                    done.add(it.id)
                    continue
                try:
                    if self.on_receipt:
                        self.on_receipt(it.id, a)
                    self._bump("stamped")
                    sent[it.id] = it
                    done.add(it.id)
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
                done.add(it.id)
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
                done.add(it.id)
                continue
            else:
                down = True
            n = it.attempts + 1
            tried[it.id] = replace(it, attempts=n, next_attempt_at=self._now() + self._delay(n), last_error=a)
            if down:
                self._last_run_down = True
                self._settle_all(a)
        self._last_run_down = down
        # Only this run's own results change: stamps queued meanwhile stay, and those another process finished stay gone.
        with self._store_lock():
            left: list[QueuedStamp] = []
            for x in self.store.load():
                if x.id in tried:
                    left.append(replace(tried[x.id], reference=x.reference or tried[x.id].reference))
                elif x.id not in done:
                    left.append(x)
                elif x.reference and x.id in sent and not sent[x.id].reference:
                    # A reference given while its message was on its way: sent again to add it.
                    left.append(replace(x, attempts=0, next_attempt_at=self._now()))
                    self._landed.add(x.id)
            self.store.save(left)
            self._skipped = {x.id for x in left if x.attempts == 0} if down else set()
            ids = {x.id for x in left}
            again = [w for w in self._waiting if w not in ids]
            resend = {w: self._wires[w] for w in again}
        # Another process sent them, or they came in while this run was finishing them. They are in the log already, so
        # sending them again only fetches the receipt, unbilled. A refused one is refused again, which says why.
        for wid in again:
            kind, a, b = ("retry", "", None) if down else self._send(*resend[wid])
            down = down or kind == "retry"
            if kind == "ok":
                out = StampOutcome("stamped", receipt=a, stamps_this_month=b)
            elif kind == "cap":
                out = StampOutcome("cap_reached", reason=a or "")
            elif kind == "refused" and b != 401:  # a 401 is about this key, not the stamp
                out = StampOutcome("rejected", reason=a, http_status=b, next=self._last_next)
            else:
                out = StampOutcome("pending", id=wid, reason="already_sent")
            self._settle(wid, out)
        return len(left)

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

    def _send(self, wire: bytes, reference: Optional[str] = None, summary: Optional[str] = None) -> tuple[str, Any, Any]:
        r = self._send_once(wire, reference, summary)
        # Only answers that come after the key check: a proxy or a wrong address can say 403 or 404 to any key.
        if r[0] in ("ok", "cap") or (r[0] == "refused" and r[2] == 422):
            self._key_worked, self._key_refusal_told = True, False
        return r

    def _send_once(self, wire: bytes, reference: Optional[str] = None, summary: Optional[str] = None) -> tuple[str, Any, Any]:
        headers = {"Content-Type": "application/octet-stream", "X-API-Key": self.api_key}
        idem = stamp_idempotency_key(wire)
        if idem:
            headers["Idempotency-Key"] = idem
        if reference:
            headers["Vernot-Reference"] = reference
        if summary:
            headers["Vernot-Summary"] = summary
        try:
            status, raw = self._post_api("/v1/stamp", headers, wire, self.timeout_s)
        except TimeoutError:
            return "retry", "timeout", None
        except OSError as e:
            return "retry", f"network: {e}", None
        try:
            body = json.loads(raw) if raw else None
        except (ValueError, RecursionError):
            body = None
        body = body if isinstance(body, dict) else {}
        if 200 <= status < 300 and body.get("stamped") is True:
            return "ok", body.get("receipt"), body.get("stamps_this_month")
        if status == 402:
            return "cap", body.get("message"), None
        if status in (408, 425, 429) or status >= 500:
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
