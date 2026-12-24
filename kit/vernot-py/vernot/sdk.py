# SPDX-License-Identifier: Apache-2.0
"""High-level API: one identity, one set of trusted peers. Mirrors src/vernot/sdk.ts.

The wire is signed binary by default (NQ2, or NQ4 for a hybrid identity), carried in the
spec 6.3 JSON envelope. format="json" sends readable signed JSON (SJ1) instead. Either way
a verified message comes back as VERNOT-J.
"""
from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Iterable, Literal, Optional, Union

from . import composite, mldsa44
from .mldsa_levels import LEVELS
from .jcs import jcs
from .message import TYPES, VernotJ, empty_msg, now_iso
from .verify import (
    BROADCAST, COMPOSITE, ML_DSA_44, NQ_VERSION_FOR, KeyRecord, KeyResolver, ReplayGuard, StaticKeyResolver, VerifyOptions,
    VerifyResult, encode_nq, sha256_hex, sign_sj, to_envelope, verify_envelope,
)

__all__ = ["Identity", "create_identity", "public_record", "Vernot", "fresh_id", "new_message", "MESSAGE_TYPES", "BROADCAST"]


@dataclass(frozen=True)
class Identity:
    alg: str
    key_id: str
    public_key: bytes
    secret_key: bytes = field(repr=False)  # ML-DSA-44/65/87: 32-byte seed. Composite: 64 bytes (ML-DSA seed || Ed25519 key).


def create_identity(hybrid: bool = False, seed: Optional[bytes] = None, alg: str = ML_DSA_44) -> Identity:
    """A new signing identity. hybrid=True gives an ML-DSA-44 + Ed25519 composite key (RFC 10073).
    alg="ML-DSA-65", "ML-DSA-87" or "SLH-DSA-SHAKE-128f" gives an optional key (spec 8.8, 8.9): it signs its own NQ version and SJ1 only.
    SLH-DSA needs the optional slh-dsa package (pip install "vernot[slh]")."""
    if alg != ML_DSA_44:
        if hybrid or alg not in LEVELS:
            raise ValueError(f"create_identity: unknown alg {alg}")
        pk, sk = LEVELS[alg].keygen(seed)
        return Identity(alg, sha256_hex(pk), pk, sk)
    if hybrid:
        pk, sk = composite.keygen(seed)
        return Identity(COMPOSITE, sha256_hex(pk), pk, sk)
    pk, sk = mldsa44.keygen(seed)
    return Identity(ML_DSA_44, sha256_hex(pk), pk, sk)


def public_record(identity: Identity, agent_id: str = "", owner: str = "") -> KeyRecord:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    return KeyRecord(identity.key_id, identity.public_key, identity.alg, agent_id, owner, now, None, None)


def fresh_id(prefix: str = "msg") -> str:
    """A message id with 128 random bits (spec 4)."""
    return f"{prefix}_{os.urandom(16).hex()}"


MESSAGE_TYPES: tuple[str, ...] = tuple(TYPES)
"""Every message type the codebook knows (spec 5.1). A message with any other type is refused."""


def new_message(
    type: str,
    content: str,
    *,
    confidence: Optional[float] = None,
    metadata: Optional[dict[str, Any]] = None,
    id: Optional[str] = None,
    timestamp: Optional[str] = None,
) -> VernotJ:
    """A VERNOT-J message ready for sign(): a fresh id, the current time and an empty signature.

    content is text; for structured data pass json.dumps(data), or put small fields in metadata.
    The timestamp is YYYY-MM-DDTHH:MM:SS.sssZ, which datetime.isoformat() does not produce.
    """
    if type not in TYPES:
        raise ValueError(f"new_message: unknown type {type!r} (one of: {', '.join(MESSAGE_TYPES)})")
    if not isinstance(content, str):
        raise TypeError("new_message: content must be a str; use json.dumps(data) for structured content")
    return {
        "id": id if id is not None else fresh_id("msg"),
        "type": type,
        "content": content,
        "confidence": confidence,
        "metadata": dict(metadata) if metadata else {},
        "timestamp": timestamp if timestamp is not None else now_iso(),
        "signature": "",
    }


