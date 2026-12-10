# SPDX-License-Identifier: Apache-2.0
"""VERNOT-N body (spec Section 7): the binary form NQ signs. Port of src/vernot/encoderN.ts."""
from __future__ import annotations

import hashlib
import math
import re
import struct
from typing import Any

from .message import CODEBOOK, REVERSE_TYPES, TYPES, VernotError, VernotJ, assert_signable, iso_ms, parse_ts

VERSION_N = 0x0E
MAX_META_DEPTH = 64
MAX_TIMESTAMP_MS = 253402300799999

KEYS: dict[str, int] = CODEBOOK["keys"]
KEYS_V1 = set(CODEBOOK["keys_v1"])
VALUES: dict[str, int] = CODEBOOK["values"]
VALUES_V1 = set(CODEBOOK["values_v1"])
PREFIXES: dict[str, int] = CODEBOOK["id_prefixes"]
PREFIXES_V1 = set(CODEBOOK["id_prefixes_v1"])
REV_KEYS = {int(k): v for k, v in CODEBOOK["reverse_keys"].items()}
REV_VALUES = {int(k): v for k, v in CODEBOOK["reverse_values"].items()}
REV_PREFIXES = {int(k): v for k, v in CODEBOOK["reverse_prefixes"].items()}

_COMPACT_ID = re.compile(r"^([a-z]+)_([0-9a-f]{12})\Z")


def _lit(b: bytes, what: str) -> bytes:
    if len(b) > 65535:
        raise VernotError("invalid_message", f"{what} longer than 65535 bytes")
    return struct.pack(">H", len(b)) + b


def encode_meta(obj: dict[str, Any]) -> bytes:
    if len(obj) > 65535:
        raise VernotError("invalid_message", "too many metadata keys")
    out = [struct.pack(">H", len(obj))]
    for k, v in obj.items():
        out.append(bytes([0x80 | KEYS[k]]) if k in KEYS_V1 else b"\x00" + _lit(k.encode("utf-8"), "metadata key"))
        out.append(_enc_val(v))
    return b"".join(out)


def _enc_val(v: Any) -> bytes:
    if v is None:
        return b"\x00"
    if isinstance(v, bool):
        return bytes([0x06, 1 if v else 0])
    if isinstance(v, (int, float)):
        return b"\x01" + struct.pack(">d", float(v))
    if isinstance(v, str):
        if v in VALUES_V1:
            return bytes([0x02, VALUES[v]])
        return b"\x03" + _lit(v.encode("utf-8"), "metadata string")
    if isinstance(v, dict):
        return b"\x05" + encode_meta(v)
    raise VernotError("invalid_message", f"unsupported metadata value {type(v).__name__}")


def _conf_u16(c: float | None) -> int:
    if c is None:
        return 0xFFFF
    return max(0, min(10000, math.floor(c * 10000 + 0.5)))


def encode_body(msg: VernotJ, version: int = VERSION_N) -> bytes:
    """The N body without its digest, with `version` as its first byte (P in spec 8)."""
    assert_signable(msg)
    m = _COMPACT_ID.match(msg["id"])
    if m and m.group(1) in PREFIXES_V1:
        id_buf = bytes([PREFIXES[m.group(1)]]) + bytes.fromhex(m.group(2))
    else:
        id_buf = b"\x00" + _lit(msg["id"].encode("utf-8"), "id")
    ts = parse_ts(msg["timestamp"])
    content = msg["content"].encode("utf-8")
    return b"".join([
        bytes([version, TYPES[msg["type"]]]), struct.pack(">H", _conf_u16(msg["confidence"])), id_buf,
        struct.pack(">Q", ts), _lit(content, "content"), encode_meta(msg["metadata"]),
    ])


def encode_n(msg: VernotJ) -> bytes:
    """Unsigned VERNOT-N: body plus the version 1 digest."""
    body = encode_body(msg)
    dig = hashlib.sha256(f'{msg["id"]}|{msg["type"]}|{msg["content"]}|{msg["timestamp"]}'.encode("utf-8")).digest()
    return body + dig


class _Reader:
    def __init__(self, b: bytes, start: int, end: int):
        self.b, self.o, self.end = b, start, end

    def take(self, n: int, what: str) -> bytes:
        if self.o + n > self.end:
            raise VernotError("truncated", what)
        r = self.b[self.o:self.o + n]
        self.o += n
        return r

    def u8(self, what: str) -> int:
        return self.take(1, what)[0]

    def u16(self, what: str) -> int:
        return struct.unpack(">H", self.take(2, what))[0]

    def utf8(self, n: int, what: str) -> str:
        raw = self.take(n, what)
        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError:
            raise VernotError("invalid_message", "invalid UTF-8") from None


