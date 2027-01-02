# SPDX-License-Identifier: Apache-2.0
"""What connection.py sends about one tool call: where the program runs, the words a person sees before saying yes, a
fingerprint only the agent can make, and the call's arguments sealed so that only the agent can open them again.
The same formats as the TypeScript askWire.ts."""
from __future__ import annotations

import base64
import datetime as dt
import decimal
import enum
import hashlib
import hmac
import json
import math
import os
import re
import sys
import uuid
from dataclasses import dataclass
from typing import Any, Mapping, Optional

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from .jcs import jcs
from .summary import clean_summary, hide_cards, plain_line


@dataclass(frozen=True)
class Place:
    label: str  # as the dashboard shows it, such as "Replit" or "a Mac"
    hosted: bool = True  # someone else's machine
    sleeps: bool = False  # the program may be frozen once its answer is out, so nothing can be left for later
    url: Optional[str] = None
    dev: bool = False  # where code is written: it makes tools again on each save, which says nothing about visitors

    @property
    def visits(self) -> bool:
        """It answers visitors, so a tool made while it runs may hold who is signed in."""
        return not self.dev and (self.sleeps or bool(self.url))


def name_ok(x: Any, most: int, other: str = "tool") -> str:
    """A name people read in the dashboard: no control characters, and no colon, which separates names there."""
    return (plain_line(str(x)) or other)[:most].replace(":", ".").strip() or other


def _https(h: Optional[str]) -> Optional[str]:
    if not h:
        return None
    return (re.sub(r"^http:", "https:", h) if re.match(r"https?://", h) else f"https://{h}").rstrip("/")


def place_of(e: Mapping[str, str], given: Optional[str] = None) -> Place:
    get = e.get
    if get("VERCEL") and get("VERCEL_ENV") != "development":
        if get("VERCEL_ENV") == "preview":
            return Place("Vercel preview", sleeps=True, url=_https(get("VERCEL_BRANCH_URL") or get("VERCEL_URL")))
        return Place("Vercel", sleeps=True, url=_https(get("VERCEL_PROJECT_PRODUCTION_URL") or get("VERCEL_URL")))
    if get("REPL_ID"):
        if get("REPLIT_DEPLOYMENT"):
            return Place("Replit", sleeps=True, url=_https((get("REPLIT_DOMAINS") or "").split(",")[0]))
        return Place("Replit workspace", url=_https(get("REPLIT_DEV_DOMAIN")), dev=True)
    if get("RENDER"):
        return Place("Render", url=_https(get("RENDER_EXTERNAL_URL")))
    if get("RAILWAY_ENVIRONMENT") or get("RAILWAY_ENVIRONMENT_NAME"):
        return Place("Railway", url=_https(get("RAILWAY_PUBLIC_DOMAIN")))
    if get("FLY_APP_NAME"):
        return Place("Fly", url=f"https://{get('FLY_APP_NAME')}.fly.dev")
    if get("MODAL_TASK_ID"):
        return Place("Modal", sleeps=True)
    if get("K_SERVICE"):
        return Place("Google Cloud Run", sleeps=True)
    if get("AWS_LAMBDA_FUNCTION_NAME"):
        return Place("AWS Lambda", sleeps=True)
    if get("GITHUB_ACTIONS"):
        return Place("GitHub Actions")
    if get("CODESPACES"):
        return Place("a Codespace", dev=True)
    if given and sys.platform not in ("darwin", "win32"):  # a laptop is still a laptop
        return Place(name_ok(given, 40, "a server"), sleeps=True)
    label = {"darwin": "a Mac", "win32": "a Windows PC", "linux": "a Linux computer"}.get(sys.platform, "a computer")
    return Place(label, hosted=False, dev=sys.platform in ("darwin", "win32"))


@dataclass(frozen=True)
class Secret:
    """The one secret from the dashboard: the agent's name, its account's API key and its own signing key, joined by dots."""
    name: Optional[str]
    api_key: str
    seed: bytes

    def __repr__(self) -> str:  # never the key
        return f"Secret(name={self.name!r})"


