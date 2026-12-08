# SPDX-License-Identifier: Apache-2.0
"""A signed, hash-chained record of what an agent did, for framework drop-ins (LangChain, OpenAI Agents).

Each tool call, tool result, handoff and final answer becomes one VERNOT message signed by the
agent's key. Every message carries the trail id, its sequence number and the SHA-256 of the
previous message's wire, so an edited, dropped or reordered record shows up in verify_trail.
With a Stamper, each wire is also stamped into a receipt log.

    trail = Trail(Vernot(me, []), path="trail.jsonl")
    ... the framework drop-in calls trail.call / trail.result / trail.output ...
    report = verify_trail(load_trail("trail.jsonl"), [public_record(me)])
"""
from __future__ import annotations

import json
import os
import threading
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Hashable, Iterable, Literal, Optional, Union

from .bindings import signed_content
from .jcs import jcs
from .message import VernotError, iso_ms, parse_ts
from .sdk import Vernot, fresh_id
from .stamp import StampOutcome, Stamper
from .verify import (
    KeyRecord, KeyResolver, ReplayGuard, StaticKeyResolver, VerifyOptions, from_envelope, sha256_hex, verify_envelope,
)

__all__ = ["Trail", "TrailReport", "verify_trail", "load_trail", "jsonable"]

TRAIL_KEY = "vernot_trail"
StampMode = Literal["best_effort", "required"]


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


class Trail:
    """Signs and chains an agent's actions. Thread safe: tools that run in parallel are recorded in call order.

    to: who the records are addressed to (an auditor's key_id). Default: the agent's own key_id.
    path: a JSONL file to append records to. Records are also kept in `records`.
    stamper: stamp every record. stamp="best_effort" stamps in the background and never holds up
    the agent; stamp="required" waits, and raises VernotError("stamp_failed") when a record could
    not be stamped, so the framework stops before the tool runs.
    """

    def __init__(self, v: Vernot, to: Optional[str] = None, path: Optional[str] = None,
                 stamper: Optional[Stamper] = None, stamp: StampMode = "best_effort", trail_id: Optional[str] = None,
                 keep: bool = True):
        if stamp not in ("best_effort", "required"):
            raise ValueError("stamp must be 'best_effort' or 'required'")
        if stamper is not None and v.format != "binary":
            raise ValueError("stamping needs the binary format (Vernot(..., format='binary'))")
        self.v, self.to = v, to or v.identity.key_id
        self.path, self.stamper, self.stamp_mode = path, stamper, stamp
        self.trail_id = trail_id or fresh_id("trail")
        self.keep = keep
        self.records: list[dict[str, Any]] = []
        self._lock = threading.Lock()
        self._seq = 0
        self._prev = ""
        self._open: dict[Hashable, str] = {}  # framework call key -> signed id of the call
        self._pool = ThreadPoolExecutor(1, thread_name_prefix="vernot-trail") if stamper and stamp == "best_effort" else None
        self._futures: list[Future] = []

    # ─── what the drop-ins call ───────────────────────────────────────────

    def call(self, key: Hashable, name: str, arguments: Any) -> dict[str, Any]:
        """Records a tool call. `key` is the framework's id for this call, used to pair the result."""
        args = jsonable(arguments)
        if not isinstance(args, dict):
            args = {"input": args}
        body = jcs({"name": str(name), "arguments": args})
        vid = fresh_id("call")
        rec = self._append("tool_call", signed_content(body), {}, vid)
        with self._lock:
            self._open[key] = vid
        return rec

    def result(self, key: Hashable, output: Any, is_error: bool = False) -> dict[str, Any]:
        """Records the result of the call recorded under `key`."""
        with self._lock:
            call_id = self._open.pop(key, "")
        body = jcs({"output": jsonable(output), "isError": bool(is_error)})
        return self._append("tool_result", signed_content(body), {"in_reply_to": call_id} if call_id else {}, fresh_id("res"))

    def handoff(self, from_agent: str, to_agent: str) -> dict[str, Any]:
        return self._append("handoff", jcs({"from": str(from_agent), "to": str(to_agent)}), {}, fresh_id("handoff"))

    def output(self, output: Any, agent: str = "") -> dict[str, Any]:
        """Records an agent's final answer."""
        body = {"output": jsonable(output)}
        if agent:
            body["agent"] = agent
        return self._append("agent_output", signed_content(jcs(body)), {}, fresh_id("out"))

    def flush(self, timeout: Optional[float] = None) -> None:
        """Waits for background stamps and file writes."""
        with self._lock:
            fs, self._futures = self._futures, []
        for f in fs:
            f.result(timeout)

    def close(self) -> None:
        self.flush()
        if self._pool:
            self._pool.shutdown(wait=True)

    def __enter__(self) -> "Trail":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    # ─── internals ────────────────────────────────────────────────────────

    def _append(self, kind: str, content: str, extra_meta: dict[str, Any], vid: str) -> dict[str, Any]:
        with self._lock:
            seq, prev = self._seq, self._prev
            ts = iso_ms(self.v.now_ms())
            msg = {"id": vid, "type": kind, "content": content, "confidence": None, "timestamp": ts, "signature": "",
                   "metadata": {**extra_meta, TRAIL_KEY: {"id": self.trail_id, "seq": seq, "prev": prev}}}
            env = self.v.sign(msg, self.to)  # type: ignore[arg-type]
            wire_hash = sha256_hex(_wire_bytes(env))
            self._seq, self._prev = seq + 1, wire_hash
            rec: dict[str, Any] = {"trail": self.trail_id, "seq": seq, "kind": kind, "signed_at": ts,
                                   "wire_sha256": wire_hash, "envelope": env}
            if self.stamper and self.stamp_mode == "required":
                out = self.stamper.stamp(from_envelope(env))
                rec["stamp"] = _stamp_json(out)
                if out.status != "stamped":
                    # The chain already moved on, so a retry starts from this record's hash.
                    self._write(rec)
                    raise VernotError("stamp_failed", out.reason or out.status)
                self._write(rec)
            elif self._pool:
                self._futures.append(self._pool.submit(self._stamp_then_write, rec))
            else:
                self._write(rec)
            return rec

    def _stamp_then_write(self, rec: dict[str, Any]) -> None:
        try:
            out = self.stamper.stamp(from_envelope(rec["envelope"]))  # type: ignore[union-attr]
            rec["stamp"] = _stamp_json(out)
        except Exception as e:  # best effort: a stamp problem never stops the agent
            rec["stamp"] = {"status": "error", "reason": str(e)}
        with self._lock:
            self._write(rec)

    def _write(self, rec: dict[str, Any]) -> None:
        if self.keep:
            self.records.append(rec)
        if self.path:
            with open(self.path, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec, separators=(",", ":"), ensure_ascii=False) + "\n")
                f.flush()
                os.fsync(f.fileno())


