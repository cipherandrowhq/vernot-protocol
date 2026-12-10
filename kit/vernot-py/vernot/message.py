# SPDX-License-Identifier: Apache-2.0
"""The Section 4 message model and the checks a message must pass before it is signed."""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from importlib import resources
from typing import Any, TypedDict


class VernotJ(TypedDict):
    id: str
    type: str
    content: str
    confidence: float | None
    metadata: dict[str, Any]
    timestamp: str
    signature: str


class VernotError(ValueError):
    """A refusal with a spec Section 14 code."""

    def __init__(self, code: str, detail: str = ""):
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code = code


CODEBOOK: dict[str, Any] = json.loads(resources.files(__package__).joinpath("codebook.json").read_text("utf-8"))
TYPES: dict[str, int] = CODEBOOK["types"]
REVERSE_TYPES: dict[int, str] = {int(k): v for k, v in CODEBOOK["reverse_types"].items()}

MAX_DEPTH = 64
_TS_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z\Z")
# Unicode White_Space (Section 4).
_WS = "\t\n\v\f\r \u0085  " + "".join(chr(c) for c in range(0x2000, 0x200B)) + "    　"


def is_blank(s: str) -> bool:
    return all(c in _WS for c in s)


def _fail(detail: str) -> None:
    raise VernotError("invalid_message", detail)


def _check_str(s: Any, what: str) -> None:
    if not isinstance(s, str):
        _fail(f"{what} must be a string")
    try:
        b = s.encode("utf-8")
    except UnicodeEncodeError:
        _fail(f"{what} is not well-formed Unicode")
    if len(b) > 65535:
        _fail(f"{what} longer than 65535 bytes")


def _check_obj(o: Any, depth: int, path: str) -> None:
    if depth > MAX_DEPTH:
        _fail(f"metadata nesting deeper than {MAX_DEPTH}")
    if not isinstance(o, dict):
        _fail(f"{path} must be an object")
    if len(o) > 65535:
        _fail(f"{path} has more than 65535 keys")
    for k, v in o.items():
        _check_str(k, f"{path} key")
        p = f"{path}.{k}"
        if v is None or isinstance(v, bool):
            continue
        if isinstance(v, (int, float)):
            f = float(v)
            if f != f or f in (float("inf"), float("-inf")):
                _fail(f"{p} is not a finite number")
            continue
        if isinstance(v, str):
            _check_str(v, p)
            continue
        if isinstance(v, dict):
            _check_obj(v, depth + 1, p)
            continue
        _fail(f"{p} has an unsupported type ({type(v).__name__})")


def iso_ms(ms: int) -> str:
    d = datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    return d.strftime("%Y-%m-%dT%H:%M:%S.") + f"{ms % 1000:03d}Z"


def parse_ts(ts: str) -> int:
    """Milliseconds since the epoch for a Section 4 timestamp; raises for anything else."""
    if not isinstance(ts, str) or not _TS_RE.match(ts):
        _fail("timestamp must be YYYY-MM-DDTHH:MM:SS.sssZ")
    try:
        d = datetime.strptime(ts[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
    except ValueError:
        _fail("timestamp is not a real UTC time")
    ms = int(d.timestamp()) * 1000 + int(ts[20:23])
    if ms < 0:
        _fail("timestamp is not a real UTC time")
    return ms


def now_iso() -> str:
    import time
    return iso_ms(int(time.time() * 1000))


def assert_signable(msg: dict[str, Any]) -> None:
    """Raises VernotError('invalid_message') unless msg satisfies Section 4."""
    if not isinstance(msg, dict):
        _fail("message must be an object")
    _check_str(msg.get("id"), "id")
    if msg["id"] == "":
        _fail("id is empty")
    t = msg.get("type")
    if not isinstance(t, str) or t not in TYPES:
        _fail(f"unknown type {t!r}")
    _check_str(msg.get("content"), "content")
    if is_blank(msg["content"]):
        _fail("content is empty")
    c = msg.get("confidence")
    if c is not None:
        if isinstance(c, bool) or not isinstance(c, (int, float)) or not (0 <= c <= 1):
            _fail("confidence must be null or a number from 0 to 1")
    parse_ts(msg.get("timestamp"))  # type: ignore[arg-type]
    _check_obj(msg.get("metadata"), 0, "metadata")


def empty_msg() -> VernotJ:
    return {"id": "", "type": "", "content": "", "confidence": None, "metadata": {}, "timestamp": "", "signature": ""}