class Vernot:
    """Signs for one identity and verifies messages from trusted peers, in live mode."""

    def __init__(self, identity: Identity, peers: Union[Iterable[KeyRecord], KeyResolver],
                 format: Literal["binary", "json"] = "binary", replay_guard: Optional[ReplayGuard] = None,
                 require_signed: bool = True, now=None, xwing_seeds: Iterable[bytes] = (),
                 allow_batch: bool = False, allow_stream: bool = False, delegation: Optional[list[dict]] = None,
                 model: Optional[dict] = None):
        self.identity = identity
        self.resolver: KeyResolver = peers if hasattr(peers, "resolve") else StaticKeyResolver(peers)  # type: ignore[arg-type]
        self.format = format
        self.now = now
        self.replay_guard = replay_guard or ReplayGuard(now=now)
        self.require_signed = require_signed
        self.allow_batch, self.allow_stream = allow_batch, allow_stream  # spec 8.6, 8.7: both off by default
        self.delegation = list(delegation or [])  # spec 12.8: grant chain added to every message we sign
        self.model = model  # spec 12.9: model record added to every message we sign
        if model is not None:
            from .provenance import encode_provenance
            encode_provenance(model)  # refuse a malformed record now, not at the first sign
        self._batch_cache: set[str] = set()
        from .bqe import XWingKey
        self.xwing_keys = [XWingKey(s) for s in xwing_seeds]  # our BQE recipient keys (32-byte X-Wing seeds)

    def now_ms(self) -> int:
        return self.now() if self.now else int(time.time() * 1000)

    def sign(self, msg: VernotJ, to: str) -> dict[str, Any]:
        """Signs msg for recipient `to` (their signing key_id, or BROADCAST). Metadata is put in JCS order first."""
        msg = {**msg, "metadata": json.loads(jcs(self._with_delegation(msg.get("metadata"))))}  # type: ignore[assignment]
        idt = self.identity
        if self.format == "binary":
            return to_envelope(encode_nq(msg, idt.secret_key, idt.public_key, to, NQ_VERSION_FOR[idt.alg]))
        return sign_sj(msg, idt.alg, idt.secret_key, idt.public_key, to)

    def _with_delegation(self, meta: Optional[dict]) -> dict:
        from .delegation import DELEGATION_META_KEY, encode_chain
        m = dict(meta or {})
        if self.delegation and DELEGATION_META_KEY not in m:
            m[DELEGATION_META_KEY] = encode_chain(self.delegation)
        if self.model is not None:
            from .provenance import MODEL_META_KEY, encode_provenance
            if MODEL_META_KEY not in m:
                m[MODEL_META_KEY] = encode_provenance(self.model)
        return m

    def encrypt(self, msg: VernotJ, recipient_xwing_key: bytes, suite: Optional[int] = None) -> dict[str, Any]:
        """Signs and encrypts msg to one recipient's X-Wing public key (BQE, spec 9.5 and 9.8), in the JSON
        envelope. The suite follows the identity: 0x05 for a composite key, else 0x03 (or 0x04, the pre-hash
        form, if asked). Check that the recipient's X-Wing record lists the suite (spec 12.2) before sending."""
        from . import bqe
        idt = self.identity
        self._no_level("encrypt (BQE)")
        s = suite if suite is not None else (0x05 if idt.alg == COMPOSITE else 0x03)
        if (s == 0x05) != (idt.alg == COMPOSITE):
            raise ValueError("BQE suite 0x05 needs a composite identity, suites 0x03 and 0x04 an ML-DSA-44 one")
        msg = {**msg, "metadata": json.loads(jcs(self._with_delegation(msg.get("metadata"))))}  # type: ignore[assignment]
        return to_envelope(bqe.encode(msg, idt.secret_key, idt.public_key, recipient_xwing_key, s, self.now_ms()))

    def verify(self, env: Any, from_: Optional[Union[str, list[str]]] = None, *, any_sender: bool = False) -> VerifyResult:
        """Live check. Pass from_, the sender key_id(s) you expect: any other sender is refused
        (sender_mismatch). Without it the message is refused with sender_mismatch, before its replay slot is used.
        Wrappers and relays that cannot know the sender ahead pass any_sender=True: verified, but never actionable."""
        if from_ is None and not any_sender:
            # Refused before parsing or touching the replay guard, so the caller can retry with from_.
            return VerifyResult(False, None, "", empty_msg(), "sender_mismatch")
        expected = None if from_ is None else ([from_] if isinstance(from_, str) else list(from_))
        return verify_envelope(env, VerifyOptions(self.resolver, self.replay_guard, [self.identity.key_id], now=self.now,
                                                    xwing_keys=self.xwing_keys, expected_from=expected))

    # Opt-in batch (spec 8.6, for logs) and stream (spec 8.7, for telemetry and teleop) signing.

    def _no_level(self, what: str) -> None:
        if self.identity.alg in LEVELS:
            raise ValueError(f"{what} is not supported with an {self.identity.alg} identity yet (spec 8.8)")

    def _signer(self):
        self._no_level("batch and stream signing")
        from .batch_stream import Signer
        return Signer(self.identity.alg, self.identity.secret_key, self.identity.public_key)

    def sign_batch(self, items: Iterable[tuple[VernotJ, str]]) -> list[bytes]:
        """One signature over many (message, to) pairs; one wire per message. Never for actions."""
        from .batch_stream import sign_batch
        return sign_batch(list(items), self._signer(), signed_at=self.now_ms())

    def verify_batch(self, wire: bytes):
        """Verifies one batch-signed message. Needs allow_batch. Caches each verified batch root."""
        from .batch_stream import verify_batch_message
        return verify_batch_message(wire, self.resolver, [self.identity.key_id], self.replay_guard, self.allow_batch,
                                    now=self.now, cache=self._batch_cache)

    def open_stream(self, to: str):
        from .batch_stream import StreamSigner
        return StreamSigner(self._signer(), to, now=self.now)

    def receive_stream(self):
        """A receiver for one incoming stream. Needs allow_stream."""
        from .batch_stream import StreamReceiver
        return StreamReceiver(self.resolver, [self.identity.key_id], self.replay_guard, self.allow_stream, now=self.now)
