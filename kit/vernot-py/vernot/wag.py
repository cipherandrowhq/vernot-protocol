# SPDX-License-Identifier: Apache-2.0
"""WAG binding (draft-carleton-workload-authz-grant). Port of src/vernot/wag.ts.

A WAG access token says which agent (iss + sub) the authorization server granted access to; a
VERNOT signature says which key wrote the message. check_wag_caller accepts a message only when
both name the same agent, so a leaked bearer token used with another key is refused. The signed
message must also carry the token's hash, so a signed message cannot be moved onto another token.

    meta = {WAG_ATH_KEY: wag_token_hash(token)}           # sender: sign this in the message metadata
    r = v.verify(env, any_sender=True)                                      # receiver: verify first (live, replay checked)
    check = check_wag_caller(r, claims, token, bindings)  # then bind the token's agent to the signer
"""
from __future__ import annotations

import hashlib
import math
import time
from dataclasses import dataclass
from typing import Any, Mapping, Optional, Sequence

from .verify import VerifyResult, b64url

__all__ = ["WAG_ATH_KEY", "WagCheck", "check_wag_caller", "wag_token_hash"]

#: Signed metadata key holding base64url(SHA-256(access token)), like DPoP's `ath`.
WAG_ATH_KEY = "wag_ath"


@dataclass
class WagCheck:
    ok: bool
    reason: Optional[str] = None  # not_verified, bad_claims, untrusted_issuer, token_expired, no_binding, signer_not_agent, token_not_bound
    iss: str = ""
    sub: str = ""
    key_id: str = ""
    reject_reason: Optional[str] = None


def wag_token_hash(access_token: str) -> str:
    """The value to put in signed metadata under WAG_ATH_KEY when sending with this token."""
    return b64url(hashlib.sha256(access_token.encode("utf-8")).digest())


def check_wag_caller(result: VerifyResult, claims: Mapping[str, Any], access_token: str,
                     bindings: Mapping[str, Mapping[str, Sequence[str]]], trusted_issuers: Optional[Sequence[str]] = None,
                     now_ms: Optional[int] = None) -> WagCheck:
    """One call after Vernot.verify: the message verified, the token's iss/sub are well formed,
    trusted and unexpired, the signing key is bound to that agent (bindings: issuer -> sub -> key
    ids), and the signed metadata names this exact token. `claims` come from a token you have
    ALREADY verified with your JOSE library. That binding is the expected sender check (spec
    11.4), so an ok result is actionable. `exp` is JWT seconds; `now_ms` is epoch milliseconds."""
    if not result.verified:
        return WagCheck(False, "not_verified", reject_reason=result.reject_reason or "not_actionable")
    claims = claims if isinstance(claims, Mapping) else {}
    iss, sub, exp = claims.get("iss"), claims.get("sub"), claims.get("exp")
    if not isinstance(iss, str) or not iss or not isinstance(sub, str) or not sub or len(sub) > 1024:
        return WagCheck(False, "bad_claims")
    if trusted_issuers is not None and iss not in trusted_issuers:
        return WagCheck(False, "untrusted_issuer")
    if not isinstance(access_token, str) or not access_token:
        return WagCheck(False, "bad_claims")
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    if isinstance(exp, bool) or not isinstance(exp, (int, float)) or not math.isfinite(exp) or exp * 1000 <= now:
        return WagCheck(False, "token_expired")
    by_iss = bindings.get(iss) if isinstance(bindings, Mapping) else None
    keys = by_iss.get(sub) if isinstance(by_iss, Mapping) else None
    if not keys:
        return WagCheck(False, "no_binding")
    if result.key_id not in keys:
        return WagCheck(False, "signer_not_agent")
    if (result.msg.get("metadata") or {}).get(WAG_ATH_KEY) != wag_token_hash(access_token):
        return WagCheck(False, "token_not_bound")
    return WagCheck(True, None, iss, sub, result.key_id)
