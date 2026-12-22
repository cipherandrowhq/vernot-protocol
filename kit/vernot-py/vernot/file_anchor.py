# SPDX-License-Identifier: Apache-2.0
"""Checking a file against its self-run anchor (`vernot verify-anchor`), offline.

Port of the checking side of the TypeScript SDK's selfAnchor.ts. The record (<file>.anchor.json) holds the
file's SHA-256, RFC 3161 tokens over it and an OpenTimestamps proof. Making and finishing a record talks to
outside services and is not ported: use `vernot anchor` from @vernotprotocol/sdk.

What a record shows: a file with this digest existed by then. Not who made it, and not that it is true.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from dataclasses import dataclass, field
from typing import Any, Optional, Union

from .mldsa_levels import SlhDsaUnavailable
from .anchor import _MAX_OTS_BYTES, _MAX_TSA, DEFAULT_TSA_PINS, TsaToken, _body, _der, _kids, _oid, _parse_cert, _unb64, good_tokens, read_ots_file

__all__ = ["FILE_ANCHOR_SUFFIX", "FILE_ANCHOR_REASONS", "FileAnchorCheck", "check_file_anchor", "tsa_pin"]

FILE_ANCHOR_VERSION = 1
FILE_ANCHOR_SUFFIX = ".anchor.json"
FILE_ANCHOR_REASONS = {
    "bad_record": "this is not a VERNOT file anchor",
    "wrong_file": "the file is not the one that was anchored: it has a different fingerprint",
    "too_few_tsa": "too few time-stamp tokens from authorities you trust",
    "bad_ots": "the Bitcoin proof is broken or for another file",
}

# NIST signature OIDs: ML-DSA (RFC 9882) and SLH-DSA (RFC 9814), pure mode with no context.
_NIST_SIG = "2.16.840.1.101.3.4.3."
_MLDSA = {_NIST_SIG + "17": "ML-DSA-44", _NIST_SIG + "18": "ML-DSA-65", _NIST_SIG + "19": "ML-DSA-87"}
_SLH = {_NIST_SIG + str(20 + i): f"{h}_{n}" for i, (h, n) in enumerate((h, n) for h in ("sha2", "shake") for n in ("128s", "128f", "192s", "192f", "256s", "256f"))}


def _pq_token_sig(spki: bytes, sig_alg: str, data: bytes, sig: bytes) -> Optional[bool]:
    if sig_alg not in _MLDSA and sig_alg not in _SLH:
        return None
    alg, bits = _kids(spki, _der(spki))[:2]
    if _oid(spki, _kids(spki, alg)[0]) != sig_alg:
        return False  # the key must be of the same algorithm as the signature
    pk = _body(spki, bits)[1:]
    if sig_alg in _SLH:
        import slhdsa  # noqa: PLC0415  (optional; without it check_file_anchor says so)
        try:
            return bool(slhdsa.PublicKey.from_digest(pk, getattr(slhdsa, _SLH[sig_alg])).verify_pure(data, sig))
        except slhdsa.SLHDSAException:
            return False
    if sig_alg.endswith(".17"):
        from . import mldsa44
        return mldsa44.verify(sig, data, pk)
    from .mldsa_levels import LEVELS
    return LEVELS[_MLDSA[sig_alg]].verify(sig, data, pk)


def tsa_pin(cert: bytes) -> str:
    """The pin for a time-stamp authority's certificate (PEM or DER): the SHA-256 of its public key."""
    m = re.search(rb"-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----", cert)
    try:
        return hashlib.sha256(_parse_cert(_unb64(m.group(1).decode("ascii")) if m else cert).spki).hexdigest()
    except Exception:
        raise ValueError("that is not an X.509 certificate") from None


