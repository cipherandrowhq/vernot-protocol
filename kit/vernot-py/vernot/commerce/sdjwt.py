# SPDX-License-Identifier: Apache-2.0
"""SD-JWT (RFC 9901) and AP2 delegation chains (draft-gco-oauth-delegate-sd-jwt). Mirrors src/vernot/commerce/sdjwt.ts.

Scope: integrity only. Every hop's signature, every hop's binding to the one before, every disclosure
accounted for. Whether a closed mandate satisfies its open mandate's constraints is the merchant's and
credential provider's call under AP2; VERNOT records what was presented and that it verified.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, Callable, Optional

from .jose import from_b64url, hash_ascii, parse_compact_jws, verify_jws

__all__ = ["SdToken", "parse_sd_token", "sd_jwt_form", "sd_hash", "issuer_jwt_hash", "disclosure_digest", "split_chain",
           "resolve_claims", "hop_objects", "VerifiedHop", "verify_chain"]


@dataclass
class SdToken:
    issuer_jwt: str
    disclosures: list[str]
    kb_jwt: Optional[str]
    header: dict
    payload: dict


def parse_sd_token(token: str) -> SdToken:
    """Parses one compact SD-JWT: `<jwt>~<d1>~...~` or with a trailing KB-JWT."""
    if "~" not in token or token.startswith("~"):
        raise ValueError("invalid_message: not an SD-JWT")
    parts = token.split("~")
    disclosures = parts[1:-1]
    if any(d == "" for d in disclosures):
        raise ValueError("invalid_message: empty disclosure")
    kb = parts[-1] or None
    if kb is not None and len(kb.split(".")) != 3:
        raise ValueError("invalid_message: bad KB-JWT")
    jws = parse_compact_jws(parts[0])
    return SdToken(parts[0], disclosures, kb, jws.header, jws.payload or {})


def sd_jwt_form(t: SdToken) -> str:
    """The SD-JWT without any KB-JWT, as hashed for `sd_hash`."""
    return t.issuer_jwt + "~" + "".join(f"{d}~" for d in t.disclosures)


def sd_hash(t: SdToken) -> str:
    return hash_ascii(sd_jwt_form(t), t.payload.get("_sd_alg"))


def issuer_jwt_hash(t: SdToken) -> str:
    return hash_ascii(t.issuer_jwt, t.payload.get("_sd_alg"))


def disclosure_digest(d: str, sd_alg: Any) -> str:
    return hash_ascii(d, sd_alg)


def split_chain(presentation: str) -> list[SdToken]:
    """Splits an AP2 presentation (tokens joined by `~~`) into its hops, root first."""
    segs = presentation.split("~~")
    if any(s == "" for s in segs):
        raise ValueError("invalid_message: empty hop")
    # Joining drops each inner token's trailing "~"; put it back so every hop parses alike.
    return [parse_sd_token(f"{s}~" if i < len(segs) - 1 or "~" not in s else s) for i, s in enumerate(segs)]


def _decode_disclosures(t: SdToken) -> dict[str, tuple[Optional[str], Any]]:
    m: dict[str, tuple[Optional[str], Any]] = {}
    for d in t.disclosures:
        try:
            arr = json.loads(from_b64url(d).decode("utf-8"))
        except Exception as e:
            raise ValueError("invalid_message: disclosure is not JSON") from e
        if not isinstance(arr, list) or len(arr) not in (2, 3) or not isinstance(arr[0], str):
            raise ValueError("invalid_message: bad disclosure")
        if len(arr) == 3 and (not isinstance(arr[1], str) or arr[1] in ("_sd", "...")):
            raise ValueError("invalid_message: bad disclosure name")
        digest = disclosure_digest(d, t.payload.get("_sd_alg"))
        if digest in m:
            raise ValueError("invalid_message: duplicate disclosure")
        m[digest] = (arr[1], arr[2]) if len(arr) == 3 else (None, arr[1])
    return m


def resolve_claims(t: SdToken) -> dict:
    """The claims with every presented disclosure put in place. Each disclosure must be referenced exactly once
    (from `_sd`, a `{"...": d}` array element, or a digest string in `delegate_payload`)."""
    discs = _decode_disclosures(t)
    used: set[str] = set()

    def take(d: str) -> Optional[tuple[Optional[str], Any]]:
        x = discs.get(d)
        if x is None:
            return None
        if d in used:
            raise ValueError("invalid_message: disclosure referenced twice")
        used.add(d)
        return x

    def walk(v: Any, in_delegate: bool = False) -> Any:
        if isinstance(v, list):
            out = []
            for el in v:
                if isinstance(el, dict) and len(el) == 1 and isinstance(el.get("..."), str):
                    x = take(el["..."])
                    if x:
                        if x[0] is not None:
                            raise ValueError("invalid_message: object disclosure in array")
                        out.append(walk(x[1]))
                    continue
                if in_delegate and isinstance(el, str) and el in discs:
                    out.append(walk(take(el)[1]))  # type: ignore[index]
                    continue
                out.append(walk(el))
            return out
        if isinstance(v, dict):
            o: dict = {}
            for k, val in v.items():
                if k in ("_sd", "_sd_alg"):
                    continue
                o[k] = walk(val, k == "delegate_payload")
            if isinstance(v.get("_sd"), list):
                for d in v["_sd"]:
                    if not isinstance(d, str):
                        raise ValueError("invalid_message: bad _sd")
                    x = take(d)
                    if not x:
                        continue  # undisclosed or decoy
                    if x[0] is None:
                        raise ValueError("invalid_message: array disclosure in _sd")
                    if x[0] in o:
                        raise ValueError("invalid_message: disclosed name clashes")
                    o[x[0]] = walk(x[1])
            return o
        return v

    claims = walk(t.payload)
    if len(used) != len(discs):
        raise ValueError("invalid_message: unreferenced disclosure")
    return claims


def hop_objects(claims: dict) -> list[dict]:
    """Objects a hop carries: its own claims and each `delegate_payload` item (AP2 puts mandates there)."""
    dp = claims.get("delegate_payload")
    return [claims, *([x for x in dp if isinstance(x, dict)] if isinstance(dp, list) else [])]


def _cnf_jwk(claims: dict) -> Optional[dict]:
    for o in hop_objects(claims):
        c = o.get("cnf")
        if isinstance(c, dict) and isinstance(c.get("jwk"), dict):
            return c["jwk"]
    return None


@dataclass
class VerifiedHop:
    token: SdToken
    claims: dict
    sig: dict
    sd_hash: str
    issuer_jwt_hash: str


def verify_chain(presentation: str, allowed_algs: list, root_key: Callable[[dict, dict], Optional[dict]],
                 now: Optional[float] = None, clock_skew: int = 60) -> dict:
    """Walks the chain: root key, then each hop signed by the previous hop's `cnf.jwk` and bound to it by hash.
    `now` is Unix seconds; omit it to skip exp/iat checks (archive). Returns {"ok": True, "hops"} or
    {"ok": False, "hop", "reason"}."""
    try:
        tokens = split_chain(presentation)
    except ValueError as e:
        return {"ok": False, "hop": 0, "reason": str(e)}
    hops: list[VerifiedHop] = []
    for i, t in enumerate(tokens):
        try:
            if t.kb_jwt is not None and i < len(tokens) - 1:
                return {"ok": False, "hop": i, "reason": "invalid_message: KB-JWT inside chain"}
            prev = hops[i - 1] if i > 0 else None
            resolve = (lambda h, t=t: root_key(h, t.payload)) if i == 0 else (lambda h, prev=prev: _cnf_jwk(prev.claims))  # type: ignore[union-attr]
            v = verify_jws(parse_compact_jws(t.issuer_jwt), allowed_algs, resolve)
            if not v["ok"]:
                return {"ok": False, "hop": i, "reason": v["reason"]}
            if prev is not None:
                has_sd, has_iss = "sd_hash" in t.payload, "issuer_jwt_hash" in t.payload
                if has_sd == has_iss:
                    return {"ok": False, "hop": i, "reason": "binding_missing"}
                want = prev.sd_hash if has_sd else prev.issuer_jwt_hash
                if t.payload.get("sd_hash" if has_sd else "issuer_jwt_hash") != want:
                    return {"ok": False, "hop": i, "reason": "binding_mismatch"}
            claims = resolve_claims(t)
            if now is not None:
                for x in hop_objects(claims):
                    exp, iat = x.get("exp"), x.get("iat")
                    if isinstance(exp, (int, float)) and not isinstance(exp, bool) and now > exp + clock_skew:
                        return {"ok": False, "hop": i, "reason": "expired"}
                    if isinstance(iat, (int, float)) and not isinstance(iat, bool) and iat > now + clock_skew:
                        return {"ok": False, "hop": i, "reason": "not_yet_valid"}
            hops.append(VerifiedHop(t, claims, v, sd_hash(t), issuer_jwt_hash(t)))
        except Exception:  # noqa: BLE001
            return {"ok": False, "hop": i, "reason": "invalid_message"}
    return {"ok": True, "hops": hops}
