# SPDX-License-Identifier: Apache-2.0
"""Readable summaries: one short line an agent sends with a receipt, signed for exactly that receipt.

Same rules and bytes as the TypeScript SDK's receipts/summaryLine.ts. The line travels beside the stamp, never in the
receipt or the public log, and VERNOT Cloud keeps it only when an owner of the account turned the feature on."""
from __future__ import annotations

import base64
import hashlib
import json
import re
from typing import Any, Optional

from .blind import wire_mu
from .message import iso_ms
from .sdk import Identity, fresh_id
from .verify import sign_sj

SUMMARY_TYPE = "agent_message"
SUMMARY_KEY = "vernot.summary"
SUMMARY_MAX = 200
_DROP = re.compile("[\ud800-\udfff\u200e\u200f\u202a-\u202e\u2066-\u2069]")
_SPACE = re.compile("[\\s\\x00-\\x1f\\x7f-\\x9f\\ufeff]+")


def clean_summary(x: Any) -> Optional[str]:
    """One line of plain text: no control or direction marks, single spaces, at most SUMMARY_MAX characters."""
    if not isinstance(x, str):
        return None
    s = _SPACE.sub(" ", _DROP.sub("", x)).strip()
    if not s:
        return None
    return s if len(s) <= SUMMARY_MAX else s[: SUMMARY_MAX - 1].rstrip() + "\u2026"


def stamp_digest(wire: bytes, blind: bool, public_key: bytes) -> str:
    """The message_sha256 a receipt for this wire will hold."""
    return hashlib.sha256(wire_mu(wire, public_key) if blind else wire).hexdigest()


def sign_summary(identity: Identity, line: str, message_sha256: str, now_ms: int) -> str:
    """The signed line, as the Vernot-Summary header carries it. `line` must be clean."""
    env = sign_sj({"id": fresh_id("sum"), "type": SUMMARY_TYPE, "content": line, "confidence": None, "signature": "",  # type: ignore[typeddict-item]
                   "metadata": {SUMMARY_KEY: {"v": 1, "message_sha256": message_sha256}}, "timestamp": iso_ms(now_ms)},
                  identity.alg, identity.secret_key, identity.public_key, "0" * 64)
    return base64.urlsafe_b64encode(json.dumps(env, separators=(",", ":"), ensure_ascii=False).encode()).decode().rstrip("=")
