# SPDX-License-Identifier: Apache-2.0
"""Signed evidence logs for robots and self-driving vehicles.

Every sensor chunk (a camera segment, a lidar sweep, an IMU batch, an MCAP message) and every
decision (which inputs, which model, what the planner produced, which command went out) becomes one
record in an append-only JSON Lines log. Records are hash chained. About once a second a checkpoint
signs the chain head with the vehicle's ML-DSA-44 key, and every so often one checkpoint is stamped
blind by Vernot Cloud, so one receipt covers every record before it. The control loop only hashes
and appends; signing and stamping run off the hot path.

It proves the recorded data and decision log are unchanged since capture. It does not prove the
sensors were right or why a model chose what it chose beyond what the decision record names.

Times (`t`) are nanoseconds as decimal strings, because I-JSON numbers stop at 2^53.
Chain: h0 = SHA-256("vernot-evidence-v2" || vehicle || 0x00 || run); h(i) = SHA-256(h(i-1) || SHA-256(line i)),
where a line is the record's JCS bytes. Lines that are not exactly canonical are refused.
Checkpoints sit in the same log but are not chained records: each names run, count and head, the hash of the
previous checkpoint's wire, and whether it is the closing one. A log with no verified closing checkpoint is
reported "unfinished", never clean (a crash and a cut tail look the same). Gap records ("g") say how many
messages a subscription lost, or with lost 0 that a loss could not be ruled out: such a log is "incomplete".
A time that goes back is written down first ("j", from and to), so a clock correction is reported and is not
mistaken for a change to the log.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Iterator, Optional, Union

from vernot import Vernot, VernotError
from vernot.jcs import jcs
from vernot.message import iso_ms, parse_ts
from vernot.receipts import TrustedLog, verify_receipt
from vernot.sdk import fresh_id
from vernot.session import _NoReplayWindow
from vernot.stamp import Stamper
from vernot.verify import KeyRecord, KeyResolver, StaticKeyResolver, VerifyOptions, from_envelope, verify_envelope

__all__ = ["EvidenceRecorder", "EvidenceReport", "verify_evidence", "read_log", "iter_log", "load_salt", "EVIDENCE_KEY"]

EVIDENCE_KEY = "vernot_evidence"
VERSION = 2
MAX_SEQ = 2**53 - 2
MAX_LINE = 1 << 20  # one record is a few hundred bytes; a checkpoint about 4 KB
MAX_RECORD = 64 << 10
MAX_PROBLEMS = 100
_HEX64 = re.compile(r"[0-9a-f]{64}\Z")
_SAFE = re.compile(r"[A-Za-z0-9_/.:\-]{1,60}\Z")
_KIND = re.compile(r"[A-Za-z0-9_\-]{1,20}\Z")
_NS = re.compile(r"[0-9]{1,19}\Z")


def _digest(data: Any, salt: Optional[bytes] = None) -> str:
    """SHA-256 of bytes-like data without copying it. With a salt: SHA-256(salt || data)."""
    try:
        view = memoryview(data).cast("B")
    except (TypeError, ValueError):
        raise TypeError("evidence data must be bytes-like") from None
    h = hashlib.sha256()
    if salt:
        h.update(salt)
    h.update(view)
    return h.hexdigest()


def load_salt(salt: Union[bytes, bytearray, str, "os.PathLike[str]", None]) -> Optional[bytes]:
    """A salt as bytes: raw bytes pass through; a path is read as the hex sidecar file the recorder wrote."""
    if salt is None or isinstance(salt, (bytes, bytearray)):
        return None if salt is None else bytes(salt)
    with open(salt, "r", encoding="ascii") as f:
        txt = f.read(4096).strip()
    if not re.fullmatch(r"(?:[0-9a-f]{2}){8,64}", txt):
        raise ValueError("salt file is not a hex salt")
    return bytes.fromhex(txt)


def _genesis(vehicle: str, run: str) -> bytes:
    return hashlib.sha256(b"vernot-evidence-v2" + vehicle.encode("utf-8") + b"\x00" + run.encode("utf-8")).digest()


def _step(h: bytes, line: bytes) -> bytes:
    return hashlib.sha256(h + hashlib.sha256(line).digest()).digest()


def _wire(env: dict[str, Any]) -> bytes:
    return from_envelope(env)


def _s(x: Any, n: int = 60) -> str:
    """Escapes attacker-controlled text (stream names, notes) before it goes into a report line."""
    x = str(x)
    return x if _SAFE.match(x) else json.dumps(x, ensure_ascii=True)[:n]


def _line(rec: dict[str, Any]) -> bytes:
    try:
        b = jcs(rec).encode("utf-8")
    except (RecursionError, ValueError, TypeError, UnicodeError) as e:  # IJsonError is a ValueError
        raise ValueError(f"record cannot be written as canonical JSON: {type(e).__name__}") from None
    if len(b) > MAX_RECORD:
        raise ValueError(f"record is {len(b)} bytes; the limit is {MAX_RECORD} (keep big payloads out of meta; they are hashed)")
    return b


class EvidenceRecorder:
    """Hashes and chains evidence, signs checkpoints, stamps some of them.

    v: the vehicle's Vernot (binary format; ML-DSA-44 if you want blind stamps).
    path: the JSONL log, created new (an existing file is refused: one file per drive).
    run: this drive's id (default random). A relying party can hand you a challenge to use as the run id,
        so an old log cannot be passed off as this drive.
    salt: on by default. Hashes are SHA-256(salt || data), so tiny values (a brake flag, a stuck reading)
        cannot be guessed from a shared log. True (default) makes a random 16-byte salt; bytes uses yours;
        False turns salting off (plain SHA-256). The salt is NOT in the log. It is written to a sidecar file
        (`salt_path`, default `<path>.salt`, hex, mode 0600, created before the log) and kept as `recorder.salt`.
        Keep it private with the data. Losing it loses only data re-checks; chain and signature checks never need it.
    salt_path: where the salt sidecar goes; False writes none (you store `recorder.salt` yourself).
    checkpoint_every_s / checkpoint_every_records: whichever comes first, checked on each add.
    stamper / stamp_every_s: stamp the first checkpoint, then one per period, then the last.
    fsync: also fsync the log at each checkpoint (survives power loss; costs a disk sync on the calling thread).
    A failed write (disk full) stops the recorder: later calls raise and close() raises, so no record is lost silently.
    """

    def __init__(self, v: Vernot, path: str, vehicle: str, *, stamper: Optional[Stamper] = None,
                 checkpoint_every_s: float = 1.0, checkpoint_every_records: int = 5000,
                 stamp_every_s: float = 30.0, to: Optional[str] = None, clock: Callable[[], float] = time.monotonic,
                 run: Optional[str] = None, salt: Union[bytes, bool, None] = True, fsync: bool = False,
                 salt_path: Union[str, bool, None] = None) -> None:
        if v.format != "binary":
            raise ValueError("evidence logs need the binary format (Vernot(..., format='binary'))")
        if run is not None and (not isinstance(run, str) or not run or len(run) > 256):
            raise ValueError("run must be a non-empty string of at most 256 characters")
        self.v, self.vehicle, self.stamper = v, vehicle, stamper
        self.run = run or os.urandom(16).hex()
        self.salt: Optional[bytes] = os.urandom(16) if salt is True else (bytes(salt) if salt else None)
        self.salt_path: Optional[str] = None
        if self.salt is not None and salt_path is not False:
            sp = f"{path}.salt" if salt_path in (None, True) else str(salt_path)
            fd = os.open(sp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            try:
                with os.fdopen(fd, "wb") as sf:
                    sf.write(self.salt.hex().encode() + b"\n")
                    sf.flush()
                    os.fsync(sf.fileno())
            except BaseException:
                try:
                    os.remove(sp)
                except OSError:
                    pass
                raise
            self.salt_path = sp
        self.to = to or v.identity.key_id
        self._cp_s, self._cp_n, self._stamp_s, self._clock, self.fsync = checkpoint_every_s, checkpoint_every_records, stamp_every_s, clock, fsync
        try:
            self._f = open(path, "xb")
        except BaseException:
            if self.salt_path:  # the log was refused (exists): do not leave a salt behind
                try:
                    os.remove(self.salt_path)
                except OSError:
                    pass
            raise
        self._lock = threading.Lock()
        self._h = _genesis(vehicle, self.run)
        self._count = 0
        self._seq: dict[str, int] = {}
        self._last_t: dict[str, int] = {}
        #: Called by close() before the closing signature, for adapters that still hold data.
        self.on_close: list[Callable[[], None]] = []
        #: Called just before each signature, with the log locked: write out data the signed records speak for.
        self.on_sign: list[Callable[[], None]] = []
        self._dseq = 0
        self._cp = 0
        self._prev_cp: Optional[str] = None
        self._last_cp_count = 0
        self._last_cp_at = clock()
        self._last_stamp_at: Optional[float] = None
        self._closed = False
        self._last_wire: Optional[bytes] = None
        self._stamped_last = False
        self._pool = ThreadPoolExecutor(1, thread_name_prefix="vernot-evidence")
        self._futs: list[Any] = []
        self.stamp_failures = 0
        self.checkpoint_failures = 0
        self.last_error: Optional[str] = None
        self.failed: Optional[str] = None

    def status(self) -> dict[str, Any]:
        return {"records": self._count, "checkpoints": self._cp, "failed": self.failed, "checkpoint_failures": self.checkpoint_failures,
                "stamp_failures": self.stamp_failures, "last_error": self.last_error, "closed": self._closed}

    # ---- recording (hot path: hash, chain, append) ----
    def sample(self, stream: str, data: Union[bytes, bytearray, memoryview], *, t_ns: Optional[int] = None,
               kind: Optional[str] = None, meta: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        """Records one sensor chunk. Returns its reference {stream, seq, sha256} for decisions.
        The data itself is not stored here; keep it (MCAP file, video segment) and re-check it later."""
        if not isinstance(stream, str):
            raise ValueError("stream must be a string")
        sha, size = _digest(data, self.salt), len(data)
        with self._lock:
            seq = self._seq.get(stream, 0)
            if seq > MAX_SEQ:
                raise VernotError("evidence_seq_overflow", f"stream {_s(stream)} reached sequence {seq}; start a new log")
            t_int = time.time_ns() if t_ns is None else int(t_ns)
            t, before = str(t_int), self._last_t.get(stream, 0)
            if not meta and _SAFE.match(stream) and (not kind or _KIND.match(kind)):  # same bytes jcs() would give (tested)
                kd = b'"kind":"%s",' % kind.encode() if kind else b""
                line = (b'{"k":"s",%s"seq":%d,"sha256":"%s","size":%d,"stream":"%s","t":"%s"}' % (kd, seq, sha.encode(), size, stream.encode(), t.encode()))
            else:
                rec: dict[str, Any] = {"k": "s", "stream": stream, "t": t, "sha256": sha, "size": size, "seq": seq}
                if kind:
                    rec["kind"] = kind
                if meta:
                    rec["meta"] = meta
                line = _line(rec)  # refused here, before anything about it is written
            if t_int < before:
                self._append({"k": "j", "stream": stream, "from": str(before), "to": t})
            self._append(None, line)
            self._last_t[stream] = t_int
            self._seq[stream] = seq + 1
            ref = {"stream": stream, "seq": seq, "sha256": sha}
        self._maybe_checkpoint()
        return ref

    def decision(self, inputs: Iterable[dict[str, Any]], *, model: dict[str, Any], plan: Union[bytes, str, None] = None,
                 command: Union[bytes, str, None] = None, t_ns: Optional[int] = None, note: Optional[str] = None) -> dict[str, Any]:
        """Records why the vehicle acted: the sample refs it read (required), the model (name, version, and a
        weights hash if you have one), the planner output and the command sent. Only hashes of plan and
        command are kept. Returns the decision's own ref."""
        def h(x: Union[bytes, str, None]) -> Optional[str]:
            return None if x is None else _digest(x.encode("utf-8") if isinstance(x, str) else x, self.salt)
        refs = []
        for i in inputs:
            if not (isinstance(i, dict) and isinstance(i.get("stream"), str) and isinstance(i.get("seq"), int)
                    and isinstance(i.get("sha256"), str)):
                raise ValueError("each decision input must be a reference returned by sample()")
            refs.append({"stream": i["stream"], "seq": i["seq"], "sha256": i["sha256"]})
        if not refs:
            raise ValueError("a decision must name the samples it was based on")
        with self._lock:
            rec: dict[str, Any] = {"k": "d", "t": str(time.time_ns() if t_ns is None else int(t_ns)), "inputs": refs, "model": model,
                                   "plan_sha256": h(plan), "command_sha256": h(command), "seq": self._dseq}
            if note:
                rec["note"] = note
            self._append(rec)
            self._dseq += 1
            ref = {"stream": "decisions", "seq": rec["seq"]}
        self._maybe_checkpoint()
        return ref

    def gap(self, stream: str, lost: int, *, t_ns: Optional[int] = None, reason: str = "qos_drop") -> None:
        """Records that `lost` messages on `stream` never reached the recorder (a QoS drop, a callback error)."""
        if not isinstance(lost, int) or isinstance(lost, bool) or lost < 1:
            raise ValueError("lost must be a positive integer")
        with self._lock:
            self._append({"k": "g", "stream": stream, "lost": lost, "reason": reason,
                          "t": str(time.time_ns() if t_ns is None else int(t_ns))})
        self._maybe_checkpoint()

    def loss_unknown(self, stream: str, reason: str) -> None:
        """Records that messages on `stream` may be missing and nothing here can tell. The log is then "incomplete"."""
        with self._lock:
            self._append({"k": "g", "stream": stream, "lost": 0, "reason": reason, "t": str(time.time_ns())})
        self._maybe_checkpoint()

    def started_late(self, stream: str) -> None:
        """Records, before the first sample on `stream`, that messages were sent before it. The log is then "started_late"."""
        self.loss_unknown(stream, STARTED_LATE)

    def _fail(self, e: BaseException) -> None:
        self.failed = f"{type(e).__name__}: {e}"
        self.last_error = self.failed

    def _write(self, b: bytes) -> None:
        try:
            self._f.write(b)
        except BaseException as e:  # disk full, I/O error: stop, so nothing is dropped silently
            self._fail(e)
            raise

    def _append(self, rec: Optional[dict[str, Any]], line: Optional[bytes] = None) -> None:
        """Caller holds the lock. The chain moves only after the line is written."""
        if self._closed:
            raise VernotError("evidence_closed", "this recorder was closed")
        if self.failed:
            raise VernotError("evidence_failed", f"recorder stopped after a write failure: {self.failed}")
        if line is None:
            line = _line(rec)  # type: ignore[arg-type]
        self._write(line + b"\n")
        self._h = _step(self._h, line)
        self._count += 1

    # ---- checkpoints ----
    def _due(self) -> bool:
        now = self._clock()
        if now < self._last_cp_at:  # clock stepped back: restart the period instead of stalling
            self._last_cp_at = now
        return now - self._last_cp_at >= self._cp_s or self._count - self._last_cp_count >= self._cp_n

    def _maybe_checkpoint(self) -> None:
        if self._closed or self.failed or not self._due():
            return
        try:
            self.checkpoint(_if_due=True)
        except Exception as e:  # a signing problem never stops the vehicle; it is counted and visible in status()
            self.checkpoint_failures += 1
            self.last_error = f"{type(e).__name__}: {e}"

    def checkpoint(self, *, final: bool = False, _if_due: bool = False) -> Optional[dict[str, Any]]:
        """Signs the chain head now. Returns the checkpoint record, or None if nothing is new."""
        with self._lock:
            if self._closed:
                raise VernotError("evidence_closed", "this recorder was closed")
            if self.failed:
                raise VernotError("evidence_failed", f"recorder stopped after a write failure: {self.failed}")
            if _if_due and not self._due():
                return None
            if not final and self._count == self._last_cp_count and self._cp > 0:
                return None
            for f in self.on_sign:
                f()
            body = {EVIDENCE_KEY: VERSION, "vehicle": self.vehicle, "run": self.run, "cp": self._cp, "count": self._count,
                    "head": self._h.hex(), "prev_cp": self._prev_cp, "salted": self.salt is not None, "final": final}
            msg = {"id": fresh_id("evd"), "type": "agent_output", "content": jcs(body), "confidence": None,
                   "timestamp": iso_ms(self.v.now_ms()), "signature": "", "metadata": {}}
            env = self.v.sign(msg, self.to)  # type: ignore[arg-type]
            wire = _wire(env)
            rec = {"k": "c", "envelope": env}
            self._write(jcs(rec).encode("utf-8") + b"\n")
            try:
                self._f.flush()
                if self.fsync:
                    os.fsync(self._f.fileno())
            except BaseException as e:
                self._fail(e)
                raise
            self._prev_cp = hashlib.sha256(wire).hexdigest()
            self._last_cp_count, self._last_cp_at = self._count, self._clock()
            n, self._cp = self._cp, self._cp + 1
            stamp = self.stamper is not None and (self._last_stamp_at is None or self._clock() - self._last_stamp_at >= self._stamp_s)
            if stamp:
                self._last_stamp_at = self._clock()
            self._last_wire, self._stamped_last = wire, stamp
        if stamp:
            self._futs.append(self._pool.submit(self._stamp, n, wire))
        return rec

    def _stamp(self, n: int, wire: bytes) -> None:
        try:
            pk = self.v.identity.public_key
            if getattr(self.stamper, "mode", "") == "background" and hasattr(self.stamper, "submit"):
                out = self.stamper.submit(wire, signer_public_key=pk).result()  # type: ignore[union-attr]
            else:
                out = self.stamper.stamp(wire, signer_public_key=pk)  # type: ignore[union-attr]
            d: dict[str, Any] = {"status": out.status}
            if out.receipt is not None:
                d["receipt"] = out.receipt
            if out.reason:
                d["reason"] = out.reason
        except Exception as e:  # a stamp problem never stops the vehicle
            d = {"status": "error", "reason": str(e)}
        if d["status"] != "stamped":
            self.stamp_failures += 1
        with self._lock:
            if not getattr(self._f, "closed", False) and not self.failed:
                try:
                    self._f.write(jcs({"k": "t", "cp": n, "stamp": d}).encode("utf-8") + b"\n")
                    self._f.flush()
                except Exception as e:
                    self._fail(e)

    def close(self, timeout: Optional[float] = 30.0) -> dict[str, Any]:
        """Signs the closing checkpoint, stamps it (so the receipt covers everything), waits, closes the log.
        Raises if the log could not be closed properly; the file is then reported "unfinished"."""
        if self._closed:
            return {"records": self._count, "checkpoints": self._cp, "stamp_failures": self.stamp_failures}
        for f in self.on_close if not self.failed else ():
            f()
        try:
            self.checkpoint(final=True)
        except BaseException:
            with self._lock:
                self._closed = True
                try:
                    self._f.close()
                except Exception:
                    pass
            self._pool.shutdown(wait=False)
            raise
        with self._lock:
            need = self.stamper is not None and not self._stamped_last
            n, wire = self._cp - 1, self._last_wire
            self._closed = True
        if need and wire is not None:
            self._futs.append(self._pool.submit(self._stamp, n, wire))
        for f in self._futs:
            f.result(timeout)
        self._pool.shutdown(wait=True)
        with self._lock:
            self._f.close()
        if self.failed:
            raise VernotError("evidence_failed", f"write failed while closing: {self.failed}")
        return {"records": self._count, "checkpoints": self._cp, "stamp_failures": self.stamp_failures}


