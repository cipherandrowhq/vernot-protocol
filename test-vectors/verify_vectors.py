#!/usr/bin/env python3
"""Independent VERNOT-B verifier — pure Python stdlib, zero dependencies.

This is deliberately a SECOND implementation of the VERNOT-B wire decoder,
written only from the documented layout (src/vernot/encoder.ts header), so an
encoder bug in the TypeScript implementation cannot silently self-validate.

Checks per vector in test-vectors/vernot-b.json:
  1. wire decodes per the documented v2 layout (version, type, confidence,
     length-prefixed id/content/metadata/timestamp, 32-byte trailing hash)
  2. decoded fields == the vector's source message (UTF-8, JSON metadata)
  3. recomputed SHA-256(id|type|content|timestamp) == embedded 32 bytes ==
     the vector's integrity_hash_sha256_hex
  4. confidence uint16 == round(confidence * 10000)

Exit 0 = all vectors verified; non-zero with a report otherwise.

Run: python3 test-vectors/verify_vectors.py
"""
import base64
import hashlib
import json
import struct
import sys
from pathlib import Path

TYPE_MAP = {
    0x01: "deal_proposal", 0x02: "deal_counter", 0x03: "deal_accept",
    0x04: "deal_reject", 0x05: "support_query", 0x06: "support_response",
    0x07: "fallback_response", 0x08: "error", 0x09: "reasoning",
    0x10: "contract_solicitation", 0x11: "contract_response",
    0x12: "contract_award", 0x13: "contract_modification",
    0x14: "classified_request", 0x15: "classified_response",
}


def decode_vernot_b(wire: bytes) -> dict:
    if wire[0] not in (0x02, 0x03):
        raise ValueError(f"unsupported version byte 0x{wire[0]:02x}")
    version, type_byte = wire[0], wire[1]
    msg_type = TYPE_MAP.get(type_byte)
    if msg_type is None:
        raise ValueError(f"unknown type byte 0x{type_byte:02x}")
    (conf_u16,) = struct.unpack_from(">H", wire, 2)
    off = 4

    def read_block(off: int) -> tuple[bytes, int]:
        (n,) = struct.unpack_from(">I", wire, off)
        off += 4
        return wire[off:off + n], off + n

    id_b, off = read_block(off)
    content_b, off = read_block(off)
    meta_b, off = read_block(off)
    ts_b, off = read_block(off)
    sig = wire[off:off + 32]
    off += 32
    if version == 0x02 and off != len(wire):
        raise ValueError(f"trailing bytes: consumed {off} of {len(wire)}")
    return {
        "version": version,
        "type": msg_type,
        "confidence_u16": conf_u16,
        "id": id_b.decode("utf-8"),
        "content": content_b.decode("utf-8"),
        "metadata": json.loads(meta_b.decode("utf-8")),
        "timestamp": ts_b.decode("utf-8"),
        "embedded_hash_hex": sig.hex(),
    }


def verify(vector: dict) -> list[str]:
    errors = []
    msg = vector["message"]
    decoded = decode_vernot_b(base64.b64decode(vector["wire_base64"]))

    for field in ("id", "type", "content", "timestamp"):
        if decoded[field] != msg[field]:
            errors.append(f"{field}: decoded {decoded[field]!r} != source {msg[field]!r}")
    if decoded["metadata"] != (msg.get("metadata") or {}):
        errors.append(f"metadata mismatch: {decoded['metadata']!r}")
    if decoded["confidence_u16"] != round(msg["confidence"] * 10000):
        errors.append(f"confidence: {decoded['confidence_u16']} != {round(msg['confidence'] * 10000)}")

    payload = f"{msg['id']}|{msg['type']}|{msg['content']}|{msg['timestamp']}".encode("utf-8")
    recomputed = hashlib.sha256(payload).hexdigest()
    if recomputed != decoded["embedded_hash_hex"]:
        errors.append(f"embedded hash {decoded['embedded_hash_hex']} != recomputed {recomputed}")
    if recomputed != vector["integrity_hash_sha256_hex"]:
        errors.append("vector integrity_hash field does not match recomputed hash")
    return errors


def main() -> int:
    path = Path(__file__).parent / "vernot-b.json"
    data = json.loads(path.read_text())
    failures = 0
    for v in data["vectors"]:
        errs = verify(v)
        if errs:
            failures += 1
            print(f"FAIL {v['description']}")
            for e in errs:
                print(f"  - {e}")
        else:
            print(f"ok   {v['description']} ({v['wire_bytes']} wire bytes)")
    if failures:
        print(f"\n{failures} vector(s) failed")
        return 1
    print(f"\nall {len(data['vectors'])} vectors verified by the independent decoder")
    return 0


if __name__ == "__main__":
    sys.exit(main())
