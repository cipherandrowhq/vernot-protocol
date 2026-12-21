# SPDX-License-Identifier: Apache-2.0
"""Verified key owners, same rules as the TypeScript SDK's OwnerDomainChecker.

A domain lists the key ids it stands behind at https://<domain>/.well-known/vernot-keys.json:
    {"domain": "acme.com", "keys": [{"key_id": "<64 hex>", "agent_id": "planner"}]}
A key counts as that domain's only when the file lists it (with the same agent_id when the
entry names one). Fetching fails closed: missing, slow, oversized, redirected or malformed
files never verify an owner.
"""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Callable, Optional

from ._http import with_user_agent

OWNER_DOC_PATH = "/.well-known/vernot-keys.json"
MAX_DOC_BYTES = 64 * 1024
MAX_KEYS = 1000
MAX_CACHED_DOMAINS = 1000
_HOST_RE = re.compile(r"^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\Z")
_KEY_ID_RE = re.compile(r"^[0-9a-f]{64}\Z")


@dataclass(frozen=True)
class OwnerCheck:
    owner_verified: bool
    owner_domain: str
    # bad_domain | fetch_failed | bad_document | domain_mismatch | key_not_listed | agent_mismatch
    reason: Optional[str] = None


def normalize_owner_domain(d: object) -> Optional[str]:
    if not isinstance(d, str):
        return None
    h = d.strip().lower()
    if h.endswith("."):
        h = h[:-1]
    return h if _HOST_RE.fullmatch(h) else None


def owner_document(domain: str, keys: list[dict]) -> dict:
    """Builds the file a domain publishes."""
    d = normalize_owner_domain(domain)
    if not d:
        raise ValueError("invalid domain")
    out = []
    for k in keys:
        if not isinstance(k.get("key_id"), str) or not _KEY_ID_RE.fullmatch(k["key_id"]):
            raise ValueError("key_id must be 64 lowercase hex")
        out.append({"key_id": k["key_id"], "agent_id": k["agent_id"]} if k.get("agent_id") else {"key_id": k["key_id"]})
    return {"domain": d, "keys": out}


def parse_owner_doc(text: str) -> Optional[dict]:
    """Strict parse; None on any shape error."""
    try:
        v = json.loads(text)
    except (ValueError, TypeError):
        return None
    if not isinstance(v, dict):
        return None
    domain = normalize_owner_domain(v.get("domain"))
    keys = v.get("keys")
    if not domain or not isinstance(keys, list) or len(keys) > MAX_KEYS:
        return None
    out = []
    for k in keys:
        if not isinstance(k, dict) or not isinstance(k.get("key_id"), str) or not _KEY_ID_RE.fullmatch(k["key_id"]):
            return None
        if "agent_id" in k and not isinstance(k["agent_id"], str):
            return None
        out.append({"key_id": k["key_id"], "agent_id": k["agent_id"]} if "agent_id" in k else {"key_id": k["key_id"]})
    return {"domain": domain, "keys": out}


def match_owner_doc(doc: Optional[dict], domain: str, key_id: str, agent_id: Optional[str] = None) -> OwnerCheck:
    if doc is None:
        return OwnerCheck(False, domain, "bad_document")
    if doc["domain"] != domain:
        return OwnerCheck(False, domain, "domain_mismatch")
    hit = next((k for k in doc["keys"] if k["key_id"] == key_id), None)
    if hit is None:
        return OwnerCheck(False, domain, "key_not_listed")
    if "agent_id" in hit and hit["agent_id"] != agent_id:
        return OwnerCheck(False, domain, "agent_mismatch")
    return OwnerCheck(True, domain)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: D401
        return None


def _default_fetch(url: str, timeout: float) -> tuple[int, bytes]:
    opener = urllib.request.build_opener(_NoRedirect)
    req = urllib.request.Request(url, headers=with_user_agent({"accept": "application/json"}))
    try:
        with opener.open(req, timeout=timeout) as res:
            return res.status, res.read(MAX_DOC_BYTES + 1)
    except urllib.error.HTTPError as e:
        return e.code, b""


Fetch = Callable[[str, float], "tuple[int, bytes]"]


class OwnerDomainChecker:
    """Fetches and caches domain files over HTTPS. Failures are not cached."""

    def __init__(self, fetch: Optional[Fetch] = None, cache_s: float = 300.0, timeout_s: float = 3.0,
                 now: Callable[[], float] = time.monotonic):
        self._fetch = fetch or _default_fetch
        self._cache: dict[str, tuple[Optional[dict], float]] = {}
        self._cache_s, self._timeout_s, self._now = cache_s, timeout_s, now

    def check(self, domain: str, key_id: str, agent_id: Optional[str] = None) -> OwnerCheck:
        d = normalize_owner_domain(domain)
        if not d:
            return OwnerCheck(False, str(domain), "bad_domain")
        t = self._now()
        hit = self._cache.get(d)
        if hit and t - hit[1] < self._cache_s:
            doc = hit[0]
        else:
            try:
                status, body = self._fetch(f"https://{d}{OWNER_DOC_PATH}", self._timeout_s)
                if status != 200 or len(body) > MAX_DOC_BYTES:
                    raise ValueError("bad response")
                doc = parse_owner_doc(body.decode("utf-8", errors="strict"))
            except Exception:
                return OwnerCheck(False, d, "fetch_failed")
            self._cache.pop(d, None)
            self._cache[d] = (doc, t)
            if len(self._cache) > MAX_CACHED_DOMAINS:  # oldest entry goes first
                del self._cache[next(iter(self._cache))]
        return match_owner_doc(doc, d, key_id, agent_id)
