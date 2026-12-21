# SPDX-License-Identifier: Apache-2.0
"""What a call stamps besides its tool trail: spoken turns, the transcript and the recording, as one
record bundle per call. Mirrors kit/vernot-twilio/src/stamp.ts: same bundle JSON, same item names.

The default scope "tools" stamps none of it. "conversation" adds turns and the transcript; "everything"
also adds recordings. The bundle holds names and SHA-256 hashes only. Keep `files` (the exact text that was
hashed) next to it: a later check needs the same bytes. It proves this text existed, signed by the agent's
key, at the stamp's time, unchanged since. It does not prove the transcript matches the audio or that
speech-to-text was right.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets
import ipaddress
import threading
import urllib.error
import urllib.request
from concurrent.futures import Future
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Optional
from urllib.parse import urlparse

from .record import RECORD_MAX_ITEMS, resolve_scope, stamp_record
from .sdk import Identity, Vernot
from .stamp import Stamper
from .twilio_signature import require_twilio_signature

__all__ = ["CallRecord", "CallRecorder", "stamp_recording", "MAX_TURNS", "MAX_RECORDING_BYTES"]

# Limits that keep a hostile or runaway call from growing memory (same numbers as the Node kit).
MAX_TURNS = 20_000
MAX_TURN_CHARS = 256 * 1024
MAX_TOTAL_CHARS = 16 * 1024 * 1024
MAX_RECORDING_BYTES = 2 * 1024 ** 3

_RECORDING_SID = re.compile(r"^RE[0-9a-f]{32}$", re.I)


@dataclass
class CallRecord:
    """A finished call's record bundle and the exact text of each item it lists (keep both)."""
    bundle: Optional[dict]                      # None when the scope left everything out, or nothing was said
    files: dict[str, str] = field(default_factory=dict)  # item name to the exact text that was hashed
    error: Optional[str] = None                 # set when the bundle could not be signed or stamped


def _iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{ms % 1000:03d}Z"


def _stamp_items(agent: Identity, stamper: Optional[Stamper], items: list[dict], files: dict[str, str], subject: str,
                 context: dict, scope: dict) -> CallRecord:
    try:
        r = stamp_record(Vernot(agent, []), items, scope=scope, subject=subject, context=context, stamper=stamper)
        st = (r.bundle or {}).get("stamp")
        err = None
        if st and st.get("status") != "stamped":
            err = f"not stamped: {st.get('status')}" + (f" ({st['reason']})" if st.get("reason") else "")
        return CallRecord(r.bundle, files, err)
    except Exception as e:  # never raises: a failure is in `error`
        return CallRecord(None, files, str(e))


