# SPDX-License-Identifier: Apache-2.0
"""Blind stamp requests (spec 10.4.1), same bytes as the TypeScript SDK's blindStampRequest.

A blind request carries the signer's key_id, mu (the 64-byte ML-DSA message representative
of FIPS 204) and the signature, never the message. The stamp service checks the signature
from mu; anyone holding the wire can recompute mu and match the receipt.

request = 0xB1 || version (0x11 NQ2 | 0x12 NQ3) || key_id (32) || mu (64) || sig (2420)
"""
from __future__ import annotations

import hashlib

from .mldsa44 import mu_of, prehash_message

BLIND_REQUEST = 0xB1
BLIND_RULE_SET = "vernot-blind@1"
SIG_SIZE, KEY_ID_SIZE, MU_SIZE = 2420, 32, 64
BLIND_REQUEST_SIZE = 2 + KEY_ID_SIZE + MU_SIZE + SIG_SIZE
NQ2, NQ3 = 0x11, 0x12
_CTX = {NQ2: b"vernot-nq-v2", NQ3: b"vernot-nq-v3"}


def _mu(public_key: bytes, m_prime: bytes) -> bytes:
    return mu_of(public_key, m_prime)


def wire_mu(wire: bytes, public_key: bytes) -> bytes:
    """mu of an NQ2 or NQ3 wire's signed bytes under the signer's public key."""
    version = wire[0] if wire else -1
    if version not in _CTX:
        raise ValueError("blind_unsupported_format: blind stamping takes NQ2 or NQ3 wires")
    signed = wire[: len(wire) - SIG_SIZE]
    ctx = _CTX[version]
    if version == NQ2:
        return _mu(public_key, bytes([0, len(ctx)]) + ctx + signed)
    return _mu(public_key, prehash_message(signed, ctx))


# Offset of the message id's first byte in an NQ2 / NQ3 wire: version, type, confidence (2).
_ID_AT = 4


def has_compact_id(wire: bytes) -> bool:
    """True when the wire's message id uses the 7-byte compact form (prefix byte + 48 bits)."""
    return len(wire) > _ID_AT and wire[_ID_AT] != 0


def blind_stamp_request(wire: bytes, public_key: bytes) -> bytes:
    """The blind request for an NQ2 or NQ3 wire signed by public_key.

    Refuses a wire whose message id is in the 7-byte compact form (blind_low_entropy_id): mu is
    guessable when the message is, so spec 10.4.1 requires at least 96 CSPRNG bits in the id of a
    blind-stamped message (the SDK's default ids carry 128)."""
    if wire and wire[0] in _CTX and has_compact_id(wire):
        raise ValueError("blind_low_entropy_id: a compact (48-bit) message id must not be stamped blind; "
                         "use a random 128-bit id")
    return blind_request_of(wire, public_key)


def blind_request_of(wire: bytes, public_key: bytes) -> bytes:
    """The blind request for a wire, with no id check. Verifiers use it to rebuild the request a
    receipt was made for, so receipts issued before the id rule still check."""
    if len(wire) < 4 + 2 * KEY_ID_SIZE + SIG_SIZE:
        raise ValueError("truncated")
    sig_start = len(wire) - SIG_SIZE
    key_id = wire[sig_start - KEY_ID_SIZE:sig_start]
    if hashlib.sha256(public_key).digest() != key_id:
        raise ValueError("key_mismatch")
    return bytes([BLIND_REQUEST, wire[0]]) + key_id + wire_mu(wire, public_key) + wire[sig_start:]


def blind_digest_hex(request: bytes) -> str:
    """What a blind receipt's message_sha256 holds: SHA-256 of mu."""
    if len(request) != BLIND_REQUEST_SIZE or request[0] != BLIND_REQUEST:
        raise ValueError("not a blind request")
    return hashlib.sha256(request[2 + KEY_ID_SIZE:2 + KEY_ID_SIZE + MU_SIZE]).hexdigest()


def check_blind_request(request: bytes, public_key: bytes) -> str:
    """What the stamp service decides for a blind request under the signer's key: "ok", or the error
    code (unknown_version, truncated, blind_unsupported_format, key_mismatch, bad_signature). Used by
    test-vectors/vernot-blind-negative.json; same answers as the TypeScript checkBlindRequest."""
    from .mldsa44 import verify_mu

    if not request or request[0] != BLIND_REQUEST:
        return "unknown_version"
    if len(request) != BLIND_REQUEST_SIZE:
        return "truncated"
    if request[1] not in _CTX:
        return "blind_unsupported_format"
    mu_at = 2 + KEY_ID_SIZE
    if hashlib.sha256(public_key).digest() != request[2:mu_at]:
        return "key_mismatch"
    return "ok" if verify_mu(request[mu_at + MU_SIZE:], request[mu_at:mu_at + MU_SIZE], public_key) else "bad_signature"
