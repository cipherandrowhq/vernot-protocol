# SPDX-License-Identifier: Apache-2.0
"""Session stamps: two receipts cover a whole session or stream. Same chain as the TypeScript SDK.

start() signs an opening message; add() hash chains each message the session sends or receives,
locally and with no network; end() signs a closing message naming the message count and the
chain head. The opening and closing messages are stamped on a background thread, so the loop
never waits on the service. verify_session checks a list of messages against them: a changed,
missing, added or reordered message changes the head and fails. It proves which messages the
session held; verify each message's own signature as usual.

Chain: h0 = SHA-256(opening wire); h(i) = SHA-256(h(i-1) || SHA-256(message i bytes)). Message
bytes are the binary wire, or the JCS of a readable signed JSON (SJ1) envelope.

    s = SessionStamper(v, stamper=stamper)
    s.start()
    for env in messages: s.add(env)
    s.end()
    proof = s.flush()          # waits for both stamps
    report = verify_session(proof, messages, [public_record(me)], receipt_resolver=..., receipt_logs=...)
"""
from __future__ import annotations

import base64
import hashlib
import json
import threading
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional, Union

from .jcs import jcs
from .message import VernotError, iso_ms, parse_ts
from .receipts import TrustedLog, verify_receipt
from .sdk import Vernot, fresh_id
from .stamp import Stamper, queue_stamp
from .verify import KeyRecord, KeyResolver, StaticKeyResolver, VerifyOptions, from_envelope, verify_envelope

__all__ = ["SessionStamper", "SessionReport", "verify_session", "session_head", "SESSION_KEY"]

SESSION_KEY = "vernot_session"

SessionMessage = Union[bytes, str, dict]


def _bytes(x: SessionMessage) -> bytes:
    if isinstance(x, (bytes, bytearray)):
        return bytes(x)
    if isinstance(x, str):
        return base64.urlsafe_b64decode(x + "=" * (-len(x) % 4))
    if isinstance(x, dict) and x.get("format") == "SJ1":
        return jcs(x).encode("utf-8")
    return from_envelope(x)


def _step(h: bytes, msg: bytes) -> bytes:
    return hashlib.sha256(h + hashlib.sha256(msg).digest()).digest()


def session_head(start: SessionMessage, messages: Iterable[SessionMessage]) -> str:
    """The chain head over `messages`, starting from the opening message's bytes."""
    h = hashlib.sha256(_bytes(start)).digest()
    for m in messages:
        h = _step(h, _bytes(m))
    return h.hex()


def _stamp_json(out: Any) -> dict[str, Any]:
    d: dict[str, Any] = {"status": out.status}
    if out.receipt is not None:
        d["receipt"] = out.receipt
    if out.id:
        d["id"] = out.id
    if out.reason:
        d["reason"] = out.reason
    return d


class SessionStamper:
    """Chains a session's messages and stamps only its opening and closing messages.

    stamper: stamp both (needs the binary format). to: who the two messages are addressed to;
    default, the agent's own key_id. Thread safe: add() calls are chained in the order they run.
    """

    def __init__(self, v: Vernot, stamper: Optional[Stamper] = None, to: Optional[str] = None,
                 session_id: Optional[str] = None) -> None:
        if stamper is not None and v.format != "binary":
            raise ValueError("stamping needs the binary format (Vernot(..., format='binary'))")
        self.v, self.stamper = v, stamper
        self.to = to or v.identity.key_id
        self.session_id = session_id or fresh_id("session")
        self._lock = threading.Lock()
        self._start: Optional[dict] = None
        self._h: Optional[bytes] = None
        self._count = 0
        self._proof: Optional[dict[str, Any]] = None
        self._pool = ThreadPoolExecutor(1, thread_name_prefix="vernot-session") if stamper else None
        self._futures: dict[str, Future] = {}

    def start(self) -> dict[str, Any]:
        """Signs the opening message and starts its stamp in the background."""
        with self._lock:
            if self._start is not None:
                raise VernotError("session_started", "start() was already called")
            env = self._sign("task_update", {SESSION_KEY: self.session_id, "part": "start"})
            self._start, self._h = env, hashlib.sha256(_bytes(env)).digest()
            self._stamp_bg("start", env)
            return env

    def add(self, msg: SessionMessage) -> None:
        """Chains one message. Local hashing only; call it in the order the messages were sent or received."""
        b = _bytes(msg)
        with self._lock:
            if self._h is None:
                raise VernotError("session_not_started", "call start() first")
            if self._proof is not None:
                raise VernotError("session_ended", "this session was ended; start a new one")
            self._h = _step(self._h, b)
            self._count += 1

    def end(self) -> dict[str, Any]:
        """Signs the closing message (count and head) and starts its stamp in the background."""
        with self._lock:
            if self._h is None or self._start is None:
                raise VernotError("session_not_started", "call start() first")
            if self._proof is not None:
                raise VernotError("session_ended", "end() was already called")
            head = self._h.hex()
            env = self._sign("task_result", {SESSION_KEY: self.session_id, "part": "end", "count": self._count, "head": head})
            self._proof = {"session": self.session_id, "start": self._start, "end": env, "count": self._count, "head": head}
            self._stamp_bg("end", env)
            return self._proof

    def flush(self, timeout: Optional[float] = None) -> dict[str, Any]:
        """Waits for both stamps and returns the proof with their outcomes (start_stamp, end_stamp)."""
        if self._proof is None:
            raise VernotError("session_open", "call end() first")
        for part, f in list(self._futures.items()):
            self._proof[f"{part}_stamp"] = f.result(timeout)
        if self._pool:
            self._pool.shutdown(wait=False)
        return self._proof

    def _sign(self, kind: str, body: dict[str, Any]) -> dict[str, Any]:
        msg = {"id": fresh_id("sess"), "type": kind, "content": jcs(body), "confidence": None,
               "timestamp": iso_ms(self.v.now_ms()), "signature": "", "metadata": {}}
        return self.v.sign(msg, self.to)  # type: ignore[arg-type]

    def _stamp_bg(self, part: str, env: dict[str, Any]) -> None:
        if not self._pool:
            return

        def run() -> dict[str, Any]:
            try:
                return _stamp_json(queue_stamp(self.stamper, _bytes(env), even_if_down=True, signer_public_key=self.v.identity.public_key)())
            except Exception as e:  # a stamp problem never stops the agent
                return {"status": "error", "reason": str(e)}

        self._futures[part] = self._pool.submit(run)


