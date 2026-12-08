# What to build

Write `impl/impl.py`, a Python 3 module built from `VERNOT-SPEC.md` alone. A grader you will not see
calls these functions with the published test vectors:

    j_digest(message: dict) -> str                  lowercase hex, spec 6.2
    encode_n(message: dict) -> bytes                spec 7
    decode_n(wire: bytes) -> dict                   spec 7. On reject, raise an exception whose
                                                    .code attribute is the spec 14 error code (str).
                                                    The dict uses the spec 4 field names (id, content,
                                                    confidence, ...). Absent confidence reads as None.
    confidence_to_uint16(confidence: float) -> int  spec 7.1
    make_verifier(keys: dict, config: dict) -> V
    V.verify(wire: bytes, clock_ms: int) -> str     "verified", or the spec 14 error code.
                                                    clock_ms is the receiver's clock in Unix ms.
                                                    One V keeps its seen-set across calls.

`message` is the spec 4 message as a JSON object (the same object VERNOT-J carries), e.g. `timestamp`
is an RFC 3339 string.

`keys` holds some of (base64 is standard or url-safe, padding optional):

    signer_public_key_b64          the ML-DSA-44 public key of the only signer
    signer_key_id_hex              its key_id
    recipient_secret_key_b64       the receiver's X-Wing secret key (32-byte seed form)
    recipient_signing_key_id_hex   the receiver's own ML-DSA key_id (NQ `to` field)
    recipient_xwing_key_id_hex     the receiver's X-Wing key_id (BQE)
    recipient_key_id_hex           same as recipient_xwing_key_id_hex in some files

`config` holds some of:

    key_mode            "direct": the signer public key is given to you (spec 8.2).
                        "registry": you resolve the signer by key_id; only the one signer exists.
    signer_status       "active" (default), "revoked" (revoked_at is 1 ms before the clock),
                        "expired" (expires_at is 1 ms before the clock), "unknown" (not found).
    own_key_ids         the receiver's ML-DSA key_ids (accepted `to` values)
    own_xwing_key_ids   the receiver's X-Wing key_ids
    accept_broadcast    bool
    allow_legacy_nq     bool, policy switch for NQ version 1
    allow_bqe_suite2    bool, policy switch for BQE suite 0x02
    window_ms, skew_ms  freshness window W and allowed skew K
    mode                "live"

Crypto available: `cryptography` 50 (`mldsa.MLDSA44PrivateKey/PublicKey`, `mlkem` ML-KEM-768,
X25519, AESGCM, hashes). Two primitive test vector files sit next to the spec.
