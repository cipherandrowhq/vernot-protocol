# SPDX-License-Identifier: Apache-2.0
"""A signed, hash-chained record of what an agent did, for framework drop-ins (LangChain, OpenAI Agents).

Each tool call, tool result, handoff and final answer becomes one VERNOT message signed by the
agent's key. Every message carries the trail id, its sequence number and the SHA-256 of the
previous message's wire, so an edited, dropped or reordered record shows up in verify_trail.
A chain alone cannot show records cut from the END: seal() signs a closing record naming the
record count, and verify_trail(..., require_sealed=True) refuses a trail without it (or pass
head=, the last wire_sha256 you were given). With a Stamper, each wire is also stamped into a
receipt log; verify_trail(..., receipt_resolver=, receipt_logs=) checks those receipts and judges
the key's expiry at the receipt's trusted time, so a stamped trail still verifies after the key
expires.

redactable=True signs salted SHA-256 digests of arguments and outputs instead of the values and
keeps the values beside each record (values, salts). redact_trail drops them, and the copy still
verifies, so a trail can be shared or stamped without its content. Same records as TypeScript.

    trail = Trail(Vernot(me, []), path="trail.jsonl")
    ... the framework drop-in calls trail.call / trail.result / trail.output ...
    report = verify_trail(load_trail("trail.jsonl"), [public_record(me)])
"""
from __future__ import annotations

import asyncio
import errno
import hashlib
import json
import logging
import os
import re
import secrets
import threading
import time
import warnings
import weakref
from concurrent.futures import Future, ThreadPoolExecutor, wait
from dataclasses import dataclass, field
from typing import Any, Callable, Collection, Hashable, Iterable, Literal, Optional, Union

from .bindings import CONTENT_MAX, signed_content
from .jcs import jcs
from .message import VernotError, iso_ms, parse_ts
from .sdk import Vernot, fresh_id
from .spend_limit import SpendLimit
from .stamp import StampOutcome, Stamper, _lock_file, _reference, _unlock_file, queue_stamp
from .summary import clean_summary, sign_summary, stamp_digest
from .tool_refused import AgentStoppedError, StopState, StopUnknownError, StopWait, ToolRefusedError, stop_state
from .approval import approval_hash, parse_approval, verify_approval
from .provenance import check_provenance
from .receipts import TrustedLog, verify_receipt
from .verify import (
    KeyRecord, KeyResolver, ReplayGuard, StaticKeyResolver, VerifyOptions, from_envelope, sha256_hex, verify_envelope,
)

__all__ = ["Trail", "TrailReport", "verify_trail", "load_trail", "jsonable", "redact_trail", "value_digest", "SALTED_DIGEST"]

TRAIL_KEY = "vernot_trail"
SALTED_DIGEST = "sha256-salted-jcs"


def late_trail_id(approval: str) -> str:
    """The trail of an approved call that ran in a later start of the program. The name lets a report find it beside the request."""
    return f"approved_{approval}"


def value_digest(x: Any, salt: str) -> dict[str, str]:
    """The digest a redactable trail signs in place of a value: SHA-256 of the salt (32 hex), ":"
    and the value's JCS form. The salt stays with the value, so a copy without values cannot be
    checked against guesses (an amount, a path)."""
    return {"vernot_digest": SALTED_DIGEST, "sha256": hashlib.sha256(f"{salt}:{jcs(x)}".encode("utf-8")).hexdigest()}