@dataclass
class FileAnchorCheck:
    ok: bool
    reason: Optional[str] = None  # a key of FILE_ANCHOR_REASONS
    existed_by: Optional[str] = None  # the earliest trusted token: the file existed by then
    tokens: list[TsaToken] = field(default_factory=list)
    #: none: no Bitcoin proof. pending: a calendar has it. in_block: the digest leads to a Merkle root, which
    #: must equal that of the block at that height; any block explorer or your own node shows it. That is not done here.
    bitcoin_state: str = "none"
    bitcoin_blocks: list[tuple[int, str]] = field(default_factory=list)

    def to_json(self) -> dict[str, Any]:
        """The same object `vernot verify-anchor --json` prints in TypeScript."""
        return {
            "ok": self.ok, "tokens": [{"genTime": t.gen_time, "serial": t.serial, "signer_spki_sha256": t.signer_spki_sha256, "anchor_spki_sha256": t.anchor_spki_sha256} for t in self.tokens],
            "bitcoin": {"state": self.bitcoin_state, "blocks": [{"height": h, "merkle_root": m} for h, m in self.bitcoin_blocks],
                        **({"checked": False} if self.bitcoin_state == "in_block" else {})},
            **({"reason": self.reason} if self.reason else {}), **({"existed_by": self.existed_by} if self.existed_by else {}),
        }


def sha256_file(path: str) -> str:
    if not os.path.isfile(path):
        raise ValueError(f"{path} is not a file; put a folder in a zip first")
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def check_file_anchor(rec: Any, data: Union[bytes, str, "os.PathLike[str]"], *, pins: Optional[list[str]] = None, min_tsa: int = 1) -> FileAnchorCheck:
    """Checks a parsed record against the file: its bytes, or its path (hashed as a stream). Trusts the
    built-in authorities plus `pins` (from tsa_pin), never a key or address named by the record. Never
    raises on a malformed record. Raises SlhDsaUnavailable when tokens are missing because one is signed with
    SLH-DSA and `vernot[slh]` is not installed."""
    fp = hashlib.sha256(data).hexdigest() if isinstance(data, (bytes, bytearray, memoryview)) else sha256_file(os.fspath(data))
    return check_digest(rec, fp, pins=pins, min_tsa=min_tsa)


def check_digest(rec: Any, fingerprint: str, *, pins: Optional[list[str]] = None, min_tsa: int = 1) -> FileAnchorCheck:
    """check_file_anchor for a file you hashed already (hex SHA-256)."""
    r = rec if isinstance(rec, dict) else {}
    v, sha, tsa, ots = r.get("vernot_file_anchor"), r.get("sha256"), r.get("tsa"), r.get("ots", False)
    if (v != FILE_ANCHOR_VERSION or isinstance(v, bool) or not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{64}", sha)
            or not isinstance(tsa, list) or len(tsa) > _MAX_TSA or not (ots is None or isinstance(ots, str))):
        return FileAnchorCheck(False, "bad_record")
    if fingerprint != sha:
        return FileAnchorCheck(False, "wrong_file")
    digest = bytes.fromhex(sha)
    no_slh = False

    def pq(spki: bytes, sig_alg: str, body: bytes, sig: bytes) -> Optional[bool]:
        nonlocal no_slh
        try:
            return _pq_token_sig(spki, sig_alg, body, sig)
        except ImportError:
            no_slh = True
            return False

    out = FileAnchorCheck(False, tokens=good_tokens(tsa, digest, [p for _, p in DEFAULT_TSA_PINS] + [p.lower() for p in pins or []], pq))
    if len(out.tokens) < max(1, min_tsa):
        if no_slh:
            raise SlhDsaUnavailable('a token is signed with SLH-DSA, which needs the optional slh-dsa package: pip install "vernot[slh]"')
        out.reason = "too_few_tsa"
        return out
    if ots is not None:
        try:
            f = _unb64(ots)
            if len(f) > _MAX_OTS_BYTES:
                raise ValueError("ots: too large")
            s = read_ots_file(f, digest)
        except Exception:
            out.reason = "bad_ots"
            return out
        if s.blocks:
            out.bitcoin_state, out.bitcoin_blocks = "in_block", sorted(s.blocks, key=lambda b: b[0])
        elif s.pending:
            out.bitcoin_state = "pending"
    out.ok, out.existed_by = True, min(t.gen_time for t in out.tokens)
    return out


def read_anchor_record(path: str) -> dict[str, Any]:
    with open(path, encoding="utf-8") as f:
        text = f.read()
    try:
        r = json.loads(text)
    except ValueError:
        r = None
    if not isinstance(r, dict) or r.get("vernot_file_anchor") != FILE_ANCHOR_VERSION or not isinstance(r.get("sha256"), str):
        raise ValueError(FILE_ANCHOR_REASONS["bad_record"])
    return r
