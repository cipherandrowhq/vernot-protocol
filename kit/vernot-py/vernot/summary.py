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


_DIGIT = "0123456789"
_LONG = re.compile(r"[0-9](?:[ -]?[0-9]){13}")


def _card_lengths(d: str) -> tuple[int, ...]:
    """How long a card number that starts like this can be: Visa, Mastercard, Amex, Discover, Diners, JCB, UnionPay."""
    n = int(d[:4])
    if d[0] == "4":
        return (16, 19)
    if 5100 <= n < 5600 or 2221 <= n <= 2720 or 3528 <= n <= 3589:
        return (16,)
    if d[:2] in ("34", "37"):
        return (15,)
    if 300 <= n // 10 <= 305 or d[:2] in ("36", "38", "39"):
        return (14,)
    return (16, 17, 18, 19) if n == 6011 or 644 <= n // 10 <= 649 or d[:2] in ("65", "62") else ()


def _luhn(d: str) -> bool:
    return sum(sum(divmod(int(c) * (2 if i % 2 else 1), 10)) for i, c in enumerate(reversed(d))) % 10 == 0


def hide_cards(s: str) -> str:
    """Takes out numbers that look like payment cards, also written with spaces or dashes, and leaves the last four digits."""
    if not _LONG.search(s):
        return s
    out, i, n = [], 0, len(s)
    while i < n:
        digits, hit = "", 0
        if s[i] in _DIGIT and (i == 0 or s[i - 1] not in _DIGIT) and not (i > 1 and s[i - 1] == "." and s[i - 2] in _DIGIT):
            for j in range(i, n):
                last = j + 1 >= n or s[j + 1] not in _DIGIT
                if s[j] in " -" and not last:
                    continue
                if s[j] not in _DIGIT or len(digits) >= 19:
                    break
                digits += s[j]
                if len(digits) >= 14 and last and len(digits) in _card_lengths(digits) and _luhn(digits):
                    hit = j + 1
                    break
        if hit:
            out.append(f"(looks like a card number, ends {digits[-4:]})")
            i = hit
        else:
            out.append(s[i])
            i += 1
    return "".join(out)


def clean_summary(x: Any) -> Optional[str]:
    """One line of plain text with no card numbers: no control or direction marks, single spaces, at most SUMMARY_MAX characters."""
    return plain_line(hide_cards(_DROP.sub("", x))) if isinstance(x, str) else None


def plain_line(x: Any) -> Optional[str]:
    """The same, whatever its numbers look like: for names that are compared."""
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
