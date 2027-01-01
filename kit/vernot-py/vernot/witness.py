# SPDX-License-Identifier: Apache-2.0
"""Checks witness cosignatures on a checkpoint note (C2SP signed-note, tlog-cosignature).

Mirrors src/vernot/receipts/witness.ts: Ed25519 (type 0x04) and ML-DSA-44 (type 0x06) cosignatures
in checkpoint form. A cosignature is extra evidence; it never replaces the log's own signature.
"""
from __future__ import annotations

import base64
import hashlib
import re
import time as _time
from dataclasses import dataclass
from typing import Optional

from . import ed25519_strict, mldsa44

SIG_COSIG_ED25519 = 0x04
SIG_COSIG_MLDSA44 = 0x06
_MLDSA44_SIG = 2420
_MLDSA44_PK = 1312
_SIG_LINE = re.compile(r"^— (\S+) ([A-Za-z0-9+/=]+)$")


class WitnessError(ValueError):
    pass


@dataclass(frozen=True)
class Witness:
    name: str
    type: int
    public_key: bytes


def _from_b64(s: str) -> bytes:
    if not re.fullmatch(r"[A-Za-z0-9+/]*={0,2}", s) or len(s) % 4:
        raise ValueError("bad base64")
    out = base64.b64decode(s)
    if base64.b64encode(out).decode() != s:  # canonical only
        raise ValueError("bad base64")
    return out


def note_key_id(name: str, type_: int, public_key: bytes) -> bytes:
    return hashlib.sha256(name.encode() + bytes([0x0A, type_]) + public_key).digest()[:4]


def parse_witness_key(vkey: str) -> Witness:
    """Parses a C2SP verifier key "name+hex(keyid)+base64(type||pk)" for a cosigner."""
    m = re.fullmatch(r"([^+\s]+)\+([0-9a-f]{8})\+([A-Za-z0-9+/=]+)", vkey)
    if not m:
        raise WitnessError("witness: bad verifier key")
    try:
        raw = _from_b64(m.group(3))
    except ValueError:
        raise WitnessError("witness: bad verifier key") from None
    if not raw:
        raise WitnessError("witness: unsupported key type or length")
    type_, pk = raw[0], raw[1:]
    if not ((type_ == SIG_COSIG_ED25519 and len(pk) == 32) or (type_ == SIG_COSIG_MLDSA44 and len(pk) == _MLDSA44_PK)):
        raise WitnessError("witness: unsupported key type or length")
    if len(m.group(1).encode()) > 255:
        raise WitnessError("witness: name longer than 255 bytes")
    if note_key_id(m.group(1), type_, pk).hex() != m.group(2):
        raise WitnessError("witness: key id does not match")
    return Witness(m.group(1), type_, pk)


def _split_note(note: str) -> Optional[tuple[str, list[str]]]:
    i = note.find("\n\n")
    if i < 0 or not note.endswith("\n"):
        return None
    sigs = note[i + 2:].split("\n")
    sigs.pop()
    if not sigs or any(not _SIG_LINE.match(s) for s in sigs):
        return None
    return note[: i + 1], sigs


def _body_fields(body: str) -> Optional[tuple[str, int, bytes, list[str]]]:
    lines = body.split("\n")
    lines.pop()
    if len(lines) < 3 or not re.fullmatch(r"0|[1-9][0-9]{0,15}", lines[1]):  # 2^53 - 1 has 16 digits
        return None
    try:
        root = _from_b64(lines[2])
    except ValueError:
        return None
    size = int(lines[1])
    if len(root) != 32 or size > 2**53 - 1:
        return None
    return lines[0], size, root, lines


def _u64(n: int) -> bytes:
    return n.to_bytes(8, "big")


def _mldsa_message(name: str, origin: str, t: int, size: int, root: bytes) -> bytes:
    n, o = name.encode(), origin.encode()
    if not n or len(n) > 255 or not o or len(o) > 255:
        raise ValueError("witness: name or origin length")
    return b"subtree/v1\n\0" + bytes([len(n)]) + n + _u64(t) + bytes([len(o)]) + o + _u64(0) + _u64(size) + root


def _check(line: str, body: str, w: Witness) -> Optional[int]:
    m = _SIG_LINE.match(line)
    if not m or m.group(1) != w.name:
        return None
    try:
        blob = _from_b64(m.group(2))
    except ValueError:
        return None
    if len(blob) < 12 or blob[:4] != note_key_id(w.name, w.type, w.public_key):
        return None
    t = int.from_bytes(blob[4:12], "big")
    if t > 2**53 - 1 or t == 0:  # 0 marks a subtree signature
        return None
    sig = blob[12:]
    f = _body_fields(body)
    if f is None:
        return None
    origin, size, root, lines = f
    try:
        if w.type == SIG_COSIG_ED25519:
            if len(sig) != 64:
                return None
            plain = "\n".join(lines[:3]) + "\n"

            def msg(b: str) -> bytes:
                return f"cosignature/v1\ntime {t}\n{b}".encode()

            ok = ed25519_strict.verify(sig, msg(body), w.public_key) or (plain != body and ed25519_strict.verify(sig, msg(plain), w.public_key))
            return t if ok else None
        if w.type == SIG_COSIG_MLDSA44:
            if len(sig) != _MLDSA44_SIG:
                return None
            return t if mldsa44.verify(sig, _mldsa_message(w.name, origin, t, size, root), w.public_key) else None
    except Exception:
        return None
    return None


def cosignatures(note: str, witnesses: list[Witness], now_seconds: Optional[int] = None, max_skew_seconds: int = 300) -> list[tuple[str, int]]:
    """Valid cosignatures on a note, at most one per witness: (witness name, time)."""
    n = _split_note(note)
    if n is None:
        return []
    body, sigs = n
    out: list[tuple[str, int]] = []
    for w in witnesses:
        for line in sigs:
            t = _check(line, body, w)
            if t is None:
                continue
            if now_seconds is not None and t > now_seconds + max_skew_seconds:
                continue
            out.append((w.name, t))
            break
    return out


def meets_witness_quorum(note: str, witnesses: list[Witness], quorum: int, now_seconds: Optional[int] = None) -> bool:
    """True when at least `quorum` distinct witnesses cosigned the note."""
    if not (isinstance(quorum, int) and quorum >= 1):
        raise ValueError("witness: quorum must be a whole number >= 1")
    if len({w.name for w in witnesses}) != len(witnesses):
        raise WitnessError("witness: duplicate witness name")
    if len({(w.type, w.public_key) for w in witnesses}) != len(witnesses):
        raise WitnessError("witness: two witnesses share a key")
    return len(cosignatures(note, witnesses, now_seconds)) >= quorum


def now_seconds() -> int:
    return int(_time.time())
