# SPDX-License-Identifier: Apache-2.0
"""Stamp any record: a call recording, a transcript, a text, a CRM note, any file.

Each file is hashed here (SHA-256). One signed message lists every file's name, kind, size and hash;
that message is what gets stamped, so a whole bundle costs one receipt. A blind stamp sends Vernot
Cloud only a key id, a digest and a signature, never a file or its name. Later, verify_record
re-hashes the files you hold and checks the signature and the receipt. Same bundle JSON as the
TypeScript stampRecord / verifyRecord: each side verifies the other's.

What it proves: these exact bytes existed, signed by this key, at the receipt's time, and are
unchanged. What it does not prove: that a transcript matches the audio, or that anything unrecorded
was never said. Stamp at capture time: a file stamped later is only proved to have existed then.

    from vernot.record import stamp_record, verify_record, hash_file
    res = stamp_record(v, [{"name": "CA1.wav", "kind": "recording", **hash_file("CA1.wav")},
                           {"name": "CA1.txt", "kind": "transcript", "bytes": transcript}],
                       scope="everything", subject="call CA1", stamper=stamper)
    report = verify_record(res.bundle, {"CA1.wav": hash_file("CA1.wav"), "CA1.txt": transcript}, [public_record(me)])
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional, Union

from .blind import blind_stamp_request
from .jcs import jcs
from .message import iso_ms, parse_ts
from .receipts import TrustedLog, verify_receipt
from .sdk import Vernot, fresh_id
from .stamp import StampOutcome, Stamper, queue_stamp
from .verify import KeyRecord, KeyResolver, ReplayGuard, StaticKeyResolver, VerifyOptions, from_envelope, verify_envelope

__all__ = [
    "RECORD_KEY", "RECORD_VERSION", "RECORD_MAX_ITEMS", "SCOPE_ITEMS", "SCOPE_PRESETS", "DEFAULT_SCOPE",
    "resolve_scope", "stamp_scope_allows", "infer_kind", "stamp_record", "verify_record", "hash_file", "StampRecordResult", "RecordReport",
]

RECORD_KEY = "vernot_record"
RECORD_VERSION = 1
RECORD_MAX_ITEMS = 200
NAME_MAX = 200
MISSING = "file not provided"

SCOPE_ITEMS = ("tool_calls", "tool_results", "approvals", "messages", "transcripts", "recordings", "files")
_NONE = {k: False for k in SCOPE_ITEMS}
_TOOLS = {**_NONE, "tool_calls": True, "tool_results": True, "approvals": True}
_CONVERSATION = {**_TOOLS, "messages": True, "transcripts": True}
_EVERYTHING = {**_CONVERSATION, "recordings": True, "files": True}
SCOPE_PRESETS = {"tools": _TOOLS, "conversation": _CONVERSATION, "everything": _EVERYTHING}
#: What an account stamps when it never chose: tool activity only.
DEFAULT_SCOPE = "tools"
_KIND_ITEM = {"message": "messages", "transcript": "transcripts", "recording": "recordings", "file": "files"}
_HEX64 = re.compile(r"^[0-9a-f]{64}$")


def resolve_scope(scope: Union[str, dict, None] = DEFAULT_SCOPE) -> dict[str, bool]:
    """A scope setting as a full set of switches: a preset name ("tools", "conversation",
    "everything"), or a dict of switches where any left out are off. Unknown names raise."""
    if scope is None:
        scope = DEFAULT_SCOPE
    if isinstance(scope, str):
        if scope not in SCOPE_PRESETS:
            raise ValueError(f'scope: unknown preset "{scope}" (one of tools, conversation, everything)')
        return dict(SCOPE_PRESETS[scope])
    if not isinstance(scope, dict):
        raise ValueError("scope: a preset name or a dict of switches")
    out = dict(_NONE)
    for k, v in scope.items():
        if k not in _NONE:
            raise ValueError(f'scope: unknown item "{k}" (one of {", ".join(SCOPE_ITEMS)})')
        if not isinstance(v, bool):
            raise ValueError(f'scope: "{k}" must be True or False')
        out[k] = v
    return out


def stamp_scope_allows(scope: Union[str, dict, None], kind: str) -> bool:
    """True when the scope lets a file of this kind (or this scope item) be stamped."""
    return resolve_scope(scope).get(_KIND_ITEM.get(kind, kind), False) is True


_KIND_BY_EXT = {**{e: "recording" for e in ("wav", "mp3", "m4a", "mp4", "ogg", "opus", "flac", "aac", "amr", "webm", "mov")},
                **{e: "transcript" for e in ("txt", "vtt", "srt")}, "eml": "message"}


def infer_kind(name: str) -> str:
    """The record kind a file name suggests (.wav is a recording, .txt a transcript, .eml a message); anything else is "file"."""
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    return _KIND_BY_EXT.get(ext, "file")


def hash_file(path: str, chunk: int = 1 << 20) -> dict[str, Any]:
    """{"sha256", "size"} of a regular file, read in chunks: a large recording is never loaded whole.

    Refuses a FIFO, device or directory (never blocks on one) and a file written to while it is read."""
    import os
    import stat
    # O_NONBLOCK: opening a FIFO with no writer returns at once, so the check below can refuse it.
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode):
            raise OSError("not a regular file")
        fixed = before.st_size > 0  # size 0 on a non-empty file is a pseudo file such as /proc
        h, size = hashlib.sha256(), 0
        while True:
            b = os.read(fd, chunk)
            if not b:
                break
            size += len(b)
            if fixed and size > before.st_size:
                raise OSError("file changed while it was being hashed (it grew)")
            h.update(b)
        if fixed:
            after = os.fstat(fd)
            if size != before.st_size or after.st_size != before.st_size or after.st_mtime_ns != before.st_mtime_ns or after.st_ino != before.st_ino:
                raise OSError("file changed while it was being hashed")
        return {"sha256": h.hexdigest(), "size": size}
    finally:
        os.close(fd)


def _bytes(x: Union[bytes, str]) -> bytes:
    return x.encode("utf-8") if isinstance(x, str) else bytes(x)


def _describe(it: dict[str, Any]) -> dict[str, Any]:
    name = it.get("name") if isinstance(it, dict) else None
    if not isinstance(name, str) or not 1 <= len(name) <= NAME_MAX:
        raise ValueError(f"record: name must be 1 to {NAME_MAX} characters")
    kind = it.get("kind")
    if kind not in _KIND_ITEM:
        raise ValueError(f'record: "{name}" has an unknown kind "{kind}" (one of {", ".join(_KIND_ITEM)})')
    if it.get("bytes") is not None:
        b = _bytes(it["bytes"])
        sha, size = hashlib.sha256(b).hexdigest(), len(b)
    elif isinstance(it.get("sha256"), str) and type(it.get("size")) is int and it["size"] >= 0:
        if not _HEX64.match(it["sha256"]):
            raise ValueError(f'record: "{name}" sha256 must be 64 lowercase hex characters')
        sha, size = it["sha256"], it["size"]
    else:
        raise ValueError(f'record: "{name}" needs bytes, or sha256 and size')
    out = {"name": name, "kind": kind, "sha256": sha, "size": size}
    if it.get("mime"):
        out["mime"] = it["mime"]
    return out


def _wire(env: dict[str, Any]) -> bytes:
    return jcs(env).encode("utf-8") if env.get("format") == "SJ1" else from_envelope(env)


def _stamp_json(out: StampOutcome) -> dict[str, Any]:
    if out.status == "stamped":
        return {"status": "stamped", "receipt": out.receipt}
    if out.status == "pending":
        return {"status": "pending", "id": out.id, "reason": out.reason}
    if out.status == "queue_full":
        return {"status": "queue_full", "id": out.id}
    return {"status": out.status, "reason": out.reason or out.status}


@dataclass
class StampRecordResult:
    #: None when nothing in the scope was left to stamp. Save it as JSON next to the files.
    bundle: Optional[dict[str, Any]]
    #: {"name", "kind"} of each item the scope left out.
    skipped: list[dict[str, str]] = field(default_factory=list)
    stamp: Optional[StampOutcome] = None


def stamp_record(v: Vernot, items: Iterable[dict[str, Any]], *, scope: Union[str, dict, None] = None,
                 subject: Optional[str] = None, context: Optional[dict[str, Any]] = None,
                 stamper: Optional[Stamper] = None, to: Optional[str] = None, blind: bool = True) -> StampRecordResult:
    """Hashes the items the scope allows, signs one message that lists them, and stamps it (one
    stamp for the whole bundle). Each item: name, kind (message, transcript, recording, file), and
    bytes (or text), or sha256 and size. Default scope "tools": a recording, transcript, message or
    file is skipped, not an error. Without a stamper the bundle is signed but not stamped.

    blind (default True): Vernot Cloud sees a key id, a digest and a signature only. Blind stamps
    need an ML-DSA-44 key signing binary wires; any other key or format is refused before anything
    is sent. blind=False stamps the whole bundle, so Cloud sees every file name and hash."""
    items = list(items)
    if not items:
        raise ValueError("record: no items")
    if len(items) > RECORD_MAX_ITEMS:
        raise ValueError(f"record: at most {RECORD_MAX_ITEMS} items in one bundle")
    sc = resolve_scope(scope)
    kept, skipped = [], []
    for it in items:
        k = it.get("kind") if isinstance(it, dict) else None
        (kept if sc.get(_KIND_ITEM.get(k, ""), False) else skipped).append(it)
    skipped_out = [{"name": it.get("name"), "kind": it.get("kind")} for it in skipped if isinstance(it, dict)]
    if not kept:
        return StampRecordResult(None, skipped_out)
    described = [_describe(it) for it in kept]
    if len({i["name"] for i in described}) != len(described):
        raise ValueError("record: two items have the same name")
    manifest: dict[str, Any] = {}
    if subject:
        manifest["subject"] = subject
    manifest["items"] = described
    if context:
        manifest["context"] = context
    msg = {"id": fresh_id("rec"), "type": "agent_output", "content": jcs(manifest), "confidence": None,
           "timestamp": iso_ms(v.now_ms()), "signature": "", "metadata": {RECORD_KEY: {"v": RECORD_VERSION}}}
    env = v.sign(msg, to or v.identity.key_id)  # type: ignore[arg-type]
    bundle: dict[str, Any] = {"vernot_record": RECORD_VERSION, "envelope": env, "manifest": manifest}
    out = None
    if stamper is not None:
        if env.get("format") == "SJ1":
            raise ValueError("record: a readable signed JSON (SJ1) bundle cannot be stamped; sign with format=\"binary\"")
        wire = from_envelope(env)
        if blind:
            try:
                blind_stamp_request(wire, v.identity.public_key)
            except Exception:
                raise ValueError("record: blind stamps need an ML-DSA-44 key signing binary wires; this key cannot be stamped blind. "
                                 "Pass blind=False to stamp the whole bundle (Vernot Cloud then sees file names and hashes, never the files).") from None
        out = queue_stamp(stamper, wire, even_if_down=True, blind=blind, signer_public_key=v.identity.public_key)()
        bundle["stamp"] = _stamp_json(out)
    return StampRecordResult(bundle, skipped_out, out)


@dataclass
class RecordReport:
    ok: bool
    problems: list[str] = field(default_factory=list)
    signer: str = ""
    signed_at: str = ""
    #: The receipt's trusted time, when a receipt was checked and passed.
    stamped_at: Optional[str] = None
    stamped: bool = False
    #: Per file in the bundle: {"name", "kind", "ok", "reason"?}.
    items: list[dict[str, Any]] = field(default_factory=list)


def verify_record(bundle: Any, files: dict[str, Any], peers: Union[Iterable[KeyRecord], KeyResolver], *,
                  receipt_resolver: Optional[KeyResolver] = None, receipt_logs: Optional[list[TrustedLog]] = None,
                  require_stamped: bool = False, signer: Optional[str] = None, allow_missing: bool = False) -> RecordReport:
    """Checks a bundle against the files you hold. files maps an item's name to its bytes, its text,
    or {"sha256", "size"} (hash_file). A changed file fails. A file you do not list is reported as
    "file not provided" and fails the bundle, unless allow_missing.

    receipt_resolver / receipt_logs: check the stamp receipt (attester keys and trusted logs) and
    judge the signing key at the receipt's trusted time, so a stamped bundle still verifies after
    its key expires. Any revocation still fails it (as verify_trail; stricter than TypeScript,
    which accepts a revocation dated after the receipt). require_stamped refuses a bundle without
    a verified receipt. signer: refuse unless this key id signed it."""
    rep = RecordReport(ok=False)
    if not isinstance(bundle, dict) or bundle.get("vernot_record") != RECORD_VERSION or not isinstance(bundle.get("envelope"), dict) \
            or not isinstance(bundle.get("manifest"), dict) or not isinstance(bundle["manifest"].get("items"), list):
        rep.problems.append("not a Vernot record bundle")
        return rep
    resolver: KeyResolver = peers if hasattr(peers, "resolve") else StaticKeyResolver(peers)  # type: ignore[arg-type]
    env = bundle["envelope"]
    try:
        wire = _wire(env)
    except Exception:
        rep.problems.append("unreadable envelope")
        return rep
    key_time = None
    stamp = bundle.get("stamp") if isinstance(bundle.get("stamp"), dict) else {}
    if receipt_resolver is not None and "receipt" in stamp:
        try:
            rv = verify_receipt(stamp["receipt"], wire, receipt_resolver, list(receipt_logs or []), signer_resolver=resolver)
        except Exception:
            rv = None
        if rv is None or not rv.ok:
            rep.problems.append(f"receipt {getattr(rv, 'reason', 'invalid_message')}")
            return rep
        key_time = parse_ts(rv.trusted_time)
        rep.stamped, rep.stamped_at = True, rv.trusted_time
    elif require_stamped:
        rep.problems.append("no receipt in the bundle" if receipt_resolver is not None else "require_stamped needs receipt_resolver to check the stamp")
        return rep
    kid = env.get("key_id", "")
    # Like verify_trail: the replay window is judged at the message's own signed time (an archived
    # bundle is old by design); key status at now, or at the receipt's trusted time when it verified.
    r = verify_envelope(env, VerifyOptions(resolver, _SignedTimeGuard(), [kid],
                                           now=(lambda kt=key_time: kt) if key_time is not None else None))
    if not r.verified:
        rep.problems.append(r.reject_reason or "not verified")
        return rep
    m = r.msg
    rep.signer, rep.signed_at = r.key_id, m["timestamp"]
    if signer is not None and r.key_id != signer:
        rep.problems.append("signed by a different key")
    meta = (m.get("metadata") or {}).get(RECORD_KEY)
    if m["type"] != "agent_output" or not isinstance(meta, dict) or meta.get("v") != RECORD_VERSION:
        rep.problems.append("the signed message is not a record bundle")
    signed_manifest = None
    try:
        signed_manifest = json.loads(m["content"])
    except Exception:
        rep.problems.append("the signed manifest is unreadable")
    if signed_manifest is not None and jcs(signed_manifest) != jcs(bundle["manifest"]):
        rep.problems.append("the bundle's manifest is not the one that was signed")
    listed = signed_manifest.get("items") if isinstance(signed_manifest, dict) else None
    for it in listed if isinstance(listed, list) else []:
        name, kind = it.get("name"), it.get("kind")
        f = files.get(name) if isinstance(name, str) else None
        if f is None:
            rep.items.append({"name": name, "kind": kind, "ok": False, "reason": MISSING})
            continue
        if isinstance(f, (bytes, bytearray, memoryview, str)):
            b = _bytes(f)  # type: ignore[arg-type]
            size, sha = len(b), (hashlib.sha256(b).hexdigest() if len(b) == it.get("size") else "")
        elif isinstance(f, dict) and isinstance(f.get("sha256"), str) and type(f.get("size")) is int:
            size, sha = f["size"], f["sha256"].lower()
        else:
            rep.items.append({"name": name, "kind": kind, "ok": False, "reason": "unreadable file entry"})
            continue
        if size != it.get("size"):
            rep.items.append({"name": name, "kind": kind, "ok": False, "reason": "size differs from the stamped file"})
            continue
        same = sha == it.get("sha256")
        rep.items.append({"name": name, "kind": kind, "ok": same, **({} if same else {"reason": "content differs from the stamped file"})})
    for i in rep.items:
        if not i["ok"] and not (allow_missing and i.get("reason") == MISSING):
            rep.problems.append(f"{i['name']}: {i['reason']}")
    rep.ok = not rep.problems
    return rep


class _SignedTimeGuard(ReplayGuard):
    """A replay guard for one stored message: freshness is judged at the message's own signed time."""

    def check(self, key_id: str, message_id: str, ts_ms: int, namespace: str = "nq") -> Optional[str]:
        self._now = lambda: ts_ms
        return super().check(key_id, message_id, ts_ms, namespace)
