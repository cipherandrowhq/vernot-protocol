# SPDX-License-Identifier: Apache-2.0
"""SPIFFE binding, same rules as the TypeScript SDK's checkSpiffeCaller.

mTLS says which workload is on the connection; a VERNOT signature says which key wrote the
message. check_spiffe_caller accepts a message only when both name the same workload.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Iterable, Mapping, Optional, Sequence

from .verify import VerifyResult

_ID_RE = re.compile(
    r"^spiffe://([a-z0-9._-]+)(/[A-Za-z0-9._~!$&'()*+,;=:@%-]+(?:/[A-Za-z0-9._~!$&'()*+,;=:@%-]+)*)?$"
)


@dataclass(frozen=True)
class SpiffeId:
    trust_domain: str
    path: str


@dataclass(frozen=True)
class SpiffeCheck:
    ok: bool
    spiffe_id: str = ""
    key_id: str = ""
    # not_verified | bad_spiffe_id | untrusted_domain | no_binding | signer_not_caller
    reason: Optional[str] = None
    reject_reason: Optional[str] = None


def parse_spiffe_id(s: object) -> Optional[SpiffeId]:
    """Parses spiffe://<trust domain>/<path>. None for anything else."""
    if not isinstance(s, str) or len(s) > 2048:
        return None
    m = _ID_RE.fullmatch(s)
    if not m:
        return None
    path = m.group(2) or ""
    if any(seg in (".", "..") for seg in path.split("/")):
        return None
    return SpiffeId(m.group(1), path)


def check_spiffe_caller(
    result: VerifyResult,
    peer_spiffe_id: str,
    bindings: Mapping[str, Sequence[str]],
    trust_domains: Optional[Iterable[str]] = None,
) -> SpiffeCheck:
    """Call after verify. peer_spiffe_id comes from the mTLS peer certificate, never from the message.
    bindings maps each SPIFFE ID to the key ids that workload signs with."""
    if not result.verified:
        return SpiffeCheck(False, reason="not_verified", reject_reason=result.reject_reason)
    sid = parse_spiffe_id(peer_spiffe_id)
    if sid is None:
        return SpiffeCheck(False, reason="bad_spiffe_id")
    if trust_domains is not None and sid.trust_domain not in set(trust_domains):
        return SpiffeCheck(False, reason="untrusted_domain")
    keys = bindings.get(peer_spiffe_id)
    if not keys:
        return SpiffeCheck(False, reason="no_binding")
    if result.key_id not in keys:
        return SpiffeCheck(False, reason="signer_not_caller")
    return SpiffeCheck(True, spiffe_id=peer_spiffe_id, key_id=result.key_id)
