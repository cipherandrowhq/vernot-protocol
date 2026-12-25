# SPDX-License-Identifier: Apache-2.0
"""Signed, checkable records for Twilio voice agents. Same wire format and same names as the
TypeScript package @vernotprotocol/twilio (kit/vernot-twilio).

Wrap your tools; every call, result and caller approval is signed (ML-DSA-44) into one
hash-chained trail per phone call. The caller's number becomes a one-way label and is never signed.

    from vernot import create_identity
    from vernot.twilio import VernotLine, cloud_stamper, is_relay_setup

    agent, approver = create_identity(), create_identity()
    stamper, note = cloud_stamper(agent, f"my-voice-agent-{agent.key_id[:8]}")      # VERNOT_API_KEY; none = signed, not stamped
    line = VernotLine(agent, approver, stamper=stamper)

    # In your ConversationRelay WebSocket handler, on the first ("setup") message:
    call = line.call(setup)
    transfer = call.tool("transfer_funds", do_transfer, approval=True)   # sync or async function
    lookup = call.tool("lookup_balance", do_lookup)
    ...
    out = transfer({"amount": 40})      # Outcome(status="needs_confirmation"): nothing has run yet
    call.confirm()                      # the caller said yes: signs an approval for that one call, then runs it
    ...
    closed = call.close()               # sealed, verified, stored (no values, no salts)

The tool functions take one argument (the parameters), like a Twilio Agent Connect tool implementation.
Use `with_call(call)` to find the active call from inside a tool loop that does not pass it along.

By default a call stamps its tool trail only. VernotLine(stamp_scope="conversation") also stamps each spoken turn
(call.relay(msg), call.say("agent", text)) and the transcript as one bundle at close(); "everything" adds the
recording via line.recording(callback_form, sid, token). That proves the text and audio are unchanged since the
stamp, not that the transcript is accurate.

This module signs and stamps. The demo approver is a second key on your server: it proves your agent
recorded a confirmation, not who the caller was.
"""
from __future__ import annotations

import base64
import contextvars
import hashlib
import hmac
import html
import inspect
import json
import time
import os
import secrets
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from .approval import sign_approval
from .sdk import Identity, Vernot, public_record
from .stamp import Stamper, register_agent_key
from .tool_refused import ToolRefusedError
from .trail import Trail, TrailReport, redact_trail, verify_trail
from .twilio_stamp import CallRecord, CallRecorder, stamp_recording
from .twilio_signature import TwilioSignatureError, twilio_signature, verify_twilio_signature
from .twilio_proof import Challenge, ProofContext

__all__ = [
    "VernotLine", "VernotCall", "Outcome", "Closed", "FinishedCall", "RecordStore", "MemoryRecordStore",
    "recording_callback", "TwilioSignatureError", "twilio_signature", "verify_twilio_signature",
    "cloud_stamper", "is_relay_setup", "caller_number", "with_call", "active_call", "record_page", "record_route",
]

DEFAULT_APPROVAL_TTL_MS = 5 * 60_000


# ─── ConversationRelay setup message ──────────────────────────────────────────

def is_relay_setup(m: Any) -> bool:
    """True for the first ConversationRelay message: {"type": "setup", "callSid": ...}."""
    return isinstance(m, dict) and m.get("type") == "setup" and isinstance(m.get("callSid"), str)


def caller_number(setup: dict) -> str:
    """The caller's number: `from` on inbound, `to` on outbound. Used only to derive a one-way label."""
    return str(setup.get("to" if setup.get("direction") == "outbound" else "from") or "")


# ─── records: where finished calls live, and the page behind a record link ───

@dataclass
class FinishedCall:
    report: TrailReport
    records: list[dict]
    keys: list[dict]
    at: float


class RecordStore:
    """Where finished calls live. Subclass to keep them in your own store."""

    def put(self, c: FinishedCall) -> str:
        raise NotImplementedError

    def get(self, id: str) -> Optional[FinishedCall]:
        raise NotImplementedError