def _dec_meta(r: _Reader, depth: int) -> dict[str, Any]:
    if depth > MAX_META_DEPTH:
        raise VernotError("invalid_message", "metadata nesting too deep")
    count = r.u16("metadata count")
    out: dict[str, Any] = {}
    for _ in range(count):
        kb = r.u8("metadata key")
        if kb & 0x80:
            key = REV_KEYS.get(kb & 0x7F)
            if key is None:
                raise VernotError("unknown_metadata_key", f"key code {kb & 0x7F:#x}")
        elif kb == 0:
            key = r.utf8(r.u16("metadata key length"), "metadata key")
            if key in KEYS_V1:
                raise VernotError("invalid_message", "metadata key written literally but has a code")
        else:
            raise VernotError("invalid_message", f"metadata key byte {kb:#x}")
        if key in out:
            raise VernotError("invalid_message", "duplicate metadata key")
        out[key] = _dec_val(r, depth)
    return out


def _dec_val(r: _Reader, depth: int) -> Any:
    t = r.u8("metadata value tag")
    if t == 0x00:
        return None
    if t == 0x01:
        return struct.unpack(">d", r.take(8, "float64 value"))[0]
    if t == 0x02:
        c = r.u8("value code")
        v = REV_VALUES.get(c)
        if v is None:
            raise VernotError("unknown_metadata_value", f"value code {c:#x}")
        return v
    if t == 0x03:
        s = r.utf8(r.u16("string length"), "string value")
        if s in VALUES_V1:
            raise VernotError("invalid_message", "metadata value written literally but has a code")
        return s
    if t == 0x05:
        return _dec_meta(r, depth + 1)
    if t == 0x06:
        b = r.u8("boolean value")
        if b > 1:
            raise VernotError("invalid_message", "boolean byte not 0 or 1")
        return b == 1
    raise VernotError("invalid_message", f"reserved value tag {t:#x}")


def decode_body(buf: bytes, end: int | None = None) -> VernotJ:
    """Decodes P (any version byte) up to `end`, then checks Section 4. Signature field is empty."""
    end = len(buf) if end is None else end
    if end < 4:
        raise VernotError("truncated", "buffer too short")
    r = _Reader(buf, 1, end)
    tb = r.u8("type")
    typ = REVERSE_TYPES.get(tb)
    if typ is None:
        raise VernotError("unknown_type", f"type byte {tb:#x}")
    conf_raw = r.u16("confidence")
    if conf_raw > 10000 and conf_raw != 0xFFFF:
        raise VernotError("invalid_message", f"confidence {conf_raw}")
    first = r.u8("ID")
    if first == 0:
        mid = r.utf8(r.u16("ID length"), "ID content")
        m = _COMPACT_ID.match(mid)
        if m and m.group(1) in PREFIXES_V1:
            raise VernotError("invalid_message", "id written literally but has a compact form")
    else:
        p = REV_PREFIXES.get(first)
        if p is None:
            raise VernotError("invalid_message", f"ID prefix byte {first:#x}")
        mid = f"{p}_{r.take(6, 'ID hex bytes').hex()}"
    ts = struct.unpack(">Q", r.take(8, "timestamp"))[0]
    if ts > MAX_TIMESTAMP_MS:
        raise VernotError("invalid_message", "timestamp after 9999-12-31")
    content = r.utf8(r.u16("content length"), "content")
    meta = _dec_meta(r, 0)
    if r.o != end:
        raise VernotError("invalid_message", f"{end - r.o} trailing bytes")
    msg: VernotJ = {
        "id": mid, "type": typ, "content": content, "confidence": None if conf_raw == 0xFFFF else conf_raw / 10000,
        "metadata": meta, "timestamp": iso_ms(ts), "signature": "",
    }
    try:
        assert_signable(msg)
    except VernotError as e:
        raise VernotError("invalid_message", str(e)) from None
    return msg


def decode_n(buf: bytes) -> VernotJ:
    if len(buf) < 4:
        raise VernotError("truncated", "buffer too short")
    if buf[0] != VERSION_N:
        raise VernotError("unknown_version", f"{buf[0]:#x}")
    end = len(buf) - 32
    if end < 4:
        raise VernotError("truncated", "no room for digest")
    msg = decode_body(buf, end)
    msg["signature"] = buf[end:].hex()
    return msg
