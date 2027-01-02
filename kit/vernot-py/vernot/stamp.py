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
import urllib.parse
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

_log = logging.getLogger("vernot")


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


@dataclass
class ConnectionState:
    """Whether the service answers. "down": the last stamp call got no answer at all, because it timed out or the network failed."""
    state: str  # "up" | "down"
    host: str  # the address that was called
    reason: str = ""  # down: "timeout" or "network: ..."
    since: float = 0.0  # down: when the first unanswered call began
    down_s: float = 0.0  # up, from on_connection: how long there was no answer


_LATE_S = 5  # a receipt this many seconds late or more is reported as late
# After a call without an answer, stamp() queues at once for this long and leaves trying to the queue, so an outage costs
# the agent one timeout and not one per stamp.
_QUIET_S = 30.0
# A store that could not be read is looked at again after this long.
_UNREAD_S = 15.0


_NOT_OURS = ", not an answer from VERNOT"  # ends the reason when something in between answered


def _way_in(reason: Any, status: Any) -> bool:
    """A refusal about the API key, or from something in between: not about this stamp."""
    return status == 401 or (isinstance(reason, str) and reason.endswith(_NOT_OURS))


def _late_reason(error: str) -> str:
    """The kind of trouble behind a stamp's last error, in one word for the Vernot-Late header."""
    if error == "timeout" or error == "queued":
        return "timeout" if error == "timeout" else "queue"
    if error.startswith("network") or error.endswith(_NOT_OURS):
        return "network"
    if error.startswith("http 429"):
        return "rate"
    return "server" if error.startswith("http ") else "key"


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
    A damaged file is renamed (`path`.damaged-<time>) and the queue starts empty.

    What it writes: what is sent for the stamp. By default that is the blind request (key id, a 64-byte digest and the
    signature), never the message. With blind=False it is the signed message itself. Beside it: your reference and
    summary, if you gave one, and the times. Never the API key. A new file is open to you
    and, if your umask allows it, to your group. Use one file per account, because a waiting stamp is sent with the API key of the Stamper that finds it."""

    durable = True  # stamp() saves each stamp before it calls the service, and a new Stamper sends what is left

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
            x.last_error.startswith("")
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
            try:
                mode = os.stat(path).st_mode & 0o777
            except OSError:
                mode = 0o660  # less the umask: a shared group keeps working, others are kept out
            if os.path.exists(tmp):
                os.unlink(tmp)
            with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode), "w", encoding="utf-8") as f:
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
                 on_key_refused: Optional[Callable[[str], None]] = None,
                 on_connection: Optional[Callable[[ConnectionState], None]] = None) -> None:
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
        # Called once when stamp calls stop getting any answer, and once when they are answered again. The stamps wait in
        # the queue meanwhile. Default: a warning each time on the "vernot" logger. Your own function replaces it.
        self.on_connection = on_connection
        self._outage: "Optional[tuple[float, str]]" = None  # while stamp calls get no answer: since when, and why
        self._last_none = 0.0  # the last one that cost time: after a call that failed at once, the next stamp() may ask for itself
        self._last_answer = 0.0
        self._owed = False  # the service answers again, but has not taken a stamp yet: it may still be starting up (503)
        self._resend = False  # it has: the next run sends every stamp, due or not
        self._last_wait = "queued"  # why the last stamp call had to be put off, for stamps that waited behind it
        self._calling: "set[str]" = set()  # saved, and on their first call now: a queue run leaves them alone
        # Waiting stamps this Stamper queued itself. Others in a store on disk are another process's, or left by an earlier one.
        self._mine: "set[str]" = set()
        self._answered: "set[str]" = set()  # answered by stamp() itself since the current queue run took its list
        self._drops_told: "set[str]" = set()
        self._durable = bool(getattr(self.store, "durable", False))
        self._key_worked = False  # the service has accepted this API key since the Stamper was made
        self._key_refusal_told = False
        # Re-entrant, so a signal handler can use the Stamper whatever it interrupted on the same thread.
        self._lock = threading.RLock()  # the store: held only for a read-modify-write, never across a network call
        self._flush_lock = threading.RLock()  # one flush at a time
        self._in_store = False  # this thread, further up, has the store open; guarded by _lock
        self._said = threading.local()  # what to do about a refusal, from the service: one per thread, as they send at the same time
        self._timer: Optional[threading.Event] = None
        self._counts = {"stamped": 0, "dropped": 0}
        # Whether the tool calls recorded so far wait for Cloud's word on Stop. None until the first; one that does not wait settles it.
        self._holds: Optional[bool] = None
        self._count_lock = threading.RLock()  # caller and worker thread both count
        # Who is told of a receipt nobody waited for, and those that came before anyone asked: a new Stamper sends what a saved queue holds at once.
        self._late_to: dict[str, Callable[[str, Any], None]] = {}
        self._late: list[tuple[str, Any]] = []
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
        if self._durable:
            try:
                with self._store_lock():
                    left = bool(self.store.load()) or self._unread
            except Exception:  # the worker looks again
                left = True
            if left:  # by the last process, or not readable yet
                self._start_retries()

    @property
    def _last_next(self) -> str:
        return getattr(self._said, "next", "")

    @property
    def _unread(self) -> bool:
        return bool(getattr(self.store, "_unread", False))

    @property
    def connection(self) -> ConnectionState:
        """Whether the last stamp call got an answer."""
        host, out = urllib.parse.urlsplit(self.api_url).netloc, self._outage
        return ConnectionState("down", host, out[1], out[0]) if out else ConnectionState("up", host)

    def _note_answer(self, none: Optional[str], began: float) -> None:
        """Notes whether a stamp call was answered, and tells the app when that changes. began: when the call started."""
        with self._count_lock:
            if none is not None and began < self._last_answer <= self._now():  # later than now: the clock was put back
                return  # a call that began before the latest answer says nothing about now
            if none is None:
                self._last_answer = self._now()
            elif none == "timeout" or self._now() - began >= 1.0:
                self._last_none = self._now()
            was = self._outage
            if (was is not None) == (none is not None):
                return
            self._outage = None if none is None else (began, none)
            self._owed, self._resend = none is None, False
            c = self.connection
            if was:
                c.down_s = self._now() - was[0]
        try:
            if self.on_connection:
                self.on_connection(c)
            elif self._exiting:
                pass  # nothing is sent again after this
            elif was:
                _log.warning("%s answers again after %d s. Sending the stamps that waited.", c.host, max(1, round(c.down_s)))
            else:
                _log.warning("no answer from %s (%s). Signing still works. Stamps wait %s and are sent again.%s", c.host, c.reason,
                             "on disk" if self._durable else "in memory",
                             "" if self._durable else " A restart now would lose them: see JsonFileStampStore to keep them on disk.")
        except Exception:
            pass  # the caller's error must not stop the queue

    def _lateness(self, it: QueuedStamp) -> Optional[str]:
        """"<seconds>;<why>" for a stamp that waited in the queue, or None when it is on time."""
        s, error = int(self._now() - it.queued_at), str(it.last_error)
        # Sent again only for its reference or for the app's own callback: the receipt itself was on time.
        if s < _LATE_S or it.id in self._landed or error.startswith("on_receipt"):
            return None
        return f"{s};{_late_reason(self._last_wait if error == 'queued' else error)}"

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
              reference: Optional[str] = None, summary: Optional[str] = None, even_if_down: bool = False) -> StampOutcome:
        """Stamps now, or queues and returns "pending" when the service is unreachable. A queued stamp is
        retried on a background thread while the process runs; call close() before it exits.
        wire is the signed wire bytes, an envelope's base64url "wire" string, or the envelope dict.
        blind and signer_public_key override the Stamper's settings for this call.
        reference is your own reference for this receipt, such as an order number, so you can find it in the
        dashboard: 1 to 64 letters, numbers, spaces and . _ : / # -. It is kept beside the receipt, never in it.
        Do not send names or other personal data.
        summary is a signed line for the receipt, made by Trail from its summary option.
        even_if_down calls the service even while it does not answer, for when your agent cannot go on without the
        receipt: each call can then take timeout_s."""
        reference = _reference(reference)
        wire = self._to_send(wire, blind, signer_public_key)
        wid = hashlib.sha256(wire).hexdigest()
        if self.mode == "background":
            return self._queue(wid, wire, reference=reference, summary=summary)
        began, out_now = self._now(), self._outage
        if out_now and not even_if_down and not self._closed and 0 <= began - self._last_none < _QUIET_S:
            return self._put_off(wid, wire, out_now[1], reference, summary, began)
        # On disk first, so a process that dies during the call loses nothing. It is due again only after the call must have ended.
        saved = self._durable and wid not in self._calling
        if saved:
            self._calling.add(wid)
        prior: Optional[QueuedStamp] = None
        try:
            if saved:
                try:
                    with self._store_lock():
                        prior = next((x for x in self.store.load() if x.id == wid), None)
                        self._enqueue(wid, wire, "queued", self._first_call_s(), 1, reference=reference, summary=summary, began=began)
                except Exception:
                    pass  # it must not stop a stamp the service can take. Without an answer _put_off tries it again, and raises
            # It may be waiting already, with a reference of its own: the first one given counts, as in the queue.
            ref = (prior and prior.reference) or reference
            kind, a, b = self._send(wire, ref, (prior and prior.summary) or summary)
            if kind == "retry" or (kind == "refused" and _way_in(a, b) and (self._key_worked or prior)):
                if kind == "refused":
                    self._tell_key_refused(a)
                return self._put_off(wid, wire, a, reference, summary, began)
            if saved:
                try:
                    with self._store_lock():
                        items = self.store.load()
                        # It waited before this call, or a second caller queued it meanwhile: that one hears of the outcome from the queue.
                        waited = bool(self.on_receipt if kind == "ok" else self.on_rejected) and any(
                            x.id == wid and (prior or x.last_error != "queued") for x in items)
                        # A reference given during the call: sent again to add it.
                        more = [replace(x, attempts=0, next_attempt_at=self._now()) for x in items if x.id == wid and (waited or (x.reference and not ref and kind == "ok"))]
                        self.store.save([x for x in items if x.id != wid] + more)
                        self._landed.discard(wid)
                        if more and not waited:
                            self._landed.add(wid)
                        elif not more:
                            self._mine.discard(wid)
                            if self._flusher is not None:
                                self._answered.add(wid)
                    # After a fork no worker looks after the others that wait.
                    if (more or (len(items) > 1 and not (self._worker and self._worker.is_alive()))) and not self._closed:
                        self._start_retries()
                except Exception:
                    if self._flusher is not None:
                        self._answered.add(wid)
                    # it must not cost the caller the answer; what stays in the store is sent again later, unbilled
        finally:
            if saved:
                self._calling.discard(wid)
        if kind == "ok":
            self._bump("stamped")
            return StampOutcome("stamped", receipt=a, stamps_this_month=b)
        if kind == "refused":
            self._drop(wid, a)
            return StampOutcome("rejected", reason=a, http_status=b, next=self._last_next)
        self._drop(wid, "monthly_cap_reached")
        return StampOutcome("cap_reached", reason=a or "")

    def _put_off(self, wid: str, wire: bytes, reason: str, reference: Optional[str], summary: Optional[str], began: float) -> StampOutcome:
        """stamp() without an answer: queued, and tried again on its own."""
        self._landed.discard(wid)  # this caller hears of the receipt from the queue
        out = self._enqueue(wid, wire, reason, self._delay(1), 1, reference=reference, summary=summary, began=began)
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
        self._calling, self._answered = set(), set()  # the parent's calls end in the parent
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
        return 0.0 if wait > max(self.max_delay_s, self.base_delay_s, self._first_call_s()) else wait

    def _first_call_s(self) -> float:
        """By then a stamp's first call must have ended."""
        return self.timeout_s * 2 + 5.0

    def _settle(self, wid: str, out: StampOutcome) -> bool:
        """True if a caller waited for it."""
        with self._lock:
            waiting = self._waiting.pop(wid, [])
            self._wires.pop(wid, None)
        for f in waiting:
            f.set_result(out)
        return bool(waiting)

    def tell_late(self, name: str, fn: Callable[[str, Any], None]) -> None:
        """Calls fn(stamp id, receipt) for each receipt that came after its caller stopped waiting, once per `name`. A Trail
        with a file keeps them beside it. An error from fn leaves the stamp queued: sent again, it returns the same receipt."""
        with self._count_lock:
            self._late_to[name] = fn
            early, self._late = self._late, []
        for wid, receipt in early:
            try:
                fn(wid, receipt)
            except Exception as e:
                logging.getLogger("vernot").warning("a receipt that came late could not be kept: %s", e)

    def _tell_late(self, wid: str, receipt: Any) -> None:
        with self._count_lock:
            to = list(self._late_to.values())
            if not to:
                self._late = [*self._late[-9_999:], (wid, receipt)]
        for fn in to:
            fn(wid, receipt)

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
                 summary: Optional[str] = None, began: Optional[float] = None) -> StampOutcome:
        with self._store_lock():
            items, t = self.store.load(), self._now()
            if any(x.id == wid for x in items):
                if wid in self._calling:  # saved before its first call, which brought no answer
                    items = [replace(x, attempts=attempts, next_attempt_at=t + wait, last_error=reason) if x.id == wid else x for x in items]
                    self.store.save(items)
                if reference and any(x.id == wid and not x.reference for x in items):
                    self.store.save([replace(x, reference=reference) if x.id == wid else x for x in items])
                self._add_waiter(wid, wire, reference, waiter)
                return StampOutcome("pending", id=wid, reason=reason)
            if len(items) >= self.max_queue:
                return StampOutcome("queue_full", id=wid)
            items.append(QueuedStamp(wid, base64.b64encode(wire).decode(), t if began is None else began, attempts, t + wait, reason, reference, summary))
            self.store.save(items)
            self._mine.add(wid)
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

    def _drop(self, wid: str, reason: str, late: bool = False) -> None:
        """late: stamp() has returned already, so without a callback nobody would hear of it. Said once per reason."""
        self._bump("dropped")
        if late and not self.on_error and not self.on_rejected and reason not in self._drops_told:
            self._drops_told.add(reason)
            _log.warning("a queued stamp will not get a receipt (%s). Its signature is still valid. Set on_error to handle each one.", reason)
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
                self._wake.wait(min(_UNREAD_S, self.max_delay_s) if self._unread else None)
                continue
            # One on its first call is looked at again a second later at the soonest, in case that call never ends.
            wait = min(max(self._wait(x), 1.0 if x.id in self._calling else 0.0) for x in items)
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
        # Back during this run: the stamps it has passed already go in the next one.
        everything, self._resend = force or self._resend, False
        with self._store_lock():
            self._answered.clear()
            items = self._oldest_first()
        if least_tried_first:
            items.sort(key=lambda x: x.attempts)
        if untried_only and not any(x.attempts == 0 and x.id not in self._skipped for x in items):
            return 0
        tried: dict[str, QueuedStamp] = {}  # sent without an answer, with their next attempt
        done: set[str] = set()  # answered for good
        sent: dict[str, QueuedStamp] = {}
        down = False
        for i, it in enumerate(items):
            if it.id in self._calling or it.id in self._answered:
                continue
            # After one unreachable answer in this run, keep the rest without calling again.
            if down or (not everything and not self._resend and self._wait(it) > 0):
                self._settle(it.id, StampOutcome("pending", id=it.id, reason=it.last_error))
                continue
            kind, a, b = self._send(base64.b64decode(it.wire), it.reference, it.summary, self._lateness(it),
                                    f"{len(items) - i - 1};{'disk' if self._durable else 'memory'}")
            if kind == "ok":
                heard = self._settle(it.id, StampOutcome("stamped", receipt=a, stamps_this_month=b))
                if it.id in self._landed:  # its receipt was counted already, this only added the reference
                    self._landed.discard(it.id)
                    done.add(it.id)
                    sent[it.id] = it  # a reference given since then is found below
                    continue
                try:
                    if not heard:
                        self._tell_late(it.id, a)
                    if self.on_receipt:
                        self.on_receipt(it.id, a)
                    self._bump("stamped")
                    sent[it.id] = it
                    done.add(it.id)
                    continue
                except Exception as e:
                    # The receipt was not taken, so the stamp stays queued: sending it again returns the same receipt, unbilled.
                    a = f"on_receipt: {e}"
            elif kind == "refused" and _way_in(a, b) and (self._key_worked or it.attempts > 0 or (self._durable and it.id not in self._mine)):
                # Kept: the key worked before, or this stamp waits out an earlier failure or is another process's.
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
                self._drop(it.id, reason, late=True)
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
            self._mine &= ids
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
            elif kind == "refused" and not _way_in(a, b):  # about this key or the way there, not the stamp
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

    def _send(self, wire: bytes, reference: Optional[str] = None, summary: Optional[str] = None, late: Optional[str] = None,
              behind: Optional[str] = None) -> tuple[str, Any, Any]:
        """`behind`: how many more wait in the queue and where, so the dashboard can say that receipts are missing."""
        r = self._send_once(wire, reference, summary, late, behind)
        if r[0] == "retry":
            self._last_wait = r[1]
        # Only answers that come after the key check: a proxy or a wrong address can say 403 or 404 to any key.
        if r[0] in ("ok", "cap") or (r[0] == "refused" and r[2] == 422):
            self._key_worked, self._key_refusal_told = True, False
            if self._owed:
                self._owed, self._resend = False, True
                if not self._closed and self._worker:
                    self._wake.set()
        return r

    def _send_once(self, wire: bytes, reference: Optional[str] = None, summary: Optional[str] = None, late: Optional[str] = None,
                   behind: Optional[str] = None) -> tuple[str, Any, Any]:
        headers = {"Content-Type": "application/octet-stream", "X-API-Key": self.api_key}
        idem = stamp_idempotency_key(wire)
        if idem:
            headers["Idempotency-Key"] = idem
        if reference:
            headers["Vernot-Reference"] = reference
        if summary:
            headers["Vernot-Summary"] = summary
        if late:
            headers["Vernot-Late"] = late
        if behind:
            headers["Vernot-Waiting"] = behind
        began = self._now()
        try:
            status, raw = self._post_api("/v1/stamp", headers, wire, self.timeout_s)
        except OSError as e:  # urllib wraps a timeout while connecting in a URLError
            why = "timeout" if isinstance(e, TimeoutError) or isinstance(getattr(e, "reason", None), TimeoutError) else f"network: {e}"
            self._note_answer(why, began)
            return "retry", why, None
        try:
            body = json.loads(raw) if raw else None
        except (ValueError, RecursionError):
            body = None
        if isinstance(body, dict):
            self._note_answer(None, began)  # a page from something in between does not mean that the service is back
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
        self._said.next = str(body.get("next") or "")
        # A 403, 404 or 407 page that is not ours comes from something in between (a firewall, a company proxy), and says
        # nothing about the message: treated as a refused key, so a stamp is kept once the service has worked.
        elsewhere = not body and status in (401, 403, 404, 407)
        return "refused", str(body.get("reject_reason") or body.get("error")
                              or f"http {status}{_NOT_OURS if elsewhere else ''}"), status


def queue_stamp(stamper: Any, wire: bytes, even_if_down: bool = False, **kw: Any) -> Callable[[], StampOutcome]:
    """A function that waits for one stamp and returns its outcome. A background Stamper has the stamp in its
    queue when this returns; an inline one sends it when the function is called."""
    if getattr(stamper, "mode", "") == "background" and hasattr(stamper, "submit"):
        return stamper.submit(wire, **kw).result
    if even_if_down and isinstance(stamper, Stamper):
        kw["even_if_down"] = True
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
