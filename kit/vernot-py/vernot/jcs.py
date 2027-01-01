# SPDX-License-Identifier: Apache-2.0
"""JCS (RFC 8785) canonical JSON and strict I-JSON (RFC 7493) parsing, as in src/vernot/jcs.ts and ijson.ts."""
from __future__ import annotations

import json
import math
import re
from typing import Any

MAX_SAFE = 2**53 - 1


class IJsonError(ValueError):
    """Raised for text that is not I-JSON. Maps to invalid_message or binding_mismatch."""


def _well_formed(s: str) -> bool:
    try:
        s.encode("utf-8")
        return True
    except UnicodeEncodeError:
        return False


def es_number(x: float | int) -> str:
    """ECMAScript Number::toString, which JCS uses for numbers."""
    if isinstance(x, bool):
        raise TypeError("bool is not a number")
    if isinstance(x, int):
        if abs(x) > MAX_SAFE:
            raise IJsonError("integer beyond 2^53 - 1")
        x = float(x)
    if not math.isfinite(x):
        raise IJsonError("number is not finite")
    if x == 0:
        return "0"
    if x < 0:
        return "-" + es_number(-x)
    r = repr(x)
    mant, _, exp = r.partition("e")
    e = int(exp) if exp else 0
    ip, _, fp = mant.partition(".")
    if fp == "0":
        fp = ""
    digits = ip + fp
    n = len(ip) + e  # value = 0.digits * 10^n
    stripped = digits.lstrip("0")
    n -= len(digits) - len(stripped)
    digits = stripped.rstrip("0") or "0"
    k = len(digits)
    if k <= n <= 21:
        return digits + "0" * (n - k)
    if 0 < n <= 21:
        return digits[:n] + "." + digits[n:]
    if -6 < n <= 0:
        return "0." + "0" * (-n) + digits
    ex = n - 1
    sign = "+" if ex >= 0 else "-"
    head = digits if k == 1 else digits[0] + "." + digits[1:]
    return f"{head}e{sign}{abs(ex)}"


def _str(s: str) -> str:
    if not _well_formed(s):
        raise IJsonError("unpaired surrogate")
    return json.dumps(s, ensure_ascii=False)


def jcs(v: Any) -> str:
    """The JCS serialisation of an I-JSON value. Raises IJsonError for values outside I-JSON."""
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, float) and v.is_integer() and abs(v) > MAX_SAFE:
        # Same rule as is_ijson_value and the TypeScript jcs: an integral number beyond 2^53 - 1
        # is outside I-JSON whether it arrived as 9007199254740993 or 9.007199254740994e15.
        raise IJsonError("integer beyond 2^53 - 1")
    if isinstance(v, (int, float)):
        return es_number(v)
    if isinstance(v, str):
        return _str(v)
    if isinstance(v, (list, tuple)):
        return "[" + ",".join(jcs(x) for x in v) + "]"
    if isinstance(v, dict):
        for k in v:
            if not isinstance(k, str):
                raise IJsonError("member names must be strings")
        keys = sorted(v.keys(), key=lambda k: k.encode("utf-16-be", "surrogatepass"))
        return "{" + ",".join(_str(k) + ":" + jcs(v[k]) for k in keys) + "}"
    raise IJsonError(f"not a JSON value: {type(v).__name__}")


def is_ijson_value(v: Any, depth: int = 0) -> bool:
    if depth > 256:
        return False
    if v is None or isinstance(v, bool):
        return True
    if isinstance(v, int):
        return abs(v) <= MAX_SAFE
    if isinstance(v, float):
        return math.isfinite(v) and (not v.is_integer() or abs(v) <= MAX_SAFE)
    if isinstance(v, str):
        return _well_formed(v)
    if isinstance(v, (list, tuple)):
        return all(is_ijson_value(x, depth + 1) for x in v)
    if isinstance(v, dict):
        return all(isinstance(k, str) and _well_formed(k) and is_ijson_value(x, depth + 1) for k, x in v.items())
    return False


_NUM = re.compile(r"^-?([0-9]*)(?:\.([0-9]*))?(?:[eE]([+-]?[0-9]+))?\Z")


def _decimal_key(lit: str) -> str:
    m = _NUM.match(lit)
    if not m:
        return lit
    whole = (m.group(1) or "") + (m.group(2) or "")
    lead = len(whole) - len(whole.lstrip("0"))
    digits = whole[lead:].rstrip("0")
    if not digits:
        return "0"
    exp = len(m.group(1) or "") - lead + int(m.group(3) or 0)
    return ("-" if lit.startswith("-") else "") + f"{digits}e{exp}"


def _no_dups(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k, v in pairs:
        if k in out:
            raise IJsonError(f"duplicate member {k!r}")
        if not _well_formed(k):
            raise IJsonError("unpaired surrogate")
        out[k] = v
    return out


def _num(lit: str) -> float | int:
    if re.fullmatch(r"-?(0|[1-9][0-9]*)", lit):
        n = int(lit)
        if abs(n) > MAX_SAFE:
            raise IJsonError("integer beyond 2^53 - 1")
        return n
    f = float(lit)
    if not math.isfinite(f):
        raise IJsonError("number out of range")
    if f.is_integer() and abs(f) > MAX_SAFE:
        raise IJsonError("integer beyond 2^53 - 1")
    if _decimal_key(lit) != _decimal_key(es_number(f)):
        raise IJsonError("number not exactly representable")
    return f


def _reject_const(c: str) -> Any:
    raise IJsonError(f"{c} is not JSON")


def utf16_len(s: str) -> int:
    """Length in UTF-16 code units, which is how JavaScript counts: the limits of the spec are in these."""
    return len(s) + sum(c > "\uffff" for c in s)


def finite(v) -> bool:
    """A finite number as a double holds it: an int too large for one is Infinity in JavaScript, not an error."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return False
    try:
        return math.isfinite(v)
    except OverflowError:
        return False


def _check_value(v: Any, depth: int = 0) -> None:
    if depth > 256:
        raise IJsonError("too deep")
    if isinstance(v, str):
        if not _well_formed(v):
            raise IJsonError("unpaired surrogate")
    elif isinstance(v, list):
        for x in v:
            _check_value(x, depth + 1)
    elif isinstance(v, dict):
        for x in v.values():
            _check_value(x, depth + 1)


def parse_ijson(text: str | bytes) -> Any:
    """Strict parse: refuses duplicate names, unpaired surrogates, big integers, inexact numbers and nesting past 256."""
    if isinstance(text, bytes):
        try:
            text = text.decode("utf-8")
        except UnicodeDecodeError as e:
            raise IJsonError("not UTF-8") from e
    try:
        v = json.loads(text, object_pairs_hook=_no_dups, parse_int=_num, parse_float=_num, parse_constant=_reject_const)
    except IJsonError:
        raise
    except (ValueError, RecursionError) as e:
        raise IJsonError(str(e)) from e
    _check_value(v)
    return v