class MemoryRecordStore(RecordStore):
    def __init__(self, max: int = 500):
        self._m: "OrderedDict[str, FinishedCall]" = OrderedDict()
        self._max = max

    def put(self, c: FinishedCall) -> str:
        id = secrets.token_hex(12)
        self._m[id] = c
        while len(self._m) > self._max:
            self._m.popitem(last=False)
        return id

    def get(self, id: str) -> Optional[FinishedCall]:
        return self._m.get(id)


_LABEL = {"tool_call": "Agent action", "tool_result": "Result", "approval_granted": "Caller confirmed",
          "approval_denied": "Caller declined", "task_result": "Trail sealed", "agent_output": "Agent reply", "handoff": "Handoff"}
_E = html.escape

_CSS = (":root{color-scheme:dark}body{margin:0;background:#0b1020;color:#e5e9f5;font:17px/1.5 system-ui,sans-serif}"
        "main{max-width:760px;margin:0 auto;padding:28px 18px}h1{font-size:22px;margin:0 0 4px}.sub{color:#8a94b3;font-size:14px;margin-bottom:20px}"
        ".banner{padding:18px 20px;border-radius:12px;border:2px solid;font-size:20px;font-weight:700;margin-bottom:8px}"
        ".banner.ok{background:#052e1a;border-color:#22c55e;color:#86efac}.banner.bad{background:#3b0a0a;border-color:#ef4444;color:#fca5a5}"
        ".note{color:#b6bfd9;font-size:15px;margin:0 0 22px}ol{list-style:none;padding:0;margin:0}"
        "li{display:grid;grid-template-columns:34px 1fr auto;gap:12px;align-items:start;background:#121a33;border:1px solid #26304d;border-radius:10px;padding:12px;margin-bottom:8px}"
        ".n{width:28px;height:28px;border-radius:50%;background:#26304d;text-align:center;line-height:28px;font-size:14px}"
        ".h{font:12px ui-monospace,Menlo,monospace;color:#8a94b3;word-break:break-all}.pill{font-size:13px;padding:3px 10px;border-radius:99px;white-space:nowrap}"
        ".g{background:#052e1a;color:#86efac}.m{background:#26304d;color:#b6bfd9}a{color:#7dd3fc}.k{font:12px ui-monospace,monospace;word-break:break-all}")


def record_page(id: str, r: FinishedCall, title: str = "", base_path: str = "/r") -> str:
    """The page behind a record link. Shows only digests and statuses, never values."""
    ok = r.report.ok
    rows = []
    for x in r.records:
        st = x.get("stamp") or {}
        stamped = st.get("status") == "stamped"
        idx = ((st.get("receipt") or {}).get("attestation") or {}).get("log_index") if isinstance(st.get("receipt"), dict) else None
        pill = ("stamped" + (f" #{idx}" if idx is not None else "")) if stamped else "signed, not stamped"
        rows.append(f'<li><div class=n>{x["seq"]}</div><div><b>{_E(_LABEL.get(x["kind"], x["kind"]))}</b>'
                    f'<div class=h>{_E(x["wire_sha256"])}</div></div><div class="pill {"g" if stamped else "m"}">{_E(pill)}</div></li>')
    banner = "Verified: nothing was changed, added or removed" if ok else "FAILED: " + _E("; ".join(r.report.problems))
    note = ("Every step below is signed with a post-quantum signature (ML-DSA-44), in order, and the trail is sealed."
            if ok else "This record does not check out. Do not rely on it.")
    return (f'<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">'
            f'<title>Signed call record</title><style>{_CSS}</style><main><h1>Signed call record</h1><div class=sub>{_E(title)}</div>'
            f'<div class="banner {"ok" if ok else "bad"}">{banner}</div>'
            f'<p class=note>{note} This copy holds no tool inputs, outputs or phone number: only digests.</p><ol>{"".join(rows)}</ol>'
            f'<p class=note>Signer key: <span class=k>{_E(r.report.signer)}</span><br>'
            f'<a href="{_E(base_path)}/{_E(id)}.json">Download the redacted trail with public keys (JSON)</a><br>'
            f'Check it yourself: drop that file into the <a href="https://vernot.dev/receipts">Vernot receipt viewer</a>. It checks in your browser.</p></main></html>')