def redact_trail(records: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """A copy of the records with every value and salt removed. It still verifies with verify_trail."""
    return [{k: v for k, v in r.items() if k not in ("values", "salts")} for r in records]
StampMode = Literal["best_effort", "required", "ends"]


def jsonable(x: Any) -> Any:
    """A JSON value for x: framework objects become their dict or text form."""
    for attr in ("model_dump", "dict"):
        f = getattr(x, attr, None)
        if callable(f) and not isinstance(x, type):
            try:
                x = f()
                break
            except Exception:
                pass
    return json.loads(json.dumps(x, default=str, allow_nan=False, ensure_ascii=False))


def _signable(x: Any) -> Any:
    """jsonable, or the value's text when it has no exact JSON form (NaN, an integer beyond 2^53 - 1, a loop). A tool has
    run by the time its output is signed, so its output must never be a reason not to sign."""
    try:
        y = jsonable(x)
        jcs(y)
        return y
    except Exception:
        return safe_text(x)


def _signable_arguments(x: Any) -> dict[str, Any]:
    """The arguments of a call as they are signed. One with no exact JSON form is signed as its text, the others as they are."""
    try:
        y = jsonable(x)
        jcs(y)
        return y if isinstance(y, dict) else {"input": y}
    except Exception:
        pass
    try:
        y = {str(k): _signable(v) for k, v in x.items()}
        jcs(y)
        return y
    except Exception:
        return {"input": safe_text(x)}


def _free_path(path: str) -> str:
    """`path`, or trail~2.jsonl and so on when that file already holds records."""
    stem, ext = os.path.splitext(path)
    p, n = path, 1
    try:
        while trail_saved(p):
            n += 1
            p = f"{stem}~{n}{ext}"
    except OSError:
        pass  # no such folder, or one that can't be listed: writing the file says so
    return p


def safe_text(x: Any) -> str:
    """repr(x), or a note when it has none: nested too deep, or a __repr__ that raises."""
    try:
        return repr(x).encode("utf-8", "backslashreplace").decode()
    except Exception:
        return f"<{type(x).__name__} with no text form>"


def error_text(e: BaseException) -> str:
    """How a tool's own error is recorded: its type and message."""
    try:
        return f"{type(e).__name__}: {e}"
    except Exception:
        return safe_text(e)


def _extra(meta: Optional[dict[str, str]]) -> dict[str, str]:
    """Caller metadata for a record: string values only, never the trail's own keys."""
    if not meta:
        return {}
    bad = [k for k, v in meta.items() if not isinstance(k, str) or not isinstance(v, str) or k in (TRAIL_KEY, "in_reply_to")]
    if bad:
        raise ValueError(f"trail meta: string keys and values only, not {TRAIL_KEY!r} or 'in_reply_to': {bad[:3]}")
    return dict(meta)


@dataclass
class _Answer:
    """What decides whether a call may run: its stamp (`rec` holds the outcome once `done` is) and what Cloud says."""
    done: Optional[Future]
    rec: dict[str, Any]
    asked: Optional[Future] = None


class Trail:
    """Signs and chains an agent's actions. Thread safe: tools that run in parallel are recorded in call order.

    to: who the records are addressed to (an auditor's key_id). Default: the agent's own key_id.
    path: a JSONL file to append records to. Records are also kept in `records`. One file holds one trail: when it already
    has records (the script ran before), they are kept and this trail goes to trail~2.jsonl, then ~3; `path` says which.
    To carry on an earlier trail use Trail.resume. In a forked process a trail starts again as its own, in its own file.
    With a stamper, a signed record is first saved beside it, in <path>.<random>.pending, and moves to the file once its
    stamp is settled. If the program is killed in between, load_trail and resume read both.
    stamper: stamp every record. stamp="best_effort" stamps in the background: a tool call only
    waits to hear whether the agent was stopped (see stop_check); stamp="required" waits, and raises VernotError("stamp_failed") when a record could
    not be stamped, so the framework stops before the tool runs; it needs a stamper. stamp="ends" stamps only the first
    record and the closing record (seal), in the background: the closing record chains to every
    record before it, so two receipts cover the whole trail. Stamps are blind by default; the
    trail gives the Stamper the agent's public key.
    redactable: sign salted digests of arguments and outputs instead of the values (see redact_trail).
    reference: your own reference for this job, such as an order number, sent with each of its receipts so you can find
    them in the dashboard. Kept beside the receipts, never in them. Do not send names or other personal data.
    summary: readable summaries. A function that gets each step ({"kind", "name", "arguments", "output", "isError"}; a
    result carries its call's name and arguments) and returns one short line for its receipt, such as "Paid Northside
    Supply $120 for invoice 1042", or None. The line is signed with the agent's key and LEAVES THIS COMPUTER: VERNOT Cloud
    keeps it only when an owner turned on Readable summaries. Leave out passwords, card numbers and personal details.
    A longer line is cut at 200 characters.
    asked_by: which person or program asked the agent, such as the signed in user's email, or a function that returns it for each call.
    Signed beside each tool call in your own record, and not sent to VERNOT. It is what your program says, so take it from your own sign in.
    limit: a SpendLimit. A call over it is signed, then a refusal is signed as its result, and call() raises
    SpendLimitError, so the framework never runs the tool.
    stop_check: with a stamper, each tool call first asks VERNOT Cloud whether someone pressed Stop for this agent, and waits
    for the answer, 2 seconds at most. If so, call() signs a refusal as the result and raises AgentStoppedError. The receipt
    is made beside the tool and holds nothing up. When Cloud is slow or down, an agent nobody stopped keeps working. It runs
    inside your own program, so it stops an agent that follows its code, not someone who can change that code. In async code use `await trail.acall(...)`: call() never holds up a running event
    loop, so there it can notice a stop one call later.
    block_if_unsure: for risky tools, such as payments: they run only once VERNOT Cloud said that nobody stopped
    the agent. While Cloud is down, slower than 6 seconds or does not say so for any other reason, the call is refused and
    call() raises StopUnknownError. ["pay_invoice"] names the tools, True means every tool. Default: none,
    so your agent keeps working when Cloud can't be reached. Needs a stamper, and holds where stop_check does. For such a tool
    call() does hold up a running event loop, so use acall() there.
    """

    def __init__(self, v: Vernot, to: Optional[str] = None, path: Optional[str] = None,
                 stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort", trail_id: Optional[str] = None,
                 keep: bool = True, redactable: bool = False, reference: Optional[str] = None,
                 summary: Optional[Callable[[dict[str, Any]], Optional[str]]] = None,
                 limit: Optional[SpendLimit] = None, stop_check: bool = True, block_if_unsure: Union[bool, Collection[str]] = False,
                 asked_by: Union[str, Callable[[], Any], None] = None):
        if stamp not in ("best_effort", "required", "ends"):
            raise ValueError("stamp must be 'best_effort', 'required' or 'ends'")
        if stamp == "required" and stamper is None:  # fail closed: "required" promises nothing goes on unstamped
            raise ValueError("stamp='required' needs a stamper")
        if stamper is not None and v.format != "binary":
            raise ValueError("stamping needs the binary format (Vernot(..., format='binary'))")
        self.v, self.to = v, to or v.identity.key_id
        self.stamper, self.stamp_mode = stamper, stamp
        self.path = path
        self._claimed = False  # the file is this trail's own
        self._pick_path()
        if self.path and hasattr(stamper, "tell_late"):
            late = _late_file(self.path)
            stamper.tell_late(late, lambda wid, receipt: _keep_late(late, wid, receipt))  # type: ignore[union-attr]
        self.trail_id = trail_id or fresh_id("trail")
        self.reference = reference
        self.summary = summary
        self._asked_by = asked_by
        self._called: dict[str, dict[str, Any]] = {}  # calls waiting for a result, for the lines of `summary`
        self.keep, self.redactable, self.limit = keep, redactable, limit
        # None without a stamper, or with stop_check=False
        self._stop: Optional[StopState] = stop_state(stamper, v.identity.key_id) if stamper is not None and stop_check else None
        if not isinstance(block_if_unsure, bool) and (isinstance(block_if_unsure, (str, bytes)) or not all(isinstance(x, str) for x in block_if_unsure)):
            raise TypeError("block_if_unsure must be True or a list of tool names")
        if block_if_unsure and self._stop is None:
            raise ValueError("block_if_unsure needs a stamper, and stop_check on")
        self._sure: Union[bool, frozenset[str]] = block_if_unsure if isinstance(block_if_unsure, bool) else frozenset(block_if_unsure)
        self._answers: dict[Hashable, _Answer] = {}  # for each call that waits for the stop check
        self._calls_out: dict[int, _Answer] = {}  # id(rec) -> the stamp of a call just signed, until call() takes it
        self._last: dict[str, Any] = {}  # the newest record
        self._refused: dict[Hashable, dict[str, Any]] = {}  # calls the limit or a stop refused: their result is already signed
        self._take_back: dict[Hashable, Callable[[], None]] = {}  # gives a call's amount back, if it never runs
        self._denied: set[Hashable] = set()  # calls whose amount went back because a person said no
        self.records: list[dict[str, Any]] = []
        self._lock = threading.Lock()
        self._seq = 0
        self._prev = ""
        self._open: dict[Hashable, str] = {}  # framework call key -> signed id of the call
        self._call_wire: dict[str, str] = {}  # signed id of each call -> its wire_sha256
        # Calls another service reported (claude_session_recorder): its id -> [call key, result signed]. Read back by resume().
        self._reported: dict[str, list[Any]] = {}
        self._local_tools: set[str] = set()  # names of the Claude tools this program runs
        self._sealed = False
        # True: a record too large to sign whole is written the way redactable does it, so its values stay in the file
        self.keep_large = False
        self._unsaved = b""  # records a failed write left behind
        self._side = ""  # the .pending file of this writer, once it has one
        self._unsettled: set[int] = set()  # seqs that belong there: signed, and not yet in the trail file
        self._side_unsaved = b""  # what a failed write to it left behind
        self._stale: list[str] = []  # .pending files whose records are all in the trail file, or about to be
        self._resumed_at = 0
        self._ready = False  # the file was made whole after a kill, see _prepare
        self._pool = ThreadPoolExecutor(1, thread_name_prefix="vernot-trail") if stamper and stamp in ("best_effort", "ends") else None
        self._futures: list[Future] = []
        self._settle: dict[int, list[Callable[[dict[str, Any]], None]]] = {}  # id(rec) -> callbacks, while its stamp runs
        _live.add(self)

    def _pick_path(self) -> None:
        if self.path is None:
            return
        free = _free_path(os.fspath(self.path))
        if free != os.fspath(self.path):
            logging.getLogger("vernot").warning("%s already holds a trail, so this one is written to %s", self.path, free)
            self.path = free

    def _after_fork(self) -> None:
        """In a forked child: two processes cannot continue one chain, so the copy starts its own trail. The parent's
        background thread, its waiting records and any lock it held do not exist here."""
        self._lock = threading.Lock()
        if self._pool:
            self._pool = ThreadPoolExecutor(1, thread_name_prefix="vernot-trail")
        self._futures, self._settle, self._unsaved = [], {}, b""
        self.trail_id, self._seq, self._prev = fresh_id("trail"), 0, ""
        self.records, self._sealed, self._claimed = [], False, False
        self._open, self._call_wire, self._refused, self._take_back, self._denied = {}, {}, {}, {}, set()
        self._called, self._answers, self._calls_out, self._last = {}, {}, {}, {}
        self._reported = {}
        # The .pending file is the parent's.
        self._side, self._unsettled, self._side_unsaved, self._stale, self._resumed_at, self._ready = "", set(), b"", [], 0, False

    @property
    def reference(self) -> Optional[str]:
        """Sent with every receipt of this trail from now on. None sends nothing."""
        return self._ref

    @reference.setter
    def reference(self, x: Optional[str]) -> None:
        self._ref = _reference(x)

    @classmethod
    def resume(cls, v: Vernot, source: Union[str, Iterable[dict[str, Any]]], *, verify: bool = True, **kw: Any) -> "Trail":
        """Continues a trail written earlier, by this process or another (a restart, a crash, a hook that runs
        as a short-lived process). `source` is the trail file (the path it was written to; new records are
        appended there) or its records. The chain carries on: same trail id, next sequence number, previous hash.

        Calls with no result yet stay open under their signed id (`trail.open_calls`): record the answer with
        `trail.result(call_id, output)`. Raises VernotError("resume_invalid") if the records do not verify against
        `v`'s trusted keys (verify=False skips the check) and ("trail_sealed") if the trail was sealed.
        One writer at a time: two processes resuming the same trail will fork its chain."""
        path = source if isinstance(source, str) else None
        records = load_trail(path) if path else list(source)  # type: ignore[arg-type]
        if not records:
            raise VernotError("resume_invalid", "nothing to resume: no records")
        rep = verify_trail(records, v.resolver, to=kw.get("to")) if verify else None
        if rep is not None and not rep.ok:
            raise VernotError("resume_invalid", "; ".join(rep.problems[:3]))
        recs = sorted(records, key=lambda r: r["seq"])
        last = recs[-1]
        msgs = [_decode(r, v) for r in recs]
        if last["kind"] == "task_result" and ((msgs[-1] or {}).get("metadata", {}).get(TRAIL_KEY) or {}).get("end"):
            raise VernotError("trail_sealed", "this trail was sealed; start a new one")
        kw.setdefault("path", path)
        out = kw.pop("path")
        t = cls(v, trail_id=last["trail"], **kw)
        t.path, t._claimed = out, True
        t._seq, t._prev = last["seq"] + 1, last["wire_sha256"]
        t._resumed_at = t._seq
        if kw.get("keep", True):
            t.records = recs
        answered = {(m or {}).get("metadata", {}).get("in_reply_to") for r, m in zip(recs, msgs) if r["kind"] == "tool_result"}
        for r, m in zip(recs, msgs):
            if r["kind"] == "tool_call" and m:
                t._call_wire[m["id"]] = r["wire_sha256"]
                if m["id"] not in answered:
                    t._open[m["id"]] = m["id"]
                t._note_use(m["metadata"], m["id"], m["id"] in answered)
        if t.limit is not None:
            t._denied = {(m or {}).get("metadata", {}).get("in_reply_to") for r, m in zip(recs, msgs) if r["kind"] == "approval_denied"}
        return t

    @property
    def open_calls(self) -> list[str]:
        """Signed ids of calls with no result yet (after resume, the keys to pass to result())."""
        with self._lock:
            return list(self._open.values())

    # ─── what the drop-ins call ───────────────────────────────────────────

    def _asked(self) -> dict[str, str]:
        try:
            x = self._asked_by() if callable(self._asked_by) else self._asked_by
            who = None if x is None else clean_summary(str(x))
            return {"asked_by": who} if who else {}
        except Exception:
            return {}

    def call(self, key: Hashable, name: str, arguments: Any, meta: Optional[dict[str, str]] = None, *,
             observed: bool = False, _spend: Optional[tuple[str, Any]] = None, _later: bool = False,
             _elsewhere: bool = False) -> dict[str, Any]:
        """Records a tool call. `key` is the framework's id for this call, used to pair the result.
        `meta`: extra signed metadata (for example vernot.trace_id and vernot.span_id from vernot.otel).
        `observed`: the call already ran, or cannot be held back, so a stopped agent's call is only recorded.
        `_later`: the caller awaits _allowed(key) before it runs the tool.
        `_elsewhere`: another service ran it, so the spending limit neither refuses nor counts it."""
        limit = None if _elsewhere else self.limit
        vid = fresh_id("call")
        failed = None
        note = getattr(self.stamper, "note_call", None)
        if note is not None:
            # On an event loop only acall() can wait for the answer.
            note(self._stop is not None and self.stamp_mode != "ends" and not observed and (_later or not _on_loop()))
        asked = None if observed else self._ask_stop(self._must_be_sure(name))
        spend_name = _spend[0] if _spend else str(name)  # what the limit looks at, where a wrapper knows better
        try:
            if limit is not None and limit.covers(spend_name) is not None:
                args = jsonable(arguments)  # a limit has to read the exact amount, so no text form
                if not isinstance(args, dict):
                    args = {"input": args}
            else:
                args = _signable_arguments(arguments)
            if self._pool:
                self.save()  # records are written in the background here, so check first that the file can be written
            rec = self._append("tool_call", {"name": str(name), "arguments": args}, ["arguments"], {**self._asked(), **_extra(meta)}, vid)
        except Exception as e:
            if (isinstance(e, VernotError) and e.code == "stamp_failed" and not observed and self._stop
                    and (self._stop.stopped or "agent_stopped" in str(e))):
                # stamp="required": the receipt of a stopped agent is refused, and that is the reason to give.
                failed = e
                rec = self._last
            elif limit is None or isinstance(e, VernotError) or limit.covers(spend_name) is None:
                raise
            else:
                # Wrappers stop a tool on a VernotError; some frameworks run it after any other error.
                raise VernotError("call_not_signed", f"{name} could not be signed, so it did not run: {e}") from e
        finally:
            with self._lock:
                if vid in self._call_wire:  # signed, even if its stamp was refused
                    self._open[key] = vid
                self._refused.pop(key, None)
                self._take_back.pop(key, None)
                self._denied.discard(key)
        answer = self._answer_of(rec, asked)
        if failed is not None:
            raise self._refuse(key, AgentStoppedError(str(name)), rec, meta) from failed
        if _later and answer is not None:
            self._answers[key] = answer
        elif not observed:
            self._check_stop(key, name, answer, rec, meta)
        if limit is not None:
            try:
                self._take_back[key] = limit.check(spend_name, _spend[1] if _spend else args)
            except ToolRefusedError as e:
                self._answers.pop(key, None)
                raise self._refuse(key, e, rec, meta)
        return rec

    async def acall(self, key: Hashable, name: str, arguments: Any, meta: Optional[dict[str, str]] = None, *,
                    _spend: Optional[tuple[str, Any]] = None) -> dict[str, Any]:
        """call() for async code: the event loop keeps running while the call waits to hear whether the agent was stopped."""
        rec = self.call(key, name, arguments, meta, _spend=_spend, _later=True)
        await self._allowed(key, name, rec, meta)
        return rec

    async def _allowed(self, key: Hashable, name: str, rec: dict[str, Any], meta: Optional[dict[str, str]] = None) -> None:
        """Waits to hear whether the agent of a call made with _later was stopped, and refuses the call when it was."""
        answer = self._answers.pop(key, None)
        if self._stop is None:
            return
        w = self._waits_for(self._stop, name, answer)
        if w.most and not w.done.done() and _on_loop():
            here = asyncio.wrap_future(w.done)
            here.add_done_callback(lambda f: f.cancelled() or f.exception())  # flush() reports it
            if (await asyncio.wait([here], timeout=w.most))[1]:
                w.late()
        self._halt(key, name, w, answer, rec, meta)

    def _still_allowed(self, key: Hashable, name: str, rec: dict[str, Any]) -> None:
        """_allowed() for code that is not async: for a call that was held, just before it runs."""
        self._check_stop(key, name, self._answers.pop(key, None), rec, None)

    def _must_be_sure(self, name: str) -> bool:
        """Whether this tool may only run once Cloud said that the agent may work."""
        return self._sure if isinstance(self._sure, bool) else str(name) in self._sure

    def _check_stop(self, key: Hashable, name: str, answer: Optional[_Answer], rec: dict[str, Any], meta: Optional[dict[str, str]]) -> None:
        if self._stop is None:
            return
        w = self._waits_for(self._stop, name, answer)
        if self._must_be_sure(name) or not _on_loop():
            w.wait()
        self._halt(key, name, w, answer, rec, meta)

    def _waits_for(self, stop: StopState, name: str, answer: Optional[_Answer]) -> StopWait:
        return StopWait(stop, answer.done if answer is not None else None, answer.asked if answer is not None else None, self._must_be_sure(name))

    def _halt(self, key: Hashable, name: str, w: StopWait, answer: Optional[_Answer], rec: dict[str, Any], meta: Optional[dict[str, str]]) -> None:
        """Refuses a call whose agent was stopped, or where that is not known and the tool needs it known."""
        says = w.says
        if says is True:
            raise self._refuse(key, AgentStoppedError(str(name)), rec, meta)
        # A receipt can go by a copy of the account from before someone pressed Stop. It is enough only where Cloud can't say more.
        stamped = ((answer.rec if answer is not None else rec).get("stamp") or {}).get("status") == "stamped"
        if self._must_be_sure(name) and says is not False and not (says == "unknown" and stamped):
            raise self._refuse(key, StopUnknownError(str(name)), rec, meta)

    def _ask_stop(self, sure: bool) -> Optional[Future]:
        """Asks Cloud whether the agent was stopped. A stamper of your own may not know how."""
        ask, me = getattr(self.stamper, "agent_stopped", None), self.v.identity.key_id
        if self._stop is None or not callable(ask):
            return None
        return self._stop.ask(lambda: ask(me, sure=True) if sure and isinstance(self.stamper, Stamper) else ask(me), sure)

    def _answer_of(self, rec: dict[str, Any], asked: Optional[Future]) -> Optional[_Answer]:
        with self._lock:
            answer = self._calls_out.pop(id(rec), None)
        if self._stop is None or (answer is None and asked is None):
            return answer
        answer = answer or _Answer(None, rec)
        answer.asked = asked
        return answer

    def _refuse(self, key: Hashable, e: ToolRefusedError, rec: dict[str, Any], meta: Optional[dict[str, str]]) -> ToolRefusedError:
        """Signs the refusal as the call's result. A framework that reports the refusal again adds no second result."""
        self._give_back(key)
        try:
            self._refused[key] = self.result(key, str(e), is_error=True, meta=meta)
        except Exception as err:
            if not (isinstance(err, VernotError) and err.code == "stamp_failed"):
                logging.getLogger("vernot").error("a refused tool call was not fully recorded: %s", err)
            self._refused[key] = self._last or rec
        return e

    def result(self, key: Hashable, output: Any, is_error: bool = False, meta: Optional[dict[str, str]] = None) -> dict[str, Any]:
        """Records the result of the call recorded under `key`. `meta`: extra signed metadata, as for call()."""
        with self._lock:
            refused = self._refused.pop(key, None)
            if refused is not None:
                return refused
            self._take_back.pop(key, None)
            self._denied.discard(key)
            self._answers.pop(key, None)
            call_id = self._open.pop(key, "")
        body = {"output": _signable(output), "isError": bool(is_error)}
        return self._append("tool_result", body, ["output"], {**_extra(meta), **({"in_reply_to": call_id} if call_id else {})}, fresh_id("res"))

    def approval(self, key: Hashable, approval: dict[str, Any]) -> dict[str, Any]:
        """Records a person's decision (sign_approval) on the call recorded under `key`, before its result.

        The approval must name this agent, this trail (if it names one) and, as its target, the
        call record's wire_sha256. Raises VernotError("approval_mismatch") otherwise."""
        with self._lock:
            call_id = self._open.get(key)
            wire = self._call_wire.get(call_id or "")
            denied = key in self._denied
        if not call_id:
            raise VernotError("approval_no_call", "no open call under this key")
        a = parse_approval(approval)
        if a is None:
            raise VernotError("approval_invalid", "not a well-formed approval")
        if a["target"] != wire:
            raise VernotError("approval_mismatch", "the approval's target is not this call's wire_sha256")
        if a["agent"] != self.v.identity.key_id:
            raise VernotError("approval_mismatch", "the approval names another agent")
        if "trail" in a and a["trail"] != self.trail_id:
            raise VernotError("approval_mismatch", "the approval names another trail")
        if denied and a["decision"] == "approved":  # its amount is no longer counted
            raise VernotError("approval_mismatch", "this call was already denied; make a new call")
        kind = "approval_granted" if a["decision"] == "approved" else "approval_denied"
        body = {"approval_sha256": approval_hash(a), "approval_id": a["id"], "approver": a["approver"], "decision": a["decision"]}
        rec = self._append(kind, body, None, {"in_reply_to": call_id}, fresh_id("apv"), approval=a)
        if a["decision"] == "denied":  # it never runs, so its amount goes back
            if self._give_back(key):
                self._denied.add(key)
        else:  # it may run from now on, so a later denial does not take the amount back
            self._take_back.pop(key, None)
        answer = self._answer_of(rec, self._ask_stop(bool(self._sure)) if a["decision"] == "approved" else None)
        if answer is not None:
            self._answers[key] = answer  # a held call waits for it before it runs
        return rec

    def _give_back(self, key: Hashable) -> bool:
        """Takes the amount of a call that never ran off the spending limit. False if nothing was counted."""
        undo = self._take_back.pop(key, None)
        if undo is not None:
            undo()
        return undo is not None

    def handoff(self, from_agent: str, to_agent: str) -> dict[str, Any]:
        return self._append("handoff", {"from": str(from_agent), "to": str(to_agent)}, None, {}, fresh_id("handoff"))

    def output(self, output: Any, agent: str = "") -> dict[str, Any]:
        """Records an agent's final answer."""
        body = {"output": _signable(output)}
        if agent:
            body["agent"] = agent
        return self._append("agent_output", body, ["output"], {}, fresh_id("out"))

    def seal(self) -> dict[str, Any]:
        """Signs the closing record: the trail's last word, naming how many records came before it.

        After it nothing more can be added, and verify_trail reports sealed=True. Without one, a copy
        cut short at the end cannot be told from a trail that simply stopped there."""
        return self._append("task_result", {"trail_end": True}, None, {}, fresh_id("end"), end=True)

    def on_settled(self, rec: dict[str, Any], fn: Callable[[dict[str, Any]], None]) -> None:
        """Calls fn(rec) once `rec` is final: stamped (or its stamp failed) and written. Right away if it already
        is (stamp="required", no stamper, or a finished background stamp); else on the stamping thread, before
        flush() returns. fn must not raise; an exception from it is ignored."""
        with self._lock:
            waiting = self._settle.get(id(rec))
            if waiting is not None:
                waiting.append(fn)
                return
        try:
            fn(rec)
        except Exception:
            pass

    def save(self) -> None:
        """Writes the records an earlier failed write left behind. Raises while the trail file cannot be written."""
        with self._lock:
            self._save()

    def flush(self, timeout: Optional[float] = None) -> None:
        """Waits for the stamps of what was recorded so far, up to `timeout` seconds in all (then TimeoutError), and
        writes again what an earlier failed write left behind."""
        with self._lock:
            waiting = list(self._futures)
        if waiting and wait(waiting, timeout).not_done:
            raise TimeoutError("background stamps are still running")
        with self._lock:
            self._futures = [f for f in self._futures if f not in waiting]
        # A failed write is tried again below, so only other errors count.
        err = next((e for e in (f.exception() for f in waiting) if e and not isinstance(e, OSError)), None)
        if self._unsaved:
            self.save()
        if err:
            raise err

    def close(self) -> None:
        try:
            self.flush()
        finally:
            if self._pool:
                self._pool.shutdown(wait=True)

    def __enter__(self) -> "Trail":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    # ─── internals ────────────────────────────────────────────────────────

    def _note_use(self, meta: dict[str, Any], vid: str, done: bool) -> None:
        """Keeps, by Claude's id, a tool use that is in the chain: [the call record's id, whether nothing is left to add from
        what Claude's session reports]. That is always so for a call this program ran itself."""
        uid = meta.get("vernot.tool_use_id")
        if isinstance(uid, str):
            self._reported[uid] = [vid, done or not meta.get("vernot.reported_by")]

    def _reported_result(self, call: str, output: Any, is_error: bool, meta: dict[str, str]) -> None:
        """The result of a call in _reported, also when an earlier try to sign it failed."""
        with self._lock:
            key = next((k for k, vid in self._open.items() if vid == call), call)
            self._open[key] = call
        self.result(key, output, is_error, meta)

    def _append(self, kind: str, body: dict[str, Any], secret: Optional[list[str]], extra_meta: dict[str, Any],
                vid: str, end: bool = False, approval: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        """`secret` names the body fields a redactable trail signs as digests; None means never digest."""
        with self._lock:
            if self._sealed:
                raise VernotError("trail_sealed", "this trail was sealed; start a new one")
            seq, prev = self._seq, self._prev
            ts = iso_ms(self.v.now_ms())
            meta = {"id": self.trail_id, "seq": seq, "prev": prev}
            if end:
                meta["end"] = True
                body = {**body, "records": seq}
                self._sealed = True
            values: Optional[dict[str, Any]] = None
            salts: Optional[dict[str, str]] = None
            if secret and (self.redactable or (self.keep_large and len(jcs(body).encode("utf-8")) > CONTENT_MAX)):
                signed = dict(body)
                values, salts = {}, {}
                for k in secret:
                    salts[k] = secrets.token_hex(16)
                    values[k] = body[k]
                    signed[k] = value_digest(body[k], salts[k])
                content = jcs(signed)
            else:
                content = signed_content(jcs(body)) if secret else jcs(body)
            msg = {"id": vid, "type": kind, "content": content, "confidence": None, "timestamp": ts, "signature": "",
                   "metadata": {**extra_meta, TRAIL_KEY: meta}}
            env = self.v.sign(msg, self.to)  # type: ignore[arg-type]
            wire_hash = sha256_hex(_wire_bytes(env))
            self._seq, self._prev = seq + 1, wire_hash
            rec: dict[str, Any] = {"trail": self.trail_id, "seq": seq, "kind": kind, "signed_at": ts,
                                   "wire_sha256": wire_hash, "envelope": env}
            if values is not None:
                rec["values"], rec["salts"] = values, salts
            if approval is not None:
                rec["approval"] = approval
            self._last = rec
            if kind == "tool_call":
                self._call_wire[vid] = wire_hash
                self._note_use(extra_meta, vid, False)
            elif kind == "tool_result" and extra_meta.get("vernot.reported_by"):
                self._reported.get(extra_meta.get("vernot.tool_use_id", ""), [None, None])[1] = True
            # While stopped, every call is stamped: only a receipt can say that someone pressed Start. So is one that must be sure.
            asks = ((kind in ("tool_call", "approval_granted") and self._stop is not None and self._stop.stopped)
                    or (kind == "tool_call" and self._must_be_sure(body["name"])) or (kind == "approval_granted" and bool(self._sure)))
            stamp_it = self.stamper is not None and (self.stamp_mode != "ends" or seq == 0 or end or asks)
            said: Optional[str] = None
            stopped: Optional[BaseException] = None
            if self.stamper:
                try:
                    self._save_signed({**rec, "stamp": dict(_UNSETTLED)} if stamp_it else rec)
                    said = self._signed_line(kind, body, vid, extra_meta, env) if stamp_it else None
                except BaseException as e:  # Ctrl-C: keep the record, the chain has moved on, and stop after that
                    stopped = e
                    if stamp_it:
                        rec["stamp"] = {"status": "error", "reason": type(e).__name__}
                    stamp_it = False
            if stopped is not None and self.stamp_mode == "required":
                self._write(rec)
                raise stopped
            if self.stamper and self.stamp_mode == "required":
                try:
                    out = self._send_stamp(env, said, True)()
                except BaseException as e:  # keep the record: the chain has moved on
                    rec["stamp"] = {"status": "error", "reason": str(e) or type(e).__name__}
                    self._write(rec)
                    if isinstance(e, Exception):
                        raise VernotError("stamp_failed", rec["stamp"]["reason"]) from e
                    raise
                rec["stamp"] = _stamp_json(out)
                if out.status != "stamped":
                    # The chain already moved on, so a retry starts from this record's hash.
                    self._write(rec)
                    raise VernotError("stamp_failed", out.reason or out.status)
                self._write(rec)
            elif self._pool:
                self._settle[id(rec)] = []
                # A background Stamper takes the stamp into its queue now, so one that saves its queue loses none on exit.
                send: Optional[Callable[[], StampOutcome]] = None
                if stamp_it:
                    try:
                        send = self._send_stamp(env, said, asks or seq == 0 or end)
                    except Exception as e:
                        send = _raises(e)
                try:
                    done = self._pool.submit(self._stamp_then_write, rec, send)
                    self._futures.append(done)
                    if kind in ("tool_call", "approval_granted") and stamp_it and self._stop:
                        self._calls_out[id(rec)] = _Answer(done, rec)
                except RuntimeError:  # the trail was closed while a tool still ran: keep its record
                    del self._settle[id(rec)]
                    if stamp_it:
                        rec["stamp"] = {"status": "error", "reason": "the trail was closed"}
                    self._write(rec)
                if stopped is not None:
                    raise stopped
            else:
                self._write(rec)
            return rec

    def _send_stamp(self, env: Any, said: Optional[str] = None, even_if_down: bool = False) -> Callable[[], StampOutcome]:
        """even_if_down: something waits for this stamp's answer."""
        more = {"summary": said} if said else {}
        stop = self._stop
        n, at = stop.next() if stop else 0, time.monotonic()
        get = queue_stamp(self.stamper, from_envelope(env), even_if_down=even_if_down, signer_public_key=self.v.identity.public_key, reference=self.reference, **more)

        def heard() -> StampOutcome:
            out = get()
            if stop:
                stop.heard(n, out.status, out.reason, time.monotonic() - at)
            return out
        return heard

    def _signed_line(self, kind: str, body: dict[str, Any], vid: str, meta: dict[str, Any], env: Any) -> Optional[str]:
        """The signed line for this record's receipt, or None. A mistake in the caller's `summary` never stops the record."""
        if self.summary is None:
            return None
        try:
            call = {}
            if kind == "tool_call":
                call = self._called[vid] = {"name": body.get("name"), "arguments": body.get("arguments")}
            elif kind == "tool_result":
                call = self._called.pop(str(meta.get("in_reply_to")), {})
            line = clean_summary(self.summary({**call, **body, "kind": kind}))
            if line is None:
                return None
            blind = getattr(self.stamper, "blind", True)
            return sign_summary(self.v.identity, line, stamp_digest(from_envelope(env), blind, self.v.identity.public_key), self.v.now_ms())
        except Exception:
            return None

    def _stamp_then_write(self, rec: dict[str, Any], send: Optional[Callable[[], StampOutcome]] = None) -> None:
        try:
            if send is not None:
                try:
                    rec["stamp"] = _stamp_json(send())
                except Exception as e:  # best effort: a stamp problem never stops the agent
                    rec["stamp"] = {"status": "error", "reason": str(e)}
            with self._lock:
                self._write(rec)
        finally:
            with self._lock:
                fns = self._settle.pop(id(rec), [])
            for fn in fns:
                try:
                    fn(rec)
                except Exception:
                    pass

    def _write(self, rec: dict[str, Any]) -> None:
        if self.keep:
            self.records.append(rec)
        if self.path:
            self._unsaved += _line(rec)
            self._unsettled.discard(rec["seq"])
            self._save()

    def _save(self) -> None:
        if not self.path:
            return
        self._prepare()
        while not self._try_save():
            self._pick_path()
        self._unsaved = b""
        if not self._unsettled:
            self._side_unsaved = b""
            if self._side:
                self._stale.append(self._side)
                self._side = ""
        while self._stale:  # all their records are in the trail file now
            try:
                os.unlink(self._stale.pop())
            except OSError:
                pass  # load_trail skips records it already has

    def _try_save(self) -> bool:
        """False when another trail wrote to the file first. It becomes this trail's with its first record, under a lock."""
        claim = not self._claimed and bool(self._unsaved)
        with open(self.path, "ab", buffering=0) as f:  # type: ignore[arg-type]
            if claim:
                _lock_file(f.fileno())
            try:
                if claim and f.seek(0, os.SEEK_END) > 0:
                    return False
                _append_bytes(f, self._unsaved, sync=True)
                self._claimed = self._claimed or claim
                return True
            finally:
                if claim:
                    _unlock_file(f.fileno())

    def _save_signed(self, rec: dict[str, Any]) -> None:
        """Saves a signed record beside the trail file, before its stamp is sent. No fsync: a kill does not need it."""
        if not self.path:
            return
        try:
            self._unsettled.add(rec["seq"])
            self._side_unsaved += _line(rec)
            if not self._side and not self._claimed and trail_saved(self.path):
                self._pick_path()  # another trail started here meanwhile
            self._side = self._side or f"{self.path}.{secrets.token_hex(8)}.pending"
            with open(self._side, "ab", buffering=0, opener=lambda p, flags: os.open(p, flags, 0o600)) as f:
                _append_bytes(f, self._side_unsaved)
            self._side_unsaved = b""
        except (OSError, ValueError) as e:
            # Not a reason to stop: the record still goes to the trail file, where a failed write is raised.
            try:
                warnings.warn(f"VERNOT: a signed record could not be saved while its stamp is on its way ({e}). "
                              "If the program is killed before the stamp comes back, the record is lost.", RuntimeWarning, stacklevel=2)
            except RuntimeWarning:
                pass  # python -W error turns warnings into errors

    def _prepare(self) -> None:
        """Once, before the first write: removes a last line a kill cut short, and moves what a stopped writer of this
        trail left beside the file into it. Raises while that cannot be read, so no record is written after a gap."""
        if self._ready or not self.path:
            return
        if self._claimed:  # else the file is empty, or another trail's
            _mend(self.path)
        if self._resumed_at:
            left, stale = [], []
            for name, recs, new in _read_trail(self.path)[1]:
                if recs[0]["trail"] == self.trail_id and all(r["seq"] < self._resumed_at for r in recs):
                    left += new
                    stale.append(name)
            self._unsaved = b"".join(_line(r) for r in sorted(left, key=lambda r: r["seq"])) + self._unsaved
            self._stale += stale
        self._ready = True


# What a record saved before its stamp says about it. The stamp may still have been made.
_UNSETTLED = {"status": "pending", "reason": "the stamp was not settled when this copy was saved"}


def _line(rec: dict[str, Any]) -> bytes:
    return (json.dumps(rec, separators=(",", ":"), ensure_ascii=False) + "\n").encode()


def _append_bytes(f: Any, data: bytes, sync: bool = False) -> None:
    start = f.seek(0, os.SEEK_END)
    try:
        left = memoryview(data)
        while left:
            left = left[f.write(left):]
        if data and sync:
            os.fsync(f.fileno())
    except BaseException:
        f.truncate(start)  # no half written line
        raise


def _cut_short(data: bytes) -> bytes:
    """The last line, if it has no newline and is not whole JSON: the program was killed while writing it."""
    last = data[data.rfind(b"\n") + 1:]
    try:
        json.loads(last or b"0")
        return b""
    except ValueError:
        return last


def _mend(path: str) -> None:
    try:
        with open(path, "rb") as f:
            data = b""
            pos = f.seek(0, os.SEEK_END)
            while pos and b"\n" not in data:  # only the last line, from the end
                step = min(pos, 65536)
                pos = f.seek(pos - step)
                data = f.read(step) + data
    except FileNotFoundError:
        return
    if not data or data.endswith(b"\n"):
        return
    torn = _cut_short(data)
    with open(path, "r+b") as f:
        if torn:
            f.truncate(f.seek(-len(torn), os.SEEK_END))
        else:  # a whole record, only its newline is missing
            f.seek(0, os.SEEK_END)
            f.write(b"\n")


_LATE = "late-receipts.ndjson"


def _late_file(path: str) -> str:
    """Receipts that came after their records were written, also by a later run: one a line, beside the trail files."""
    return os.path.join(os.path.dirname(os.path.abspath(os.fspath(path))), _LATE)


def _keep_late(name: str, wid: str, receipt: Any) -> None:
    with open(name, "ab", buffering=0) as f:
        _append_bytes(f, _line({"stamp_id": wid, **receipt}))


def _with_late(path: str, recs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The records, with the receipts that came late."""
    waits = {s["id"]: r for r in recs if isinstance(r, dict) and isinstance(s := r.get("stamp"), dict) and s.get("status") == "pending" and isinstance(s.get("id"), str)}
    if not waits:
        return recs
    try:
        with open(_late_file(path), "rb") as f:
            for line in f:
                try:
                    receipt = json.loads(line)
                    r = waits.get(receipt.pop("stamp_id"))
                except (ValueError, KeyError, AttributeError, TypeError):
                    continue  # cut short by a kill, or not ours
                if r is not None:
                    r["stamp"] = {"status": "stamped", "receipt": receipt}
    except OSError:
        pass
    return recs


def _side_files(path: str) -> list[str]:
    folder, base = os.path.split(os.fspath(path))
    name = re.compile(re.escape(base) + r"\.[0-9a-f]{16}\.pending")
    return [os.path.join(folder, n) for n in os.listdir(folder or ".") if name.fullmatch(n)]


def _side_records(name: str) -> list[dict[str, Any]]:
    """The records of a .pending file, up to a line the kill cut short."""
    out: list[dict[str, Any]] = []
    try:
        with open(name, "rb") as f:
            data = f.read()
    except FileNotFoundError:  # its writer finished meanwhile
        return out
    try:
        for line in data.splitlines():
            rec = json.loads(line)
            if (type(rec["seq"]) is not int or not isinstance(rec["wire_sha256"], str) or not isinstance(rec["trail"], str)
                    or rec["trail"] != (out or [rec])[0]["trail"]):
                break
            out.append(rec)
    except (ValueError, KeyError, TypeError):
        pass
    return out


def _read_trail(path: str) -> tuple[list[dict[str, Any]], list[tuple[str, list[dict[str, Any]], list[dict[str, Any]]]]]:
    """The trail file's records, and for each .pending file of the same trail: name, records, records the file lacks."""
    # The .pending files first: a record that moves meanwhile is then seen twice, not missed.
    sides = [(n, _side_records(n)) for n in _side_files(path)]
    sides = sorted((s for s in sides if s[1]), key=lambda s: s[1][0]["seq"])
    try:
        with open(path, "rb") as f:
            data = f.read()
    except FileNotFoundError:
        data = b""
    torn = _cut_short(data)
    main = [json.loads(line) for line in data[:len(data) - len(torn)].split(b"\n") if line.strip()]
    found: list[tuple[str, list[dict[str, Any]], list[dict[str, Any]]]] = []
    if not sides:
        return main, found
    have: dict[str, dict[int, str]] = {}
    for r in main:
        if isinstance(r, dict) and type(r.get("seq")) is int:
            have.setdefault(str(r.get("trail")), {})[r["seq"]] = str(r.get("wire_sha256"))
    if not main:  # nothing settled yet: the newest trail started here
        have[max((s[1][0] for s in sides), key=lambda r: str(r.get("signed_at")))["trail"]] = {}
    for name, recs in sides:
        seen = have.get(recs[0]["trail"])
        # Another trail's, or left from before the trail went on without these records.
        if seen is None or any(seen.get(r["seq"], r["wire_sha256"]) != r["wire_sha256"] for r in recs):
            continue
        new = []
        for r in recs:
            if r["seq"] not in seen:
                seen[r["seq"]] = r["wire_sha256"]
                new.append(r)
        found.append((name, recs, new))
    return main, found


def trail_saved(path: str) -> bool:
    """True if there is a trail to load at `path`."""
    return (os.path.exists(path) and os.path.getsize(path) > 0) or any(map(_side_records, _side_files(path)))


_live: "weakref.WeakSet[Trail]" = weakref.WeakSet()


def _reset_after_fork() -> None:
    for t in list(_live):
        t._after_fork()


if hasattr(os, "register_at_fork"):  # runs while the child still has only one thread
    os.register_at_fork(after_in_child=_reset_after_fork)


def _decode(rec: dict[str, Any], v: Vernot) -> Optional[dict[str, Any]]:
    """The signed message inside a record (checked against v's keys at the record's own time), or None."""
    try:
        ts = parse_ts(rec["signed_at"])
        env = rec["envelope"]
        r = verify_envelope(env, VerifyOptions(v.resolver, ReplayGuard(now=lambda: ts), [env.get("key_id", "")]))
        return r.msg if r.verified else None
    except Exception:
        return None


def _wire_bytes(env: dict[str, Any]) -> bytes:
    if env.get("format") == "SJ1":
        return jcs(env).encode("utf-8")
    return from_envelope(env)


def _on_loop() -> bool:
    """True inside a running asyncio event loop, which must never be held up."""
    try:
        asyncio.get_running_loop()
        return True
    except RuntimeError:
        return False


def _raises(e: Exception) -> Callable[[], StampOutcome]:
    def fn() -> StampOutcome:
        raise e
    return fn


def _stamp_json(out: StampOutcome) -> dict[str, Any]:
    d: dict[str, Any] = {"status": out.status}
    if out.receipt is not None:
        d["receipt"] = out.receipt
    if out.id:
        d["id"] = out.id
    if out.reason:
        d["reason"] = out.reason
    return d


# ─── checking a trail ──────────────────────────────────────────────────────


@dataclass
class TrailReport:
    ok: bool
    records: int = 0
    problems: list[str] = field(default_factory=list)
    unanswered_calls: list[str] = field(default_factory=list)  # signed ids of calls with no result
    signer: str = ""
    sealed: bool = False  # ends with its signed closing record (Trail.seal): nothing was cut from the end
    head: str = ""  # wire_sha256 of the last record; keep it, a later copy must end there
    stamped: int = 0  # records whose receipt verified (only with receipt_resolver)
    models: list[dict] = field(default_factory=list)  # each distinct signed model record (spec 12.9), first-seen order
    # each approval record (spec 12.10): call, decision, approver, principal?, verified (only with approvals=)
    approvals: list[dict] = field(default_factory=list)


def load_trail(path: str) -> list[dict[str, Any]]:
    """The records of a trail file, with those a stopped program had signed but not yet moved into it. A last line cut
    short by a kill is left out. Receipts that came late, kept in late-receipts.ndjson beside it, are put on their records."""
    main, sides = _read_trail(path)
    if not main and not sides and not os.path.exists(path):
        raise FileNotFoundError(errno.ENOENT, os.strerror(errno.ENOENT), path)
    return _with_late(path, main + [r for _, _, new in sides for r in new])


def verify_trail(records: Iterable[dict[str, Any]], peers: Union[Iterable[KeyRecord], KeyResolver],
                 to: Optional[str] = None, *, require_sealed: bool = False, head: Optional[str] = None,
                 receipt_resolver: Optional[KeyResolver] = None, receipt_logs: Optional[list[TrustedLog]] = None,
                 model: Optional[dict] = None, approvals: Optional[dict] = None,
                 require_stamped_ends: bool = False) -> TrailReport:
    """Checks every signature, the chain (sequence and previous hash) and the call/result pairing.

    peers: the agent's public record (or a resolver). to: who the records were addressed to;
    default, the signer itself. Like archive mode in the TypeScript verifier: no replay window
    (each record's signed time is used for that check), and the key must be active now, so a
    trail signed by a key that was later revoked or expired no longer verifies.

    require_sealed: refuse a trail without its closing record (Trail.seal); records may have been
    cut from the end. head: the last wire_sha256 you were given; the trail must end exactly there.
    receipt_resolver / receipt_logs: check each record's stamp receipt (attester keys and trusted
    logs) and judge the key's expiry at the receipt's trusted time, so a stamped trail still
    verifies after its key expires. Any revocation still fails it (stricter than TypeScript, which
    accepts a revocation dated after the receipt).
    model: check every record's signed model record (spec 12.9) with these check_provenance keyword
    arguments, e.g. {"required": True, "provider": "anthropic"}. The report lists the models seen.
    approvals: {"approvers": [key ids] or a test on the KeyRecord, "require": [tool names] or a test on
    the name}. Each approval record (spec 12.10) is checked against the approvers; a result for a
    required tool needs a verified "approved" approval before it, signed in time. A result after a
    "denied" approval is always a problem.
    require_stamped_ends: with receipt_resolver, the first record and the closing record must each
    carry a receipt that verifies, and the trail must be sealed (what stamp="ends" makes).
    """
    resolver: KeyResolver = peers if hasattr(peers, "resolve") else StaticKeyResolver(peers)  # type: ignore[arg-type]
    records = list(records)
    rep = TrailReport(ok=False, records=len(records))
    # A trail file is untrusted input: a line that is not an object with a whole number seq is a
    # problem in the report, not a crash (same as the TypeScript verifyTrail).
    for n, r in enumerate(records):
        if not isinstance(r, dict) or type(r.get("seq")) is not int:
            rep.problems.append(f"line {n + 1}: not a trail record (an object with a whole number seq)")
            return rep
    recs = sorted(records, key=lambda r: r["seq"])
    trail_id, prev, signer = None, "", ""
    seen_ids: set[str] = set()
    calls: dict[str, bool] = {}  # call id -> answered
    ended = False
    stamped_seqs: set[int] = set()
    model_seen: set[str] = set()
    call_info: dict[str, dict[str, Any]] = {}  # call id -> wire, tool, state ("none", "approved", "denied"), expires

    def needs_approval(tool: Optional[str]) -> bool:
        req = (approvals or {}).get("require")
        if not req:
            return False
        if tool is None:
            return True  # name not readable (digested content): fail closed
        return bool(req(tool)) if callable(req) else tool in req
    for i, rec in enumerate(recs):
        where = f"record {rec.get('seq')}"
        if rec.get("seq") != i:
            rep.problems.append(f"{where}: expected seq {i} (record missing or duplicated)")
            break
        env = rec.get("envelope")
        try:
            ts = parse_ts(rec.get("signed_at"))  # type: ignore[arg-type]
            wire_hash = sha256_hex(_wire_bytes(env))  # type: ignore[arg-type]
        except Exception:
            rep.problems.append(f"{where}: unreadable envelope or time")
            break
        if ended:
            rep.problems.append(f"{where}: comes after the trail's closing record")
            break
        kid = env.get("key_id", "") if isinstance(env, dict) else ""
        key_time = None
        stamp = rec.get("stamp") if isinstance(rec.get("stamp"), dict) else {}
        if receipt_resolver is not None and "receipt" in stamp:
            try:
                rv = verify_receipt(stamp["receipt"], _wire_bytes(env), receipt_resolver, list(receipt_logs or []),  # type: ignore[arg-type]
                                    signer_resolver=resolver)
            except Exception:
                rv = None
            if rv is None or not rv.ok:
                rep.problems.append(f"{where}: receipt {getattr(rv, 'reason', 'invalid_message')}")
                break
            key_time = parse_ts(rv.trusted_time)
            rep.stamped += 1
            stamped_seqs.add(i)
        # The replay window is judged at the record's own time; key status at now, or at the
        # receipt's trusted time when the record carries a verified receipt.
        opts = VerifyOptions(resolver, ReplayGuard(now=lambda ts=ts: ts), [to or kid],
                             now=(lambda kt=key_time: kt) if key_time is not None else None)
        r = verify_envelope(env, opts)
        if not r.verified:
            rep.problems.append(f"{where}: {r.reject_reason}")
            break
        m = r.msg
        meta = m["metadata"].get(TRAIL_KEY) or {}
        if meta.get("end") is True:
            ended = True
            try:
                body = json.loads(m["content"])
            except Exception:
                body = {}
            if m["type"] != "task_result" or not isinstance(body, dict) or body.get("trail_end") is not True or body.get("records") != i:
                rep.problems.append(f"{where}: malformed closing record")
        trail_id = trail_id or meta.get("id")
        signer = signer or r.key_id
        if r.key_id != signer:
            rep.problems.append(f"{where}: signed by a different key")
        if m["timestamp"] != rec.get("signed_at") or m["type"] != rec.get("kind"):
            rep.problems.append(f"{where}: record fields do not match the signed message")
        if meta.get("id") != trail_id or meta.get("id") != rec.get("trail"):
            rep.problems.append(f"{where}: belongs to another trail")
        if meta.get("seq") != i:
            rep.problems.append(f"{where}: signed seq is {meta.get('seq')}")
        if meta.get("prev") != prev:
            rep.problems.append(f"{where}: does not follow the previous record")
        if rec.get("wire_sha256") != wire_hash:
            rep.problems.append(f"{where}: wire_sha256 does not match the envelope")
        if "values" in rec:
            bad = _values_problem(rec.get("values"), rec.get("salts"), m["content"])
            if bad:
                rep.problems.append(f"{where}: {bad}")
        pv = check_provenance(m, **(model or {}))
        if not pv["ok"]:
            rep.problems.append(f"{where}: {pv['reason']}" + (f" ({pv['detail']})" if pv.get("detail") else ""))
        elif "model" in pv and jcs(pv["model"]) not in model_seen:
            model_seen.add(jcs(pv["model"]))
            rep.models.append(pv["model"])
        if m["id"] in seen_ids:
            rep.problems.append(f"{where}: message id used twice")
        seen_ids.add(m["id"])
        if m["type"] == "tool_call":
            calls[m["id"]] = False
            call_info[m["id"]] = {"wire": wire_hash, "tool": _tool_name(m["content"]), "state": "none"}
        elif m["type"] == "tool_result":
            ref = m["metadata"].get("in_reply_to")
            if ref not in calls:
                rep.problems.append(f"{where}: result for a call that is not in the trail")
            elif calls[ref]:
                rep.problems.append(f"{where}: second result for one call")
            else:
                calls[ref] = True
                ci = call_info[ref]
                if ci["state"] == "denied":
                    rep.problems.append(f"{where}: the tool ran after a person denied it")
                elif needs_approval(ci["tool"]) and ci["state"] != "approved":
                    rep.problems.append(f"{where}: the tool ran without a verified human approval")
                elif ci["state"] == "approved" and ci.get("expires") is not None and parse_ts(m["timestamp"]) >= ci["expires"]:
                    rep.problems.append(f"{where}: the tool ran after its approval expired")
        elif m["type"] in ("approval_granted", "approval_denied"):
            bad = _approval_problem(rec, m, signer, trail_id, calls, call_info, resolver, approvals, key_time, rep)
            if bad:
                rep.problems.append(f"{where}: {bad}")
        elif "approval" in rec:
            rep.problems.append(f"{where}: approval attached to a record that is not an approval")
        prev = wire_hash
    rep.signer = signer
    rep.sealed = ended and not rep.problems
    rep.head = recs[-1].get("wire_sha256", "") if recs else ""
    if require_sealed and not ended:
        rep.problems.append("trail is not sealed: records may have been cut from the end")
    if require_stamped_ends:
        if receipt_resolver is None:
            rep.problems.append("require_stamped_ends needs receipt_resolver to check the stamps")
        elif not ended:
            rep.problems.append("trail is not sealed: its end is not stamped")
        else:
            if 0 not in stamped_seqs:
                rep.problems.append("the first record has no verified receipt")
            if len(recs) - 1 not in stamped_seqs:
                rep.problems.append("the closing record has no verified receipt")
    if head is not None and head != rep.head:
        rep.problems.append("trail does not end at the expected head: records were cut from or added to the end")
    rep.unanswered_calls = [c for c, done in calls.items() if not done]
    rep.ok = not rep.problems
    return rep


def _tool_name(content: str) -> Optional[str]:
    """The tool name a call record signs in the clear, or None when its content is a digest."""
    try:
        b = json.loads(content)
    except Exception:
        return None
    return b["name"] if isinstance(b, dict) and isinstance(b.get("name"), str) and "vernot_digest" not in b else None


def _approval_problem(rec: dict, m: dict, signer: str, trail_id: Optional[str], calls: dict, call_info: dict,
                      resolver: KeyResolver, approvals: Optional[dict], key_time: Optional[int], rep: TrailReport) -> Optional[str]:
    """Checks one approval record and updates its call's state. Returns a problem or None."""
    ref = m["metadata"].get("in_reply_to")
    ci = call_info.get(ref)
    if ci is None:
        return "approval for a call that is not in the trail"
    if calls.get(ref):
        return "approval recorded after the call's result"
    a = parse_approval(rec.get("approval"))
    if a is None:
        return "approval record has no well-formed approval"
    try:
        body = json.loads(m["content"])
    except Exception:
        body = {}
    if not isinstance(body, dict) or body.get("approval_sha256") != approval_hash(a) or body.get("approval_id") != a["id"] \
            or body.get("approver") != a["approver"] or body.get("decision") != a["decision"]:
        return "approval does not match the hash the record signs"
    if (a["decision"] == "approved") != (m["type"] == "approval_granted"):
        return "approval decision does not match the record type"
    if a["target"] != ci["wire"]:
        return "approval target is not the call it answers"
    if a["agent"] != signer:
        return "approval names another agent"
    if "trail" in a and a["trail"] != trail_id:
        return "approval names another trail"
    verified, principal = False, a.get("principal")
    if approvals is not None:
        import time as _time
        at = key_time if key_time is not None else int(_time.time() * 1000)
        r = verify_approval(a, resolver, approvals["approvers"], at=at, action_at=parse_ts(a["signed_at"]))
        if not r["ok"]:
            return f"approval {r['reason']}" + (f" ({r['detail']})" if r.get("detail") else "")
        if parse_ts(a["signed_at"]) > parse_ts(m["timestamp"]) + 30_000:
            return "approval signed after the agent recorded it"
        verified, principal = True, r.get("principal", principal)
    entry = {"call": ref, "decision": a["decision"], "approver": a["approver"], "verified": verified}
    if principal is not None:
        entry["principal"] = principal
    rep.approvals.append(entry)
    # Unverified approvals still record a denial (fail safe), but never count as approval.
    if a["decision"] == "denied":
        ci["state"] = "denied"
    elif verified:
        ci["state"], ci["expires"] = "approved", (parse_ts(a["expires_at"]) if "expires_at" in a else None)
    return None


_SALT = re.compile(r"^[0-9a-f]{32}\Z")


def check_value_digest(value: Any, salt: Any, signed: Any) -> str:
    """Checks a kept value and salt against the salted digest a redactable record signs: "bad_salt"
    unless the salt is 32 lowercase hex characters (128 bits), "not_ijson" when the value has no
    I-JSON form (for example an integer beyond 2^53 - 1), "digest_mismatch" when the digest differs,
    else "ok". Same verdicts as the TypeScript checkValueDigest."""
    if not isinstance(salt, str) or not _SALT.match(salt):
        return "bad_salt"
    try:
        want = value_digest(value, salt)
    except Exception:
        return "not_ijson"
    try:
        return "ok" if jcs(signed) == jcs(want) else "digest_mismatch"
    except Exception:
        return "digest_mismatch"


def _values_problem(values: Any, salts: Any, content: str) -> Optional[str]:
    """Why a record's kept values do not match the digests its signed content holds, or None."""
    if not isinstance(values, dict):
        return "values is not an object"
    try:
        signed = json.loads(content)
    except Exception:
        return "values given for a record that signs no digests"
    for k, v in values.items():
        d = signed.get(k) if isinstance(signed, dict) else None
        if not isinstance(d, dict) or d.get("vernot_digest") != SALTED_DIGEST:
            return f"values.{k} is not signed as a digest"
        s = salts.get(k) if isinstance(salts, dict) else None
        if s is None:
            return f"values.{k} bad_salt: no salt kept for it"
        verdict = check_value_digest(v, s, d)
        if verdict == "bad_salt":
            return f"values.{k} bad_salt: salt is not 32 lowercase hex characters"
        if verdict == "not_ijson":
            return f"values.{k} not_ijson: value is not I-JSON (integers must be within 2^53 - 1)"
        if verdict == "digest_mismatch":
            return f"values.{k} digest_mismatch: does not match its signed digest"
    return None