# ---- reading ----
def _no_dups(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    d: dict[str, Any] = {}
    for k, v in pairs:
        if k in d:
            raise ValueError("duplicate key")
        d[k] = v
    return d


def _bad_const(_: str) -> Any:
    raise ValueError("NaN/Infinity")


def _small_int(s: str) -> int:
    if len(s) > 17:
        raise ValueError("integer too large")
    return int(s)


def _is_int(x: Any) -> bool:
    return isinstance(x, int) and not isinstance(x, bool) and 0 <= x <= 2**53 - 1


def _check_shape(r: dict[str, Any]) -> Optional[str]:
    k = r.get("k")
    keys = set(r)
    if k == "s":
        if not (keys - {"kind", "meta"} == {"k", "stream", "t", "sha256", "size", "seq"}):
            return "sample has unexpected or missing fields"
        if not (isinstance(r["stream"], str) and isinstance(r["t"], str) and _NS.match(r["t"]) and isinstance(r["sha256"], str)
                and _HEX64.match(r["sha256"]) and _is_int(r["size"]) and _is_int(r["seq"])):
            return "sample fields have the wrong types"
        if "kind" in r and not isinstance(r["kind"], str) or "meta" in r and not isinstance(r["meta"], dict):
            return "sample kind/meta have the wrong types"
    elif k == "d":
        if not (keys - {"note"} == {"k", "t", "inputs", "model", "plan_sha256", "command_sha256", "seq"}):
            return "decision has unexpected or missing fields"
        if not (isinstance(r["t"], str) and _NS.match(r["t"]) and _is_int(r["seq"]) and isinstance(r["model"], dict)
                and isinstance(r["inputs"], list) and r["inputs"]):
            return "decision fields have the wrong types or no inputs"
        for f in ("plan_sha256", "command_sha256"):
            if r[f] is not None and not (isinstance(r[f], str) and _HEX64.match(r[f])):
                return "decision hash is malformed"
        for i in r["inputs"]:
            if not (isinstance(i, dict) and set(i) == {"stream", "seq", "sha256"} and isinstance(i["stream"], str) and _is_int(i["seq"])
                    and isinstance(i["sha256"], str) and _HEX64.match(i["sha256"])):
                return "decision input is malformed"
        if "note" in r and not isinstance(r["note"], str):
            return "decision note is not text"
    elif k == "g":
        if keys != {"k", "stream", "lost", "reason", "t"}:
            return "gap has unexpected or missing fields"
        if not (isinstance(r["stream"], str) and _is_int(r["lost"]) and isinstance(r["reason"], str)
                and isinstance(r["t"], str) and _NS.match(r["t"])):
            return "gap fields have the wrong types"
    elif k == "j":
        if not (keys == {"k", "stream", "from", "to"} and isinstance(r["stream"], str)
                and all(isinstance(r[x], str) and _NS.match(r[x]) for x in ("from", "to"))):
            return "clock step is malformed"
    elif k == "c":
        if keys != {"k", "envelope"} or not isinstance(r["envelope"], dict):
            return "checkpoint has no envelope"
    elif k == "t":
        if keys != {"k", "cp", "stamp"} or not _is_int(r["cp"]) or not isinstance(r["stamp"], dict):
            return "stamp line is malformed"
    else:
        return "unknown record kind"
    return None


_FAST = re.compile(rb'\{"k":"s",(?:"kind":"([A-Za-z0-9_\-]{1,20})",)?"seq":(0|[1-9][0-9]{0,15}),"sha256":"([0-9a-f]{64})","size":(0|[1-9][0-9]{0,15}),'
                   rb'"stream":"([A-Za-z0-9_/.:\-]{1,60})","t":"([0-9]{1,19})"\}\Z')


def _parse_line(ln: bytes) -> dict[str, Any]:
    """One strict JSONL record: UTF-8, no duplicate keys, no NaN/Infinity, small ints, and exactly the canonical bytes."""
    if len(ln) > MAX_LINE:
        raise ValueError(f"line of {len(ln)} bytes is over the {MAX_LINE} limit")
    m = _FAST.match(ln)  # plain sample: exactly the canonical bytes, no JSON parser needed
    if m:
        r0 = {"k": "s", "seq": int(m[2]), "sha256": m[3].decode(), "size": int(m[4]), "stream": m[5].decode(), "t": m[6].decode()}
        if m[1]:
            r0["kind"] = m[1].decode()
        return r0
    r = json.loads(ln.decode("utf-8"), object_pairs_hook=_no_dups, parse_constant=_bad_const, parse_int=_small_int)
    if not isinstance(r, dict):
        raise ValueError("not an object")
    if jcs(r).encode("utf-8") != ln:
        raise ValueError("not canonical JSON (whitespace, key order, number form or escapes differ from what was signed)")
    err = _check_shape(r)
    if err:
        raise ValueError(err)
    return r


TORN = " (torn last line)"
STARTED_LATE = "started_late"  # the reason in a record written before a stream's first sample


def iter_log(path: str, max_line: int = MAX_LINE) -> Iterator[tuple[int, Optional[dict[str, Any]], Optional[bytes], Optional[str]]]:
    """Streams a log: (line number, record or None, raw line bytes, problem or None). Memory is one line at a time.
    A line over max_line is skipped without being held in memory."""
    with open(path, "rb") as f:
        n = 0
        while True:
            ln = f.readline(max_line + 2)
            if not ln:
                return
            n += 1
            if len(ln) > max_line + 1 and not ln.endswith(b"\n"):
                while True:  # drain the rest of an over-long line in pieces
                    more = f.readline(1 << 20)
                    if not more or more.endswith(b"\n"):
                        break
                yield n, None, None, f"line {n}: over {max_line} bytes"
                continue
            torn = not ln.endswith(b"\n")
            raw = ln[:-1] if not torn else ln
            try:
                if torn:
                    raise ValueError("torn last line (no newline)")
                r = _parse_line(raw)
            except RecursionError:
                yield n, None, raw, f"line {n}: nested too deep"
                continue
            except Exception as e:
                yield n, None, raw, f"line {n}: unreadable ({_s(e, 90)})" + (TORN if torn else "")
                continue
            yield n, r, raw, None


def read_log(path: str) -> tuple[list[dict[str, Any]], list[str]]:
    """Reads a whole log into memory (small logs and tests; use iter_log for big ones). Returns (records, problems)."""
    out, problems = [], []
    for _n, r, _raw, p in iter_log(path):
        if p:
            problems.append(p)
        elif r is not None:
            out.append(r)
    return out, problems


class Sample:
    """What the verifier keeps of a sample record (dict-style access for callers)."""
    __slots__ = ("stream", "seq", "sha256", "size", "t", "kind", "index")

    def __init__(self, r: dict[str, Any], index: int = 0) -> None:
        self.index = index  # among all records: the signatures cover the first `signed_count` of them
        self.stream, self.seq, self.sha256, self.size, self.t, self.kind = r["stream"], r["seq"], r["sha256"], r["size"], r["t"], r.get("kind")

    def get(self, k: str, d: Any = None) -> Any:
        return getattr(self, k, d) if k in self.__slots__ else d

    def __getitem__(self, k: str) -> Any:
        return getattr(self, k)


@dataclass
class EvidenceReport:
    #: ok: no tampering or damage found in what the log holds. Read `clean` / `status` for "signed to the end, nothing missing".
    ok: bool
    problems: list[str] = field(default_factory=list)
    signer: str = ""
    vehicle: str = ""
    run: str = ""
    records: int = 0
    checkpoints: int = 0
    #: Records covered by a verified signed checkpoint, and by a verified receipt.
    signed_count: int = 0
    stamped_count: int = 0
    stamped_at: Optional[str] = None
    #: Records after the last signed checkpoint: written, but not yet signed (a crash can leave some).
    unsigned_tail: int = 0
    data_checked: int = 0
    data_missing: int = 0
    #: True when a verified closing checkpoint ends the log, covering every record.
    closed: bool = False
    #: "complete" (signed to the end, no loss known or suspected), "started_late" (the same from the first message of each
    #: stream on, but some streams were joined after their first message: see `started_late`), "incomplete" (signed to the end, but messages were
    #: lost or a loss could not be ruled out), "unfinished" (crashed, cut or still open) or "invalid" (tamper or damage found).
    status: str = "invalid"
    #: Messages the recorder was told were lost (QoS drops, callback errors), in total and by stream.
    lost: int = 0
    lost_by_stream: dict[str, int] = field(default_factory=dict)
    #: Streams where messages may be missing and the recorder could not tell, with its reason.
    loss_unknown: dict[str, str] = field(default_factory=dict)
    #: Streams joined after their publisher's first message, with the time (ns) of the first sample here. Nothing is known
    #: about what was sent before it.
    started_late: dict[str, int] = field(default_factory=dict)
    #: Times the recording machine's clock was set back, as (stream or "checkpoint", nanoseconds). Written by the recorder, so not a change to the log.
    clock_steps: list[tuple[str, int]] = field(default_factory=list)
    #: First place the chain broke: record indexes (0-based) of the window, and the log lines they sit on.
    bad_from: Optional[int] = None
    bad_to: Optional[int] = None
    bad_lines: Optional[tuple[int, int]] = None
    #: Decision inputs older than the bounded window when keep_samples=False (their hashes were not re-checked).
    inputs_unchecked: int = 0
    torn_tail: bool = False
    #: True when the log's signed checkpoints say its hashes are salted (data re-checks then need the salt).
    salted: bool = False
    #: (stream, seq) -> Sample for every sample in the log, for checking files such as MCAP (keep_samples=True).
    samples: dict[tuple[str, int], Sample] = field(default_factory=dict)

    @property
    def clean(self) -> bool:
        """Signed to the end, nothing wrong, nothing missing. A cut or crashed log is never clean, nor one with lost messages."""
        return self.intact and not self.lost and not self.loss_unknown and not self.started_late

    @property
    def intact(self) -> bool:
        """Signed to the end and nothing wrong. Messages can still be missing: read `lost`, `loss_unknown` and `started_late`."""
        return self.ok and self.closed and self.unsigned_tail == 0


def verify_evidence(log: Union[str, list[dict[str, Any]]], peers: Union[Iterable[KeyRecord], KeyResolver], *,
                    vehicle: Optional[str] = None, run: Optional[str] = None, signer: Optional[str] = None,
                    data: Optional[Callable[[str, int], Optional[bytes]]] = None,
                    salt: Union[bytes, str, "os.PathLike[str]", None] = None,
                    receipt_resolver: Optional[KeyResolver] = None, receipt_logs: Optional[list[TrustedLog]] = None,
                    require_stamped: bool = False, require_data: bool = False, require_closed: bool = False,
                    max_future_s: Optional[float] = None, keep_samples: bool = True, window: int = 4096) -> EvidenceReport:
    """Recomputes the chain, checks every checkpoint signature and link, and every decision input.

    peers pins who may sign: only those keys verify. run= and signer= pin this drive and this key (pass what you
    expect; a genuine old log or another vehicle's log fails). data(stream, seq) -> bytes re-hashes the real
    chunks (salt= if the recorder used one). keep_samples=False streams a log of any size in bounded memory
    (decision inputs are then checked against the last `window` samples per stream).
    max_future_s flags sample times later than the signing checkpoint's clock (for logs that use wall time).
    Streams the log; never raises on bad input: it reports."""
    resolver: KeyResolver = peers if hasattr(peers, "resolve") else StaticKeyResolver(peers)  # type: ignore[arg-type]
    rep = EvidenceReport(ok=False)
    problems: list[str] = []
    extra = [0]

    def prob(msg: str) -> None:
        if len(problems) < MAX_PROBLEMS:
            problems.append(msg)
        else:
            extra[0] += 1

    def finish() -> EvidenceReport:
        if extra[0]:
            problems.append(f"... and {extra[0]} more problems")
        rep.problems = problems
        rep.ok = not problems
        rep.unsigned_tail = rep.records - rep.signed_count
        rep.status = "invalid" if [p for p in problems if not (rep.torn_tail and p.endswith(TORN) and p.startswith("line "))] else ("unfinished" if not rep.intact else "complete" if rep.clean else "incomplete" if rep.lost or rep.loss_unknown else "started_late")
        return rep

    def source() -> Iterator[tuple[int, Optional[dict[str, Any]], Optional[bytes], Optional[str]]]:
        if isinstance(log, str):
            yield from iter_log(log)
        else:
            for i, r in enumerate(log):
                try:
                    yield i + 1, r, jcs(r).encode("utf-8"), None
                except Exception as e:
                    yield i + 1, None, None, f"record {i + 1}: unreadable ({_s(e, 60)})"

    # first signed checkpoint names the vehicle and the run; read it before the main pass
    first_body: Optional[dict[str, Any]] = None
    for _n, r, _raw, p in source():
        if r is not None and r["k"] == "c":
            try:
                env = r["envelope"]
                res = verify_envelope(env, VerifyOptions(resolver, _NoReplayWindow(), [env.get("key_id", "")]))
                if res.verified:
                    first_body = json.loads(res.msg["content"])
            except Exception:
                first_body = None
            break
    veh = vehicle if vehicle is not None else (first_body or {}).get("vehicle")
    rn = (first_body or {}).get("run")
    salted = bool((first_body or {}).get("salted"))
    rep.salted = salted
    if not isinstance(veh, str):
        veh = None
    if not isinstance(rn, str):
        rn = None
    if veh is None:
        prob("no vehicle id: log has no checkpoint that verifies; pass vehicle=")
        return finish()
    if rn is None:
        prob("no run id: the first checkpoint does not verify")
        rn = ""
    if run is not None and rn != run:
        prob(f"run id {_s(rn)} is not the expected run {_s(run)}: not this drive's log")
    rep.vehicle, rep.run = veh, rn
    try:
        salt = load_salt(salt)
    except (OSError, ValueError) as e:
        prob(f"salt unreadable: {_s(e, 90)}")
        salt = None
    if salt is not None and not salted:
        prob("a salt was given but the log is not salted")
    if data is not None and salted and salt is None:
        prob("log is salted: data cannot be re-checked without its salt (pass salt= bytes or the .salt sidecar path); drop data= to verify chain and signatures only")
        data = None
    use_salt = salt if salted else None

    h = _genesis(veh, rn)
    count = 0
    seen: dict[str, int] = {}
    lastt: dict[str, int] = {}
    steps: dict[str, tuple[int, int]] = {}
    win: dict[str, dict[int, str]] = {}
    dseq = 0
    ncp, prev_cp = 0, None
    last_ok_count, last_ok_line = 0, 0
    last_cp_ms: Optional[int] = None
    seg_max_t = 0
    seg_max_at = 0
    closed_at: Optional[int] = None
    cp_wire: dict[int, bytes] = {}
    cp_count: dict[int, int] = {}
    stamps: list[tuple[int, dict[str, Any]]] = []
    broken = False
    clock: list[tuple[int, str, int]] = []

    def mark(a: int, b: int, la: int, lb: int) -> None:
        if rep.bad_from is None:
            rep.bad_from, rep.bad_to, rep.bad_lines = a, b, (la, lb)

    for lineno, r, raw, p in source():
        if p:
            if p.endswith(TORN):
                rep.torn_tail = True
            prob(p)
            if raw is not None and not r:  # an unreadable line may have been a record: the chain cannot be trusted past it
                mark(count, count, lineno, lineno)
            continue
        assert r is not None and raw is not None
        k = r["k"]
        if closed_at is not None and k != "t":
            prob(f"line {lineno}: {('record' if k != 'c' else 'checkpoint')} after the closing checkpoint")
            mark(count, count, lineno, lineno)
        if k in ("s", "d", "g", "j"):
            idx = count
            if k == "s":
                s, q = r["stream"], r["seq"]
                if s not in seen and len(seen) >= 100_000:
                    prob(f"record {idx} (line {lineno}): more than 100000 streams")
                elif q != seen.get(s, 0):
                    prob(f"record {idx} (line {lineno}): stream {_s(s)} seq {q}, expected {seen.get(s, 0)}: a chunk was removed, added or reordered")
                    mark(idx, idx, lineno, lineno)
                seen[s] = q + 1
                t = int(r["t"])
                if rep.started_late.get(s) == 0:
                    rep.started_late[s] = t
                step = steps.pop(s, None)
                if t < lastt.get(s, 0) and step != (lastt[s], t):
                    prob(f"record {idx} (line {lineno}): stream {_s(s)} goes back in time")
                    mark(idx, idx, lineno, lineno)
                lastt[s] = t
                if t > seg_max_t:
                    seg_max_t, seg_max_at = t, idx
                if keep_samples:
                    rep.samples[(s, q)] = Sample(r, idx)
                else:
                    w = win.setdefault(s, {})
                    w[q] = r["sha256"]
                    if len(w) > window:
                        w.pop(next(iter(w)))
                if data is not None:
                    b = data(s, q)
                    if b is None:
                        rep.data_missing += 1
                    else:
                        rep.data_checked += 1
                        if _digest(b, use_salt) != r["sha256"] or len(b) != r["size"]:
                            prob(f"record {idx} (line {lineno}): {_s(s)}#{q} data does not match its hash")
                            mark(idx, idx, lineno, lineno)
            elif k == "d":
                if r["seq"] != dseq:
                    prob(f"record {idx} (line {lineno}): decision seq {r['seq']}, expected {dseq}")
                    mark(idx, idx, lineno, lineno)
                dseq += 1
                for i in r["inputs"]:
                    key = (i["stream"], i["seq"])
                    ref = rep.samples.get(key)
                    if keep_samples:
                        have = ref.sha256 if ref is not None else None
                    elif i["seq"] < seen.get(i["stream"], 0):
                        have = win.get(i["stream"], {}).get(i["seq"])
                        if have is None:
                            rep.inputs_unchecked += 1
                            continue
                    else:
                        have = None
                    if have is None:
                        prob(f"decision {r['seq']}: input {_s(i['stream'])}#{i['seq']} is not an earlier record")
                        mark(idx, idx, lineno, lineno)
                    elif have != i["sha256"]:
                        prob(f"decision {r['seq']}: input {_s(i['stream'])}#{i['seq']} hash differs from the record")
                        mark(idx, idx, lineno, lineno)
            elif k == "j":
                steps[r["stream"]] = (int(r["from"]), int(r["to"]))
                clock.append((idx, r["stream"], int(r["from"]) - int(r["to"])))
            elif not r["lost"]:
                if r["reason"] == STARTED_LATE and not seen.get(r["stream"]):  # only before the stream's first sample
                    rep.started_late.setdefault(r["stream"], 0)
                else:
                    rep.loss_unknown.setdefault(r["stream"], r["reason"])
            else:
                rep.lost += r["lost"]
                rep.lost_by_stream[r["stream"]] = rep.lost_by_stream.get(r["stream"], 0) + r["lost"]
            h = _step(h, raw)
            count += 1
        elif k == "c":
            env = r["envelope"]
            kid = env.get("key_id", "") if isinstance(env.get("key_id", ""), str) else ""
            try:
                wire = _wire(env)
                res = verify_envelope(env, VerifyOptions(resolver, _NoReplayWindow(), [kid]))  # type: ignore[arg-type]
            except Exception:
                prob(f"checkpoint {ncp} (line {lineno}): unreadable")
                continue
            if not res.verified:
                prob(f"checkpoint {ncp} (line {lineno}): signature {res.reject_reason or 'not verified'}")
                mark(last_ok_count, max(count - 1, last_ok_count), last_ok_line + 1, lineno)
                continue
            rep.signer = rep.signer or res.key_id
            if res.key_id != rep.signer:
                prob(f"checkpoint {ncp}: signed by a different key")
            if signer is not None and res.key_id != signer:
                prob(f"checkpoint {ncp}: signed by {_s(res.key_id)}, not the expected key")
            try:
                b = json.loads(res.msg["content"])
                if not isinstance(b, dict):
                    b = {}
            except Exception:
                b = {}
            if b.get(EVIDENCE_KEY) != VERSION or b.get("vehicle") != veh or b.get("run") != rn:
                prob(f"checkpoint {ncp}: not this drive's evidence checkpoint")
            if b.get("cp") != ncp:
                prob(f"checkpoint {ncp}: numbered {b.get('cp')}: a checkpoint was removed or reordered")
            if b.get("prev_cp") != prev_cp:
                prob(f"checkpoint {ncp}: does not follow the previous checkpoint")
            try:
                ms = parse_ts(res.msg["timestamp"])
            except Exception:
                ms = None
            if ms is not None:
                if last_cp_ms is not None and ms < last_cp_ms:
                    clock.append((-1, "checkpoint", (last_cp_ms - ms) * 1_000_000))  # signed and chained: the machine's clock, not an edit
                last_cp_ms = ms
                if max_future_s is not None and seg_max_t > ms * 1_000_000 + int(max_future_s * 1e9):
                    prob(f"checkpoint {ncp}: record {seg_max_at} has a time {(seg_max_t - ms * 1_000_000) / 1e9:.0f} s after the signing clock")
                    mark(seg_max_at, seg_max_at, lineno, lineno)
            seg_max_t = 0
            n = b.get("count")
            if n != count:
                prob(f"checkpoint {ncp} (line {lineno}): names {n} records, log holds {count} at this point: records were removed or added")
                mark(last_ok_count, max(count - 1, last_ok_count), last_ok_line + 1, lineno)
                broken = True
            elif b.get("head") != h.hex():
                prob(f"checkpoint {ncp} (line {lineno}): chain head differs at record {n}: the log was changed in records "
                     f"{last_ok_count} to {count - 1} (lines {last_ok_line + 1} to {lineno - 1})" if not broken else
                     f"checkpoint {ncp} (line {lineno}): chain head differs at record {n} (after the first break)")
                mark(last_ok_count, max(count - 1, last_ok_count), last_ok_line + 1, lineno - 1)
                broken = True
            else:
                rep.signed_count = max(rep.signed_count, n)
                last_ok_count, last_ok_line = count, lineno
                if b.get("final") is True:
                    closed_at = count
            if receipt_resolver is not None:
                cp_wire[ncp] = wire
            cp_count[ncp] = n if isinstance(n, int) else 0
            prev_cp = hashlib.sha256(wire).hexdigest()
            ncp += 1
        else:
            stamps.append((r["cp"], r["stamp"]))
    rep.records, rep.checkpoints = count, ncp
    rep.clock_steps = [(s, d) for at, s, d in clock if at < rep.signed_count][:MAX_PROBLEMS]
    rep.closed = closed_at is not None and closed_at == count and rep.signed_count == count and not broken
    if receipt_resolver is not None:
        for n, st in stamps:
            if "receipt" not in st:
                continue
            if n not in cp_wire:
                prob(f"stamp for checkpoint {n}, which is not in the log")
                continue
            try:
                rv = verify_receipt(st["receipt"], cp_wire[n], receipt_resolver, list(receipt_logs or []), signer_resolver=resolver)
            except Exception:
                rv = None
            if rv is None or not rv.ok:
                prob(f"checkpoint {n}: receipt {getattr(rv, 'reason', 'invalid')}")
            elif cp_count[n] >= rep.stamped_count:
                rep.stamped_count, rep.stamped_at = cp_count[n], rv.trusted_time
    elif require_stamped:
        prob("require_stamped needs receipt_resolver")
    if require_stamped and receipt_resolver is not None and rep.stamped_count == 0:
        prob("no checkpoint carries a receipt that verifies")
    if require_data and (data is None or rep.data_missing):
        prob(f"{rep.data_missing} chunks were not provided")
    if require_closed and not rep.closed:
        prob("log has no closing checkpoint: it is unfinished or its tail was cut")
    return finish()
