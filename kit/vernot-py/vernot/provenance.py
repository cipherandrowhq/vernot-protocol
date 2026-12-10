# SPDX-License-Identifier: Apache-2.0
"""Model provenance (spec 12.9). Mirrors src/vernot/provenance.ts.

Which model produced a message, carried in signed metadata under "vernot.model", so the agent's
signature (and any receipt over the wire) covers it. Prompts are never carried, only their SHA-256.

    model = model_provenance("anthropic", "claude-opus-5-5", system_prompt=SYSTEM)
    v = Vernot(me, peers, model=model)          # every message we sign carries it
    check_provenance(msg, required=True, model="claude-opus-5-5")
"""
from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Iterable, Optional, Union

from .jcs import jcs

__all__ = ["MODEL_META_KEY", "model_provenance", "encode_provenance", "parse_provenance", "check_provenance", "prompt_hash"]

MODEL_META_KEY = "vernot.model"
_HEX64 = re.compile(r"^[0-9a-f]{64}\Z")
_NAME = re.compile(r"^[\x21-\x7e](?:[\x20-\x7e]{0,254}[\x21-\x7e])?\Z")
_FIELDS = {"vernot_model", "provider", "model", "version", "prompt_sha256", "system_prompt_sha256"}
_UNSET: Any = object()


def prompt_hash(prompt: Any) -> str:
    """SHA-256 (hex) of a prompt as provenance hashes it: UTF-8 of a string, else of its JCS text."""
    text = prompt if isinstance(prompt, str) else jcs(prompt)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _shape_problem(p: Any) -> Optional[str]:
    if not isinstance(p, dict):
        return "not an object"
    for k in p:
        if k not in _FIELDS:
            return f"unknown field {k}"
    if p.get("vernot_model") != 1 or isinstance(p.get("vernot_model"), bool):
        return "vernot_model must be 1"
    for k in ("provider", "model"):
        if not isinstance(p.get(k), str) or not _NAME.match(p[k]):
            return f"bad {k}"
    if "version" in p and (not isinstance(p["version"], str) or not _NAME.match(p["version"])):
        return "bad version"
    for k in ("prompt_sha256", "system_prompt_sha256"):
        if k in p and (not isinstance(p[k], str) or not _HEX64.match(p[k])):
            return f"bad {k}"
    return None


def model_provenance(provider: str, model: str, version: Optional[str] = None, *, prompt: Any = _UNSET,
                     system_prompt: Any = _UNSET, prompt_sha256: Optional[str] = None,
                     system_prompt_sha256: Optional[str] = None) -> dict:
    """Builds the record, hashing any prompt given (a string, or any JSON value such as a chat message list)."""
    if prompt is not _UNSET and prompt_sha256 is not None:
        raise ValueError("model_provenance: give prompt or prompt_sha256, not both")
    if system_prompt is not _UNSET and system_prompt_sha256 is not None:
        raise ValueError("model_provenance: give system_prompt or system_prompt_sha256, not both")
    out: dict = {"vernot_model": 1, "provider": provider, "model": model}
    if version is not None:
        out["version"] = version
    ph = prompt_hash(prompt) if prompt is not _UNSET else prompt_sha256
    sh = prompt_hash(system_prompt) if system_prompt is not _UNSET else system_prompt_sha256
    if ph is not None:
        out["prompt_sha256"] = ph
    if sh is not None:
        out["system_prompt_sha256"] = sh
    bad = _shape_problem(out)
    if bad:
        raise ValueError(f"model_provenance: {bad}")
    return out


def encode_provenance(p: dict) -> str:
    """The metadata value for "vernot.model": the record's JCS text."""
    bad = _shape_problem(p)
    if bad:
        raise ValueError(f"encode_provenance: {bad}")
    return jcs(p)


def parse_provenance(v: Any) -> Optional[dict]:
    """Parses a "vernot.model" metadata value. None when it is not a well-formed record in JCS form."""
    if not isinstance(v, str):
        return None
    try:
        o = json.loads(v)
    except Exception:
        return None
    if _shape_problem(o) or jcs(o) != v:
        return None
    return o


Want = Union[None, str, Iterable[str]]


def _one(want: Want, got: Optional[str]) -> bool:
    if want is None:
        return True
    if isinstance(want, str):
        return want == got
    return got is not None and got in list(want)


def check_provenance(msg: dict, *, required: bool = False, provider: Want = None, model: Want = None,
                     version: Optional[str] = None, prompt_sha256: Optional[str] = None,
                     system_prompt_sha256: Optional[str] = None) -> dict:
    """Reads and checks the record a verified message carries. Every expectation given must match."""
    raw = (msg.get("metadata") or {}).get(MODEL_META_KEY)
    if raw is None:
        return {"ok": False, "reason": "provenance_required"} if required else {"ok": True, "none": True}
    p = parse_provenance(raw)
    if p is None:
        return {"ok": False, "reason": "provenance_invalid"}
    for name, ok in (("provider", _one(provider, p["provider"])), ("model", _one(model, p["model"])),
                     ("version", _one(version, p.get("version"))), ("prompt_sha256", _one(prompt_sha256, p.get("prompt_sha256"))),
                     ("system_prompt_sha256", _one(system_prompt_sha256, p.get("system_prompt_sha256")))):
        if not ok:
            return {"ok": False, "reason": "provenance_mismatch", "detail": name}
    return {"ok": True, "model": p}