def record_route(store: RecordStore, path: str, title: str = "", base_path: str = "/r") -> Optional[tuple[int, str, str, dict]]:
    """Framework-free route for `{base_path}/:id` (page) and `{base_path}/:id.json` (download).
    Returns (status, content_type, body, headers), or None for other paths."""
    import re
    m = re.fullmatch(re.escape(base_path) + r"/([0-9a-f]{24})(\.json)?", path)
    if not m:
        return None
    r = store.get(m.group(1))
    if r is None:
        return 404, "text/plain", "not found", {}
    if m.group(2):
        body = json.dumps({"records": r.records, "keys": r.keys, "head": r.report.head})
        return 200, "application/json", body, {"content-disposition": f'attachment; filename="call-record-{m.group(1)[:8]}.json"'}
    return 200, "text/html", record_page(m.group(1), r, title, base_path), {}


# ─── the line, the call ────────────────────────────────────────────────────────

@dataclass
class Outcome:
    """status: "done" (result), "needs_confirmation" (challenge, when the line has a proof), "waiting" (passkey not tapped
    yet), "refused" (wrong code; reason), "denied" (no tries left or expired; recorded as declined, never ran) or "error" (error)."""
    status: str
    result: Any = None
    error: Optional[str] = None
    challenge: Optional[Challenge] = None
    reason: Optional[str] = None


@dataclass
class Closed:
    report: TrailReport                      # the check an auditor would run, on the full trail
    id: str                                  # id of the stored copy; serve it with record_route
    url: Optional[str]                       # link to the record page, when public_url is set
    shareable: list[dict] = field(default_factory=list)  # no values, no salts; still verifies
    keys: list[dict] = field(default_factory=list)       # public keys needed to verify it
    evidence: list[dict] = field(default_factory=list)   # passkey evidence per approved call, for your own archive (not in the shareable copy)
    record: Optional[CallRecord] = None      # the turns and transcript bundle, when the stamp scope keeps them; save bundle and files together


def _key_json(k: Any) -> dict:
    return {"key_id": k.key_id, "algorithm": k.algorithm, "public_key": base64.b64encode(k.public_key).decode()}


class VernotLine:
    """One per server. Make a VernotCall per phone call with `line.call(setup_message)`."""

    def __init__(self, agent: Identity, approver: Identity, *, stamper: Optional[Stamper] = None,
                 approval_ttl_ms: int = DEFAULT_APPROVAL_TTL_MS, principal_secret: Optional[str] = None,
                 store: Optional[RecordStore] = None, public_url: Optional[str] = None, base_path: str = "/r", proof: Any = None,
                 stamp_scope: Any = None):
        # proof: OneTimeCode or PasskeyProof (vernot.twilio_proof). Without it confirm() signs whenever your code calls it (the demo setup).
        self.agent, self.approver, self.stamper, self.proof = agent, approver, stamper, proof
        self.approval_ttl_ms = approval_ttl_ms
        self.store = store or MemoryRecordStore()
        # A bare hash of a phone number can be reversed by trying every number; a keyed one cannot without the secret.
        self._secret = (principal_secret or secrets.token_hex(24)).encode()
        self.public_url, self.base_path = public_url, base_path
        # What a call stamps besides its tool trail: "tools" (default), "conversation" (+ turns, transcript), "everything" (+ recordings).
        self.stamp_scope = stamp_scope

    def label(self, s: str) -> str:
        """Keyed one-way label for a caller."""
        return "caller:" + hmac.new(self._secret, s.encode(), hashlib.sha256).hexdigest()[:12]

    @property
    def peers(self) -> list:
        return [public_record(self.agent), public_record(self.approver)]

    @property
    def keys(self) -> list[dict]:
        return [_key_json(k) for k in self.peers]

    def call(self, setup: dict, on_record: Optional[Callable[[dict], None]] = None) -> "VernotCall":
        """Call this with the ConversationRelay `setup` message."""
        return VernotCall(self, self.label(caller_number(setup) or str(setup.get("callSid", ""))), str(setup.get("callSid", "call")))

    def recording(self, status: dict, account_sid: str, auth_token: str, format: str = "wav", opener: Any = None, max_bytes: Optional[int] = None,
                  callback_url: Optional[str] = None, signature: Optional[str] = None, unsafe_skip_verify: bool = False) -> Optional[CallRecord]:
        """Stamps a finished recording from Twilio's recording status callback as its own bundle. Only with
        stamp_scope "everything"; otherwise returns None. Twilio sends it after hang-up: a second stamp for the call.
        Required: `callback_url` (the URL Twilio called) and `signature` (its X-Twilio-Signature), or the dev-only
        `unsafe_skip_verify=True`. Or use `recording_callback(line, ...)`, which answers 401 for you."""
        return stamp_recording(status, agent=self.agent, account_sid=account_sid, auth_token=auth_token, stamper=self.stamper,
                               scope=self.stamp_scope, format=format, opener=opener, callback_url=callback_url, signature=signature,
                               unsafe_skip_verify=unsafe_skip_verify, **({"max_bytes": max_bytes} if max_bytes else {}))