def _wire_bytes(env: dict[str, Any]) -> bytes:
    if env.get("format") == "SJ1":
        return jcs(env).encode("utf-8")
    return from_envelope(env)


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


def load_trail(path: str) -> list[dict[str, Any]]:
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def verify_trail(records: Iterable[dict[str, Any]], peers: Union[Iterable[KeyRecord], KeyResolver],
                 to: Optional[str] = None) -> TrailReport:
    """Checks every signature, the chain (sequence and previous hash) and the call/result pairing.

    peers: the agent's public record (or a resolver). to: who the records were addressed to;
    default, the signer itself. Like archive mode in the TypeScript verifier: no replay window
    (each record's signed time is used for that check), and the key must be active now, so a
    trail signed by a key that was later revoked or expired no longer verifies.
    """
    resolver: KeyResolver = peers if hasattr(peers, "resolve") else StaticKeyResolver(peers)  # type: ignore[arg-type]
    recs = sorted(records, key=lambda r: r.get("seq", -1))
    rep = TrailReport(ok=False, records=len(recs))
    trail_id, prev, signer = None, "", ""
    seen_ids: set[str] = set()
    calls: dict[str, bool] = {}  # call id -> answered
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
        kid = env.get("key_id", "") if isinstance(env, dict) else ""
        # The replay window is judged at the record's own time; key status (opts.now) at now.
        opts = VerifyOptions(resolver, ReplayGuard(now=lambda ts=ts: ts), [to or kid])
        r = verify_envelope(env, opts)
        if not r.verified:
            rep.problems.append(f"{where}: {r.reject_reason}")
            break
        m = r.msg
        meta = m["metadata"].get(TRAIL_KEY) or {}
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
        if m["id"] in seen_ids:
            rep.problems.append(f"{where}: message id used twice")
        seen_ids.add(m["id"])
        if m["type"] == "tool_call":
            calls[m["id"]] = False
        elif m["type"] == "tool_result":
            ref = m["metadata"].get("in_reply_to")
            if ref not in calls:
                rep.problems.append(f"{where}: result for a call that is not in the trail")
            elif calls[ref]:
                rep.problems.append(f"{where}: second result for one call")
            else:
                calls[ref] = True
        prev = wire_hash
    rep.signer = signer
    rep.unanswered_calls = [c for c, done in calls.items() if not done]
    rep.ok = not rep.problems
    return rep
