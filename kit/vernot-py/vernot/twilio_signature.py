# SPDX-License-Identifier: Apache-2.0
"""Twilio request signature (X-Twilio-Signature): base64 of HMAC-SHA1, keyed with your auth token, over the full
URL Twilio called followed by every POST parameter as name+value, sorted by name. Compared in constant time.
Mirrors kit/vernot-twilio/src/signature.ts. Checked against twilio.com/docs/usage/security#validating-requests."""
from __future__ import annotations

import base64
import hashlib
import hmac
from typing import Any, Mapping, Optional
from urllib.parse import urlsplit

__all__ = ["TwilioSignatureError", "twilio_signature", "verify_twilio_signature", "require_twilio_signature"]


class TwilioSignatureError(Exception):
    """The Twilio signature is missing or does not match."""
    def __init__(self, message: str = "Twilio signature missing or wrong"):
        super().__init__(message)


def twilio_signature(auth_token: str, url: str, params: Mapping[str, Any]) -> str:
    """The signature Twilio would send for this URL and form body (values may be strings or lists of strings)."""
    data = url
    for k in sorted(params):
        v = params[k]
        if v is None:
            continue
        for x in (sorted(str(i) for i in v) if isinstance(v, (list, tuple)) else [str(v)]):
            data += k + x
    # Twilio defines X-Twilio-Signature as HMAC-SHA1 over the URL and params; this verifies theirs, it hashes no password.
    return base64.b64encode(hmac.new(auth_token.encode(), data.encode(), hashlib.sha1).digest()).decode()


def _variants(url: str) -> list[str]:
    """The URL with its port added or dropped when it is the scheme's default: proxies differ on which one Twilio signed."""
    try:
        u = urlsplit(url)
        dflt = {"https": 443, "http": 80}.get(u.scheme)
        if dflt is None or not u.hostname:
            return [url]
        port = u.port
        if port not in (None, dflt):
            return [url]
        host = f"[{u.hostname}]" if ":" in u.hostname else u.hostname
        auth = (u.username or "") + (":" + u.password if u.password else "") + "@" if u.username else ""
        tail = u.path + ("?" + u.query if u.query else "")
        return [f"{u.scheme}://{auth}{host}{tail}", f"{u.scheme}://{auth}{host}:{dflt}{tail}"]
    except ValueError:
        return [url]


def verify_twilio_signature(auth_token: str, url: str, params: Mapping[str, Any], signature: Optional[str]) -> bool:
    """True only if `signature` matches. Missing, malformed or wrong signatures, and an empty token, are False."""
    if not auth_token or not url or not isinstance(signature, str) or not signature or not isinstance(params, Mapping):
        return False
    ok = False
    for u in _variants(url):
        if hmac.compare_digest(twilio_signature(auth_token, u, params).encode(), signature.encode("utf-8", "replace")):
            ok = True
    return ok


def require_twilio_signature(who: str, status: Any, auth_token: str, callback_url: Optional[str], signature: Optional[str],
                             unsafe_skip_verify: bool = False) -> None:
    """Fail closed: the callback must prove it came from Twilio, or the caller must say loudly that it does not."""
    if unsafe_skip_verify is True:
        return
    if not callback_url:
        raise TypeError(f"{who}: pass callback_url and signature so the callback is checked, or unsafe_skip_verify=True for local development only")
    if not verify_twilio_signature(auth_token, callback_url, status if isinstance(status, Mapping) else {}, signature):
        raise TwilioSignatureError()