class CallRecorder:
    """Collects one call's turns and transcript, then signs and stamps them as one bundle."""

    def __init__(self, call_id: str, agent: Identity, stamper: Optional[Stamper] = None, scope: Any = None,
                 now: Callable[[], int] = lambda: int(__import__("time").time() * 1000)):
        self.call_id, self._agent, self._stamper, self._now = call_id, agent, stamper, now
        self.scope = resolve_scope(scope)
        self._turns: list[dict] = []
        self._final: Optional[str] = None
        self._chars = 0
        self._dropped = 0
        self._recordings: list[dict] = []

    @property
    def records_conversation(self) -> bool:
        return bool(self.scope["messages"] or self.scope["transcripts"] or self.scope["recordings"])

    @property
    def turn_count(self) -> int:
        return len(self._turns)

    def recording(self, item: dict) -> None:
        """A recording hashed elsewhere (name, sha256, size, mime). Kept only when the scope includes recordings."""
        if self.scope["recordings"]:
            self._recordings.append({**item, "kind": "recording"})

    def say(self, speaker: str, text: str) -> None:
        """One finished spoken turn. Empty text is ignored."""
        if speaker not in ("caller", "agent"):
            raise TypeError('speaker must be "caller" or "agent"')
        if not isinstance(text, str) or not text.strip() or not (self.scope["messages"] or self.scope["transcripts"]):
            return
        if len(self._turns) >= MAX_TURNS or len(text) > MAX_TURN_CHARS or self._chars + len(text) > MAX_TOTAL_CHARS:
            self._dropped += 1
            return
        self._chars += len(text)
        self._turns.append({"speaker": speaker, "text": text, "at": _iso(self._now()), "salt": secrets.token_hex(16)})  # salt: a short phrase cannot be guessed from its hash; keep it in files

    def transcript(self, text: str) -> None:
        """The final transcript, as your speech-to-text produced it. Replaces an earlier one."""
        if isinstance(text, str) and text.strip():
            self._final = text

    def close(self) -> CallRecord:
        files: dict[str, str] = {}
        items: list[dict] = []
        if self.scope["messages"]:
            # One bundle holds RECORD_MAX_ITEMS items: turns past that share one more file, so a long call still stamps whole.
            room = max(0, RECORD_MAX_ITEMS - 2 - len(self._recordings))
            single = min(len(self._turns), room)
            for i, t in enumerate(self._turns[:single], 1):
                name = f"{self.call_id}-turn-{i:03d}-{t['speaker']}.json"
                files[name] = json.dumps(t, separators=(",", ":"), ensure_ascii=False)
                items.append({"name": name, "kind": "message", "bytes": files[name], "mime": "application/json"})
            if len(self._turns) > single:
                name = f"{self.call_id}-turns-{single + 1}-to-{len(self._turns)}.json"
                files[name] = json.dumps(self._turns[single:], separators=(",", ":"), ensure_ascii=False)
                items.append({"name": name, "kind": "message", "bytes": files[name], "mime": "application/json"})
        if self.scope["transcripts"]:
            text = self._final if self._final is not None else "\n".join(
                f"{'Caller' if t['speaker'] == 'caller' else 'Agent'}: {t['text']}" for t in self._turns)
            if text:
                text = f"{text}\nsalt:{secrets.token_hex(16)}"  # same reason as the turn salt; matches the Node kit
                name = f"{self.call_id}-transcript.txt"
                files[name] = text
                items.append({"name": name, "kind": "transcript", "bytes": text, "mime": "text/plain"})
        items.extend(self._recordings)
        if not items:
            return CallRecord(None, files)
        ctx = {"channel": "voice", "turns": len(self._turns), **({"dropped_turns": self._dropped} if self._dropped else {})}
        r = _stamp_items(self._agent, self._stamper, items, files, self.call_id, ctx, self.scope)
        if self._dropped and not r.error:
            r.error = f"limit reached: {self._dropped} turns not kept"
        return r


def _private_host(host: str) -> bool:
    """IP literals, localhost and internal-looking names: never a place to fetch a recording from."""
    h = host.strip("[]").lower()
    try:
        ipaddress.ip_address(h)
        return True
    except ValueError:
        pass
    return h == "localhost" or "." not in h or h.rsplit(".", 1)[-1] in ("local", "localhost", "internal", "lan", "home", "corp")


def _on_twilio(u: Any) -> bool:
    host = u.hostname or ""
    return u.scheme == "https" and not u.username and not u.password and (host == "twilio.com" or host.endswith(".twilio.com"))


class _Redirects(urllib.request.HTTPRedirectHandler):
    """Follows a few redirects, https only, never to an internal host. The Basic header is added only to twilio.com
    over https (it is not copied across a redirect); a media hop to another https host gets none."""
    max_redirections = 4

    def __init__(self, auth: str):
        self._auth = auth

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        u = urlparse(newurl)
        if u.scheme != "https" or u.username or u.password or _private_host(u.hostname or ""):
            raise urllib.error.URLError(f"redirect refused: {u.scheme}://{u.hostname}")
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None and _on_twilio(u):
            new.add_unredirected_header("Authorization", self._auth)
        return new


_inflight: dict[str, "Future[Optional[CallRecord]]"] = {}
_inflight_lock = threading.Lock()