def recording_callback(line: "VernotLine", account_sid: str, auth_token: str, *, url: Optional[str] = None, unsafe_skip_verify: bool = False,
                       format: str = "wav", opener: Any = None, max_bytes: Optional[int] = None) -> Callable[[dict, Optional[str]], tuple[int, dict]]:
    """Handler for Twilio's recording status callback: `handler(params, signature) -> (http_status, body)`. Needs `url`, the
    exact public URL you gave Twilio, so the signature can be checked (or the dev-only `unsafe_skip_verify=True`); without
    either this raises at construction. A missing or wrong signature gets 401 and nothing is downloaded or stamped."""
    if not url and unsafe_skip_verify is not True:
        raise TypeError("recording_callback: url is required, so the X-Twilio-Signature can be checked. Pass url=..., or unsafe_skip_verify=True for local development only.")

    def handle(params: dict, signature: Optional[str] = None) -> tuple[int, dict]:
        if url and not verify_twilio_signature(auth_token, url, params, signature):
            return 401, {"error": "unauthorized"}
        try:
            r = line.recording(params, account_sid, auth_token, format=format, opener=opener, max_bytes=max_bytes, unsafe_skip_verify=True)
            return 200, {"stamped": r is not None}
        except (TypeError, ValueError, KeyError):
            return 400, {"error": "bad_request"}
        except Exception:
            return 502, {"error": "download_failed"}
    return handle


def cloud_stamper(agent: Identity, agent_id: str, env: Optional[dict] = None) -> tuple[Optional[Stamper], str]:
    """A Vernot Cloud stamper from env (VERNOT_API_KEY). Without a key: records are signed, not stamped.
    Returns (stamper or None, a one-line note)."""
    env = os.environ if env is None else env
    key, url = env.get("VERNOT_API_KEY"), env.get("VERNOT_API_URL") or "https://api.vernot.dev"
    if not key:
        return None, "VERNOT_API_KEY not set: records are signed but not stamped"
    reg = register_agent_key(url, key, agent, agent_id)
    if reg.get("status") == "failed":
        return None, f"key registration failed ({reg.get('error')}); records are signed but not stamped"
    return Stamper(url, key, signer_public_key=agent.public_key, mode="background"), f"stamping blind to {url} (key {reg.get('status')})"


@dataclass
class _Pending:
    key: str
    wire: str
    name: str
    run: Callable[[], Any]
    is_async: bool = False
    challenge: Optional[Challenge] = None