def b64url(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def unb64url(s: str) -> bytes:
    return base64.urlsafe_b64decode(s.replace("+", "-").replace("/", "_").rstrip("=") + "=" * (-len(s.rstrip("=")) % 4))


def parse_secret(text: str) -> Optional[Secret]:
    # People paste the whole line, or keep the quotes.
    t = re.sub(r"^(['\"])(.*)\1$", r"\2", re.sub(r"^(?:export\s+)?VERNOT_KEY\s*=\s*", "", text.strip())).strip()
    m = re.fullmatch(r"(?:(\S{1,128})\.)?(vn_(?:live|test)_[A-Za-z0-9_-]{8,200})\.([A-Za-z0-9_-]{43})", t)
    return Secret(m[1], m[2], unb64url(m[3])) if m else None


def agent_secret(name: str, api_key: str, seed: bytes) -> str:
    return f"{name}.{api_key}.{b64url(seed)}"


@dataclass(frozen=True)
class SealKeys:
    """Two keys made from the agent's own: Cloud holds neither."""
    mac: bytes
    box: bytes


def seal_keys(seed: bytes) -> SealKeys:
    def d(info: str) -> bytes:
        return HKDF(SHA256(), 32, None, info.encode()).derive(seed)
    return SealKeys(d("vernot-ask-fingerprint-v1"), d("vernot-ask-box-v1"))


class _NotPlain(Exception):
    pass


def _enc(x: Any) -> Any:
    """Only exact types: a value of a class of its own would come back as another one."""
    t = type(x)
    if x is None or t in (str, bool):
        return x
    if t is int:
        return x if abs(x) < 2**53 else {"$vernot": "int", "v": str(x)}
    if t is float and math.isfinite(x):
        return int(x) if x.is_integer() and abs(x) < 2**53 else x
    if t is decimal.Decimal and x.is_finite():
        return {"$vernot": "decimal", "v": str(x)}
    if t is dt.datetime:
        return {"$vernot": "datetime", "v": x.isoformat()}
    if t is dt.date:
        return {"$vernot": "date", "v": x.isoformat()}
    if t is uuid.UUID:
        return {"$vernot": "uuid", "v": str(x)}
    if t in (list, tuple):
        return [_enc(v) for v in x]
    if t is dict and "$vernot" not in x and all(type(k) is str for k in x):
        return {k: _enc(v) for k, v in x.items()}
    raise _NotPlain


def plain(args: Mapping[str, Any], enums: Mapping[str, Any] = {}) -> Optional[dict[str, Any]]:
    """The arguments as plain data, or None when they hold something that isn't (a connection, a request).
    `enums`: the arguments whose type is an Enum, so its value can be made one again."""
    try:
        return {k: {"$vernot": "enum", "v": _enc(v.value)} if k in enums and type(v) is enums[k] else _enc(v) for k, v in args.items()}
    except (_NotPlain, RecursionError):
        return None


_BACK = {"int": int, "decimal": decimal.Decimal, "datetime": dt.datetime.fromisoformat, "date": dt.date.fromisoformat, "uuid": uuid.UUID}


def unplain(x: Any, enums: Mapping[str, Any] = {}) -> Any:
    """What `plain` was given. Raises when it can't be made again."""
    if isinstance(x, list):
        return [unplain(v) for v in x]
    if not isinstance(x, dict):
        return x
    if set(x) == {"$vernot", "v"}:
        return _BACK[x["$vernot"]](x["v"])
    return {k: enums[k](unplain(v["v"])) if k in enums and isinstance(v, dict) and v.get("$vernot") == "enum" else unplain(v) for k, v in x.items()}


def _spelled(x: Any) -> Any:
    """Numbers and text that JSON does not agree on between languages, written out."""
    if isinstance(x, (int, float)) and not isinstance(x, bool) and abs(x) >= 2**53 and x == int(x):
        return {"n": str(int(x))}
    if isinstance(x, str):
        return re.sub("[\ud800-\udfff]", lambda m: f"\\u{ord(m[0]):x}", x)
    if isinstance(x, list):
        return [_spelled(v) for v in x]
    return {_spelled(k): _spelled(v) for k, v in x.items()} if isinstance(x, dict) else x


def fingerprint(mac: bytes, tool: str, args: Optional[dict[str, Any]], call_id: str, who: Optional[str] = None, mark: Optional[str] = None) -> str:
    """`mark`: the one function, object or signed in user the call belongs to. The same call, for the same person, gives the same fingerprint, and nobody without the agent's key can test a guess against it."""
    what = f"{tool}\n{call_id}"
    if args is not None:
        x = {"tool": tool, "args": [args], **({} if who is None else {"who": who}), **({} if mark is None else {"mark": mark})}
        try:
            what = jcs(x)
        except Exception:
            what = jcs(_spelled(x))
    return b64url(hmac.new(mac, what.encode("utf-8", "surrogatepass"), hashlib.sha256).digest())


def seal(box: bytes, call_id: str, tool: str, args: dict[str, Any], who: Optional[str] = None, asked: Optional[str] = None) -> str:
    iv = os.urandom(12)
    what = {"args": [args], **({} if who is None else {"who": who}), **({"asked": asked} if asked else {})}
    return b64url(iv + AESGCM(box).encrypt(iv, json.dumps(what).encode(), f"{call_id}\n{tool}".encode()))


def open_box(box: bytes, call_id: str, tool: str, sealed: str) -> tuple[Optional[dict[str, Any]], Optional[str]]:
    """The arguments and who the call is for. Raises when the box was made by someone else, or for another call.
    No arguments: made by a TypeScript program whose tool takes them in another way, so only that can run it."""
    return open_asked(box, call_id, tool, sealed)[:2]


def open_asked(box: bytes, call_id: str, tool: str, sealed: str) -> tuple[Optional[dict[str, Any]], Optional[str], Optional[str]]:
    """The same, and who asked the agent."""
    b = unb64url(sealed)
    got = json.loads(AESGCM(box).decrypt(b[:12], b[12:], f"{call_id}\n{tool}".encode()))
    args, asked = got["args"], got.get("asked")
    return (args[0] if len(args) == 1 and isinstance(args[0], dict) else None), got.get("who"), asked if isinstance(asked, str) else None


_HIDE = re.compile(r"pass(word|code|phrase)|secret|token|api[_-]?key|authorization|cookie|card[_-]?number|cvv|cvc|ssn", re.I)
_FIELDS, _VALUE, _ALL = 40, 2_000, 11_000


def _hidden(x: Any) -> Any:
    if isinstance(x, enum.Enum):
        return _hidden(x.value)
    if isinstance(x, float) and x.is_integer() and abs(x) < 2**53:
        return int(x)
    if isinstance(x, Mapping):
        return {str(k): "(hidden)" if _HIDE.search(str(k)) else _hidden(v) for k, v in x.items()}
    return [_hidden(v) for v in x] if isinstance(x, (list, tuple)) else x


def _shown(x: Any) -> Any:
    """What is in an object of your own code, rather than where it is in memory."""
    if isinstance(x, enum.Enum):
        return x.value
    if x is None or isinstance(x, (str, int, float, bool, Mapping, list, tuple, decimal.Decimal, dt.date, uuid.UUID)):
        return x
    for get in (lambda: x.model_dump(), lambda: {k: v for k, v in vars(x).items() if not k.startswith("_")}):
        try:
            got = get()
            if isinstance(got, Mapping) and got:
                return dict(got)
        except Exception:
            pass
    # Where an object is in memory tells a person nothing.
    return "(cannot be shown)" if type(x).__str__ is object.__str__ and type(x).__repr__ is object.__repr__ else str(x)


def words_of(args: Mapping[str, Any], title: Optional[str], who: Optional[str] = None) -> dict[str, Any]:
    """What a person reads before saying yes. Values that look like passwords or card numbers are left out."""
    only = next(iter(args.values())) if len(args) == 1 else None
    rows = only if isinstance(only, Mapping) and only else args  # one dictionary of arguments: show what is in it
    fields: list[dict[str, Any]] = []
    left, more = _ALL, 0
    for k, v in [*([] if who is None else [("for", who)]), *rows.items()]:
        v = _shown(v)
        name = clean_summary(str(k)[:80]) or "value"
        if _HIDE.search(str(k)):
            value = "(hidden)"
        elif isinstance(v, str):
            value = v
        else:
            try:
                value = json.dumps(_hidden(v), indent=1, ensure_ascii=False, default=lambda y: _hidden(_shown(y))) if v is None or isinstance(v, (Mapping, list, tuple, bool, int, float)) else str(v)
            except Exception:
                value = "(cannot be shown)"
        value = hide_cards(value.encode("utf-8", "replace").decode())
        if len(fields) >= _FIELDS or left < 100:
            more += 1
            continue
        most = min(_VALUE, left - len(name))
        f: dict[str, Any] = {"name": name, "value": value[:most]}
        if len(value) > most:
            f["cut"] = True
        left -= len(f["value"]) + len(name)
        fields.append(f)
    return {**({"title": title} if title else {}), "fields": fields, "more": more}


def read_amount(x: Any) -> Optional[float]:
    """40, "40.00" and "$1,200.50" are amounts. Anything that could mean two things, such as "1.200", is not."""
    if isinstance(x, bool) or x is None:
        return None
    if isinstance(x, str):
        if not re.fullmatch(r"[ \t\r\n\xa0]*[$€£¥]?[ \t\r\n\xa0]*([0-9]+|[0-9]{1,3}(,[0-9]{3})+)(\.[0-9]+)?[ \t\r\n\xa0]*", x) or re.fullmatch(r"[^0-9]*[1-9][0-9]{0,2}\.[0-9]{3}[^0-9]*", x):
            return None
        x = re.sub(r"[^0-9.]", "", x)
    try:
        n = float(x)
    except (TypeError, ValueError, OverflowError):
        return None
    return (int(n) if n.is_integer() else n) if math.isfinite(n) and 0 <= n <= 1e9 else None


def per_of(per: Any) -> Optional[tuple[str, Any]]:
    """`per` as (what the dashboard calls it, where it comes from): "customer_id" and "customerId" are a customer."""
    if isinstance(per, str):
        label = "address" if per.lower() in ("to", "email") else re.sub(r" (id|name)$", "", re.sub(r"[_-]+", " ", re.sub(r"([a-z\d])([A-Z])", r"\1 \2", per)), flags=re.I)
        src: Any = per
    else:
        label, src = next(iter(per.items()), ("", "")) if isinstance(per, Mapping) else ("", "")
    label = name_ok(str(label).lower(), 40, "")
    return (label, src) if label else None


def read_per(x: Any) -> Optional[str]:
    """Who or what a call is for, as text: a name or a number, not a whole object."""
    s = str(x).strip() if isinstance(x, (str, int, float, uuid.UUID)) and not isinstance(x, bool) else ""
    return hide_cards(s)[:100] or None


def key_in_file(text: str) -> Optional[str]:
    """The key's line in a .env file that nobody loaded."""
    m = re.search(r"^[ \t]*(?:export[ \t]+)?(VERNOT_KEY[ \t]*=[ \t]*\S.*)$", text, re.M)
    return m[1] if m else None