def stamp_recording(status: dict, *, agent: Identity, account_sid: str, auth_token: str, stamper: Optional[Stamper] = None,
                    scope: Any = None, format: str = "wav", opener: Optional[Callable[..., Any]] = None,
                    max_bytes: int = MAX_RECORDING_BYTES, callback_url: Optional[str] = None, signature: Optional[str] = None,
                    unsafe_skip_verify: bool = False) -> Optional[CallRecord]:
    """Stamps a finished Twilio recording (pass the parsed recording status callback) as its own bundle, with
    the call id as subject. Twilio sends the callback after hang-up, so a recorded call costs two receipts. The
    audio is hashed as it downloads and is not kept: keep the recording in Twilio or your own storage.
    Returns None when the scope leaves recordings out or the status is not "completed". The same RecordingSid is
    stamped once.

    Required: `callback_url` (the exact URL Twilio called) and `signature` (its X-Twilio-Signature header), checked with
    `auth_token` over the whole `status` body; a missing or wrong one raises TwilioSignatureError and nothing is
    stamped. `unsafe_skip_verify=True` skips the check: local development only."""
    require_twilio_signature("stamp_recording", status, auth_token, callback_url, signature, unsafe_skip_verify)
    sc = resolve_scope(scope)
    if not sc["recordings"] or (status or {}).get("RecordingStatus") != "completed":
        return None
    sid = status.get("RecordingSid", "")
    if not _RECORDING_SID.match(sid or ""):
        raise TypeError("stamp_recording: RecordingSid is not a Twilio recording id")
    if format not in ("wav", "mp3"):
        raise ValueError('format must be "wav" or "mp3"')
    u = urlparse(status["RecordingUrl"])
    if not _on_twilio(u):
        raise TypeError("stamp_recording: RecordingUrl must be an https twilio.com URL")
    if f"/Recordings/{sid}" not in u.path:
        raise TypeError("stamp_recording: RecordingUrl is not this recording's address")
    key = f"{agent.key_id}:{sid}"
    with _inflight_lock:
        fut = _inflight.get(key)
        mine = fut is None
        if mine:
            fut = _inflight[key] = Future()
            if len(_inflight) > 1000:
                _inflight.pop(next(iter(_inflight)), None)
    if not mine:
        return fut.result()  # a retried callback shares the first one's answer
    try:
        out = _download_and_stamp(status, sid, u, agent, account_sid, auth_token, stamper, sc, format, opener, max_bytes)
        fut.set_result(out)
        return out
    except BaseException as e:
        with _inflight_lock:
            _inflight.pop(key, None)  # a failed download may be retried
        fut.set_exception(e)
        raise


def _download_and_stamp(status, sid, u, agent, account_sid, auth_token, stamper, sc, format, opener, max_bytes):
    auth = "Basic " + base64.b64encode(f"{account_sid}:{auth_token}".encode()).decode()
    req = urllib.request.Request(f"{u.scheme}://{u.netloc}{u.path}.{format}")  # no query, no fragment
    req.add_unredirected_header("Authorization", auth)
    op = opener if opener is not None else urllib.request.build_opener(_Redirects(auth)).open
    h, size = hashlib.sha256(), 0
    with op(req, timeout=60) as res:
        code = getattr(res, "status", 200)
        if code >= 400:
            raise RuntimeError(f"stamp_recording: download failed (HTTP {code})")
        try:
            declared = int((getattr(res, "headers", None) or {}).get("Content-Length", "")) if (getattr(res, "headers", None) or {}).get("Content-Length") else None
        except (TypeError, ValueError):
            declared = None
        if declared is not None and declared > max_bytes:
            raise RuntimeError(f"stamp_recording: recording too large (over {max_bytes} bytes)")
        while True:
            chunk = res.read(1 << 20)
            if not chunk:
                break
            size += len(chunk)
            if size > max_bytes:
                raise RuntimeError(f"stamp_recording: recording too large (over {max_bytes} bytes)")
            h.update(chunk)
    item = {"name": f"{sid}.{format}", "kind": "recording", "sha256": h.hexdigest(), "size": size,
            "mime": "audio/wav" if format == "wav" else "audio/mpeg"}
    ctx: dict[str, Any] = {"channel": "voice", "recording": sid}
    try:
        if float(status.get("RecordingDuration") or 0) > 0:
            ctx["duration_s"] = float(status["RecordingDuration"])
    except ValueError:
        pass
    return _stamp_items(agent, stamper, [item], {}, status["CallSid"], ctx, sc)