class VernotCall:
    """One per phone call."""

    def __init__(self, line: VernotLine, principal: str, call_sid: str = "call"):
        self.line, self.principal = line, principal
        self._recorder = CallRecorder(call_sid, line.agent, line.stamper, line.stamp_scope)
        v = Vernot(line.agent, line.peers, format="binary")
        # Redactable: the signed messages hold salted digests of arguments and results, not the values.
        self.trail = Trail(v, stamper=line.stamper, stamp="best_effort", redactable=True)
        self._n = 0
        self._pending: Optional[_Pending] = None
        self._closed: Optional[Closed] = None
        self._gated: set[str] = set()
        self._evidence: list[dict] = []

    def say(self, speaker: str, text: str) -> None:
        """One finished spoken turn ("caller" or "agent"). Kept only when the stamp scope includes messages or transcripts."""
        self._recorder.say(speaker, text)

    def transcript(self, text: str) -> None:
        """The final transcript from your speech-to-text. Without one, the turns joined in order are used."""
        self._recorder.transcript(text)

    def relay(self, message: Any) -> None:
        """Pass every ConversationRelay message here. A final caller `prompt` (`last` not false) is kept as a caller turn.
        The agent's words are yours to report with say("agent", reply)."""
        if isinstance(message, dict) and message.get("type") == "prompt" and isinstance(message.get("voicePrompt"), str) and message.get("last") is not False:
            self.say("caller", message["voicePrompt"])

    def tool(self, name: str, fn: Callable[[Any], Any], approval: bool = False) -> Callable[[Any], Any]:
        """Wraps a tool (one parameter, sync or async) so every call and result is signed into this call's trail.
        With approval=True the call is recorded, then waits for `confirm()`; the tool runs only after a signed approval.
        The wrapper is async when `fn` is."""
        if inspect.iscoroutinefunction(fn):
            async def awrapped(params: Any = None) -> Outcome:
                key = self._begin(name, params, later=True)
                if isinstance(key, Outcome):
                    return key
                try:
                    await self.trail._allowed(key, name, {})
                except ToolRefusedError as e:
                    return Outcome("error", error=str(e))
                if approval:
                    return self._hold(key, name, params, fn)
                return await self._afinish(key, fn(params))
            return awrapped

        def wrapped(params: Any = None) -> Outcome:
            key = self._begin(name, params)
            if isinstance(key, Outcome):
                return key
            if approval:
                return self._hold(key, name, params, fn)
            return self._finish(key, lambda: fn(params))
        return wrapped

    def _begin(self, name: str, params: Any, later: bool = False) -> Any:
        self._n += 1
        key = f"{name}#{self._n}"
        try:
            rec = self.trail.call(key, name, params, _later=later)
        except ToolRefusedError as e:
            return Outcome("error", error=str(e))
        self._rec_wire, self._rec_key = rec["wire_sha256"], key
        return key

    def _hold(self, key: str, name: str, params: Any, fn: Callable[[Any], Any]) -> Outcome:
        self._gated.add(name)
        p = self._pending = _Pending(key, self._rec_wire, name, lambda: fn(params), inspect.iscoroutinefunction(fn))
        proof = self.line.proof
        if proof is None:
            return Outcome("needs_confirmation")
        try:
            p.challenge = proof.begin(ProofContext(self.principal, name, p.wire, self.trail.trail_id))
        except Exception as e:  # noqa: BLE001 - no passkey on file, or the code or link could not be sent
            self._pending = None
            self._sign(p, "denied", proof.method)
            return Outcome("error", error=str(e))
        return Outcome("needs_confirmation", challenge=p.challenge)

    def _record_ok(self, key: str, result: Any) -> Outcome:
        self.trail.result(key, result)
        return Outcome("done", result=result)

    def _record_err(self, key: str, e: Exception) -> Outcome:
        msg = str(e)
        self.trail.result(key, {"error": msg}, True)
        return Outcome("error", error=msg)

    def _finish(self, key: str, run: Callable[[], Any]) -> Outcome:
        try:
            result = run()
        except Exception as e:  # noqa: BLE001 - a tool error is data for the trail
            return self._record_err(key, e)
        return self._record_ok(key, result)

    async def _afinish(self, key: str, aw: Any) -> Outcome:
        try:
            result = await aw
        except Exception as e:  # noqa: BLE001
            return self._record_err(key, e)
        return self._record_ok(key, result)

    def confirm(self, answer: Any = None) -> Outcome:
        """The caller said yes: sign an approval naming the one pending call, then run it. With a `proof` on the line,
        pass what the caller said (the code) and the proof is checked first; a passkey needs no answer.
        If the held tool is async, use `await confirm_async()`."""
        if self._pending is not None and self._pending.is_async:
            raise TypeError("the held tool is async: use `await call.confirm_async(answer)`")
        p = self._decide(answer)
        if isinstance(p, Outcome):
            return p
        try:
            self.trail._still_allowed(p.key, p.name, {})
        except ToolRefusedError as e:  # stopped while the caller was asked
            return Outcome("error", error=str(e))
        return self._finish(p.key, p.run)

    async def confirm_async(self, answer: Any = None) -> Outcome:
        """Like confirm(), for a held tool that is async (a sync one works too)."""
        p = self._decide(answer)
        if isinstance(p, Outcome):
            return p
        try:
            await self.trail._allowed(p.key, p.name, {})
        except ToolRefusedError as e:
            return Outcome("error", error=str(e))
        try:
            r = p.run()
            if inspect.isawaitable(r):
                r = await r
        except Exception as e:  # noqa: BLE001
            return self._record_err(p.key, e)
        return self._record_ok(p.key, r)

    def _decide(self, answer: Any) -> Any:
        p = self._pending
        if p is None:
            return Outcome("error", error="nothing_pending")
        proof, reason_sha = self.line.proof, None
        if proof is not None and p.challenge is not None:
            r = proof.check(p.challenge.id, answer)
            if not r.ok:
                if not r.final:
                    return Outcome("waiting" if r.reason == "waiting" else "refused", challenge=p.challenge, reason=r.reason)
                self._pending = None
                self._sign(p, "denied", proof.method)  # a signed denial; the call stays unanswered, so it can never show as run
                return Outcome("denied", reason=r.reason)
            reason_sha = r.evidence_sha256
            if r.evidence is not None:
                self._evidence.append({"call": p.key, "method": proof.method, "evidence": r.evidence})
        self._pending = None
        self._sign(p, "approved", proof.method if proof is not None else "voice_confirmation", reason_sha)
        return p

    def _sign(self, p: _Pending, decision: str, method: str, reason_sha256: Optional[str] = None) -> None:
        approval = sign_approval(
            self.line.approver, agent=self.line.agent.key_id, action="mcp:tool:" + p.name, target=p.wire, decision=decision,
            trail=self.trail.trail_id, method=method, principal=self.principal, reason_sha256=reason_sha256,
            ttl_ms=self.line.approval_ttl_ms)
        self.trail.approval(p.key, approval)

    def deny(self) -> None:
        """The caller said no, or hung up on the question: the pending call is dropped and never runs."""
        self._pending = None

    def close(self) -> Closed:
        """At hang-up: closes the trail with a signed closing record and checks it. Safe to call twice."""
        if self._closed is not None:
            return self._closed
        self.trail.seal()
        self.trail.flush()
        report = verify_trail(self.trail.records, self.line.peers, require_sealed=True,
                              approvals={"approvers": [self.line.approver.key_id], "require": sorted(self._gated)})
        shareable, keys = redact_trail(self.trail.records), self.line.keys
        id = self.line.store.put(FinishedCall(report, shareable, keys, time.time()))
        url = f"{self.line.public_url.rstrip('/')}{self.line.base_path}/{id}" if self.line.public_url else None
        record = self._recorder.close() if self._recorder.records_conversation else None
        self._closed = Closed(report, id, url, shareable, keys, self._evidence, record)
        return self._closed


# ─── finding the active call from inside a tool loop ──────────────────────────

_active: "contextvars.ContextVar[Optional[VernotCall]]" = contextvars.ContextVar("vernot_active_call", default=None)


class with_call:
    """`with with_call(call): run_your_llm_loop()` makes `active_call()` return `call` inside the block
    (threads started inside and asyncio tasks copy the context). Works as an async context manager too."""

    def __init__(self, call: VernotCall):
        self._call, self._tok = call, None

    def __enter__(self) -> VernotCall:
        self._tok = _active.set(self._call)
        return self._call

    def __exit__(self, *exc: Any) -> None:
        _active.reset(self._tok)  # type: ignore[arg-type]

    async def __aenter__(self) -> VernotCall:
        return self.__enter__()

    async def __aexit__(self, *exc: Any) -> None:
        self.__exit__()


def active_call() -> VernotCall:
    c = _active.get()
    if c is None:
        raise RuntimeError("vernot: no active call. Run the tool loop inside `with with_call(call):`.")
    return c
