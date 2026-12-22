# SPDX-License-Identifier: Apache-2.0
"""The Vernot-Receipt HTTP header (spec 10.4.2): a pointer from an HTTP message to the receipt of
each VERNOT wire it carries. An RFC 9651 List of Strings, one per wire:

    Vernot-Receipt: "<hex SHA-256 of the wire>";log="<log_id>";index=<log_index>[;blind]

The header is not signed and proves nothing. A receiver fetches the receipt it points to and
verifies it (spec 10.4) against the wire it holds; a stripped or forged header costs nothing.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Mapping, NoReturn

RECEIPT_HEADER = "vernot-receipt"
MAX_RECEIPT_ITEMS = 16
MAX_RECEIPT_HEADER_BYTES = 4096
_MAX_INDEX = 999_999_999_999_999  # RFC 9651 Integer limit (15 digits)

_HEX64 = re.compile(r"[0-9a-f]{64}")
_KEY = re.compile(r"[a-z*][a-z0-9_\-.*]*")
_INT = re.compile(r"-?[0-9]{1,15}(?![0-9.])")
_TOKEN = re.compile(r"[A-Za-z*][A-Za-z0-9!#$%&'*+\-.^_`|~:/]*")


@dataclass(frozen=True)
class ReceiptPointer:
    message_sha256: str  # hex SHA-256 of the wire: what the receiver hashes to match the item to a wire it holds
    log_id: str  # the receipt log's log_id (hex SHA-256 of its public key)
    log_index: int
    blind: bool = False  # stamped as a blind request: the attestation holds SHA-256 of mu, not message_sha256

    def __post_init__(self) -> None:
        for k in ("message_sha256", "log_id"):
            v = getattr(self, k)
            if not isinstance(v, str) or not _HEX64.fullmatch(v):
                raise ValueError(f"receipt_header: {k} must be 64 lowercase hex")
        if type(self.log_index) is not int or not 0 <= self.log_index <= _MAX_INDEX:
            raise ValueError("receipt_header: log_index out of range")


def pointer_for(message_sha256: str, receipt: Mapping[str, Any], blind: bool = False) -> ReceiptPointer:
    """The pointer for a receipt, given the SHA-256 of the wire it was stamped for."""
    a = receipt["attestation"]
    return ReceiptPointer(message_sha256, a["log_id"], a["log_index"], blind)


def format_receipt_header(items: "list[ReceiptPointer]") -> str:
    """The header value. Raises ValueError with no items or more than 16."""
    if not 1 <= len(items) <= MAX_RECEIPT_ITEMS:
        raise ValueError("receipt_header: 1 to 16 items")
    return ", ".join(f'"{p.message_sha256}";log="{p.log_id}";index={p.log_index}{";blind" if p.blind else ""}' for p in items)


class _Token(str):
    """An RFC 9651 Token, kept apart from a String."""


def _fail() -> NoReturn:
    raise ValueError("receipt_header: malformed")


def _bare(s: str, i: int) -> "tuple[Any, int]":
    c = s[i:i + 1]
    if c == '"':
        out, i = [], i + 1
        while i < len(s):
            ch = s[i]
            if ch == '"':
                return "".join(out), i + 1
            if ch == "\\":
                i += 1
                ch = s[i:i + 1]
                if ch not in ('"', "\\") or not ch:
                    _fail()
            elif not " " <= ch <= "~":
                _fail()
            out.append(ch)
            i += 1
        _fail()
    if c == "?":
        if s[i + 1:i + 2] not in ("0", "1"):
            _fail()
        return s[i + 1] == "1", i + 2
    number = c == "-" or "0" <= c <= "9"
    m = (_INT if number else _TOKEN).match(s, i)
    if not m:
        _fail()
    return (int(m[0]) if number else _Token(m[0])), m.end()


def _skip(s: str, i: int, chars: str) -> int:
    while i < len(s) and s[i] in chars:
        i += 1
    return i


def _parse_list(s: str) -> "list[tuple[Any, dict[str, Any]]]":
    """Minimal RFC 9651 List parser: String, Integer, Boolean and Token; no inner lists."""
    out: "list[tuple[Any, dict[str, Any]]]" = []
    i = 0
    while True:
        if i >= len(s):
            _fail()  # empty, or a trailing comma
        value, i = _bare(s, i)
        params: "dict[str, Any]" = {}
        while s[i:i + 1] == ";":
            m = _KEY.match(s, _skip(s, i + 1, " "))
            if not m:
                _fail()
            i, v = m.end(), True
            if s[i:i + 1] == "=":
                v, i = _bare(s, i + 1)
            params[m[0]] = v  # RFC 9651: a later duplicate overwrites
        out.append((value, params))
        i = _skip(s, i, " \t")
        if i >= len(s):
            return out
        if s[i] != ",":
            _fail()
        i = _skip(s, i + 1, " \t")


def parse_receipt_header(value: str) -> "list[ReceiptPointer]":
    """Parses a Vernot-Receipt value (several header lines are joined with ", " first). Raises ValueError on
    anything malformed, too long, or with more than 16 items. Unknown parameters are ignored."""
    if len(value.encode("utf-8", "surrogatepass")) > MAX_RECEIPT_HEADER_BYTES:
        raise ValueError("receipt_header: too long")
    items = _parse_list(value.strip(" \t"))
    if len(items) > MAX_RECEIPT_ITEMS:
        raise ValueError("receipt_header: more than 16 items")
    out = []
    for v, params in items:
        log, index, blind = params.get("log"), params.get("index"), params.get("blind", False)
        if type(v) is not str or type(log) is not str or type(index) is not int:
            raise ValueError("receipt_header: item needs a string, log and index")
        if type(blind) is not bool:
            raise ValueError("receipt_header: blind must be a boolean")
        out.append(ReceiptPointer(v, log, index, blind))
    return out