@dataclass
class SessionReport:
    ok: bool
    problems: list[str] = field(default_factory=list)
    signer: str = ""
    count: int = 0
    head: str = ""
    start_time: Optional[str] = None  # trusted times of the verified receipts, when checked
    end_time: Optional[str] = None


def verify_session(proof: dict[str, Any], messages: list[SessionMessage], peers: Union[Iterable[KeyRecord], KeyResolver],
                   to: Optional[str] = None, *, receipt_resolver: Optional[KeyResolver] = None,
                   receipt_logs: Optional[list[TrustedLog]] = None, require_stamps: bool = False) -> SessionReport:
    """Checks the opening and closing signatures, the chain over `messages`, and (with
    receipt_resolver) both receipts. require_stamps: both must carry a receipt that verifies."""
    resolver: KeyResolver = peers if hasattr(peers, "resolve") else StaticKeyResolver(peers)  # type: ignore[arg-type]
    messages = list(messages)
    rep = SessionReport(ok=False, count=len(messages))
    bodies: list[dict[str, Any]] = []
    times: list[Optional[str]] = []
    for part in ("start", "end"):
        env = proof.get(part) if isinstance(proof, dict) else None
        stamp = proof.get(f"{part}_stamp") if isinstance(proof, dict) else None
        stamp = stamp if isinstance(stamp, dict) else {}
        try:
            wire = _bytes(env)  # type: ignore[arg-type]
        except Exception:
            rep.problems.append(f"{part}: unreadable envelope")
            return rep
        key_time: Optional[int] = None
        trusted: Optional[str] = None
        if receipt_resolver is not None and "receipt" in stamp:
            try:
                rv = verify_receipt(stamp["receipt"], wire, receipt_resolver, list(receipt_logs or []), signer_resolver=resolver)
            except Exception:
                rv = None
            if rv is None or not rv.ok:
                rep.problems.append(f"{part}: receipt {getattr(rv, 'reason', 'invalid_message')}")
                return rep
            trusted = rv.trusted_time
            key_time = parse_ts(trusted)
        elif receipt_resolver is not None and require_stamps:
            rep.problems.append(f"{part}: no receipt")
        times.append(trusted)
        kid = env.get("key_id", "") if isinstance(env, dict) else ""
        opts = VerifyOptions(resolver, _NoReplayWindow(), [to or kid],  # type: ignore[arg-type]
                             now=(lambda kt=key_time: kt) if key_time is not None else None)
        r = verify_envelope(env, opts)
        if not r.verified:
            rep.problems.append(f"{part}: {r.reject_reason or 'not verified'}")
            return rep
        rep.signer = rep.signer or r.key_id
        if r.key_id != rep.signer:
            rep.problems.append(f"{part}: signed by a different key")
        try:
            body = json.loads(r.msg["content"])
        except Exception:
            body = {}
        body = body if isinstance(body, dict) else {}
        if body.get(SESSION_KEY) != proof.get("session") or body.get("part") != part:
            rep.problems.append(f"{part}: not this session's {part} message")
        bodies.append(body)
    if require_stamps and receipt_resolver is None:
        rep.problems.append("require_stamps needs receipt_resolver to check the stamps")
    rep.start_time, rep.end_time = times
    rep.head = session_head(proof["start"], messages)
    end = bodies[1]
    if end.get("count") != len(messages):
        rep.problems.append(f"the closing message names {end.get('count')} messages, {len(messages)} given")
    if end.get("head") != rep.head:
        rep.problems.append("chain head does not match the closing message: a message was changed, removed, added or reordered")
    rep.ok = not rep.problems
    return rep



class _NoReplayWindow:
    """Archive check, as in the TypeScript verifier: a stored proof has no replay window."""

    def check(self, *_a: Any, **_k: Any) -> Optional[str]:
        return None
