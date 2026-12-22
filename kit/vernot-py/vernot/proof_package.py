# SPDX-License-Identifier: Apache-2.0
"""Offline check of a proof package (`vernot-proof-package/1`): one zip or folder with receipts, the
signed messages they are for, the files a stamped record lists, keys, timestamps and a cover page.

Same checks, codes and answers as `vernot verify-pack` in TypeScript. Nothing the sender wrote is
trusted: receipts go through the same check as `vernot verify dir`, a file counts only when a stamped
record lists its SHA-256, and the pages people read are rebuilt and must match byte for byte.
The manifest alone proves nothing, because anyone can write a new one. The receipts are the evidence.

Packages are made with the TypeScript command (`vernot pack`), an agent (MCP) or the dashboard.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import zipfile
from typing import Any, BinaryIO, Iterable, Optional, Union

from .jcs import jcs
from .message import assert_signable
from .n import decode_body
from .offline_verify import Anchors, Trust, TrustError, WireIndex, load_anchors, load_trust, verify_folder
from .proof_cover import COVER_VERSION, render_pages
from .receipts import _ms, check_attestation_shape, inspect_wire, log_id_of
from .record import RECORD_KEY, _SignedTimeGuard
from .verify import BQE, NQ1, StaticKeyResolver, VerifyOptions, verify_bqe, verify_nq

__all__ = ["PROOF_PACKAGE_FORMAT", "PACK_REASONS", "read_proof_package", "verify_proof_package"]

PROOF_PACKAGE_FORMAT = "vernot-proof-package/1"
_MANIFEST_FORMAT = "vernot-evidence-pack/1"
#: Most bytes and files a zip may unpack to here, so a small file cannot fill memory.
UNZIP_MAX_BYTES = 512 * 1024 * 1024
_MAX_FILES = 100_000
_MAX_SAFE = 2**53 - 1

#: Each failure code in plain words.
PACK_REASONS = {
    "pack_manifest_invalid": "the file list is missing or unreadable",
    "pack_manifest_changed": "the file list is not the one you were given the hash of",
    "pack_file_changed": "a file was changed after the package was made",
    "pack_file_missing": "a file is missing",
    "pack_file_unlisted": "a file was added",
    "pack_file_unexpected": "a file that no proof package has was added",
    "pack_receipt_failed": "a receipt does not check out",
    "pack_message_unmatched": "a message has no receipt",
    "pack_file_not_stamped": "a file is not listed in any stamped record",
    "pack_page_changed": "a page says something the receipts do not",
    "pack_page_disagrees": "a page shows a name or time that your keys do not support",
    "pack_cover_version_unknown": "the package was made by a different version, so its cover pages cannot be checked here (vernot verify-pack --ignore-cover checks only the receipts)",
    "trust_refused": "your trust file was refused",
    "trust_unreadable": "your trust file could not be read",
    "pack_no_receipts": "it holds no receipts",
    "pack_about_invalid": "its title page data is missing or unreadable",
    "pack_trust_invalid": "its key file is missing or unreadable",
    "pack_anchors_invalid": "its timestamp file is missing or unreadable",
    "pack_receipt_invalid": "a receipt is unreadable",
    "pack_receipt_misnamed": "a receipt has the wrong name",
}

Files = list[tuple[str, bytes]]


class _Refused(Exception):
    def __init__(self, reason: str, name: Optional[str] = None):
        super().__init__(reason)
        self.reason, self.name = reason, name


def _hex(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def _u16(s: str) -> int:
    """String length as JavaScript counts it."""
    return len(s) + sum(1 for c in s if ord(c) > 0xFFFF)


# ─── reading a zip or a folder ──────────────────────────────────────────────


def _walk(root: str) -> Files:
    out: Files = []
    for d, dirs, names in os.walk(root):
        for n in [*dirs, *names]:
            p = os.path.join(d, n)
            if os.path.islink(p):
                raise ValueError(f"{p} is a link, not a file")
        for n in names:
            p = os.path.join(d, n)
            if os.path.isfile(p):
                with open(p, "rb") as f:
                    out.append((os.path.relpath(p, root).replace(os.sep, "/"), f.read()))
    return out


def _unzip(path: Union[str, BinaryIO], max_bytes: int) -> Files:
    out: Files = []
    try:
        with zipfile.ZipFile(path) as z:
            infos = [i for i in z.infolist() if not i.filename.endswith("/")]
            if len(infos) > _MAX_FILES or sum(i.file_size for i in infos) > max_bytes:
                raise ValueError("zip: too large to read here")
            for i in infos:
                if i.flag_bits & 1:
                    raise ValueError("zip: password-protected entries cannot be read")
                if i.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                    raise ValueError("zip: unknown compression")
                with z.open(i) as f:
                    data = f.read(i.file_size + 1)
                if len(data) != i.file_size:
                    raise ValueError(f"zip: {i.filename} is damaged")
                out.append((i.filename, data))
    except (zipfile.BadZipFile, EOFError, NotImplementedError, RuntimeError) as x:
        raise ValueError(f"zip: {x}") from None
    except Exception as x:
        if type(x).__module__ == "zlib":
            raise ValueError("zip: a damaged entry") from None
        raise
    return out


_CLUTTER = re.compile(r"(?:^|/)(?:__MACOSX/|\.DS_Store\Z|Thumbs\.db\Z|desktop\.ini\Z)")


def read_proof_package(path: Union[str, "os.PathLike[str]"], max_bytes: int = UNZIP_MAX_BYTES) -> Files:
    """Every file in a package zip or folder, as (name, bytes). Drops what unzipping or copying adds
    (.DS_Store, __MACOSX, one folder around everything) and nothing else. Raises ValueError or OSError."""
    p = os.fspath(path)
    return _contents(_walk(p) if os.path.isdir(p) else _unzip(p, max_bytes))


def _contents(raw: Files) -> Files:
    kept = [(n.replace("\\", "/"), d) for n, d in raw]
    kept = [(n, d) for n, d in kept if not _CLUTTER.search(n)]
    if kept and not any(n == "manifest.json" for n, _ in kept):
        top = kept[0][0].split("/")[0] + "/"
        if all(n.startswith(top) for n, _ in kept):
            kept = [(n[len(top):], d) for n, d in kept]
    return kept


# ─── checks ─────────────────────────────────────────────────────────────────


def _json_number(s: str) -> Any:
    """A number as JavaScript reads it, where 1.0 and 1 are the same."""
    f = float(s)
    return int(f) if f.is_integer() and abs(f) <= _MAX_SAFE else f


def _no_constant(c: str) -> Any:
    raise ValueError(f"{c} is not JSON")


def _json(files: Files, name: str) -> Any:
    """A JSON file in the package, or None when it is missing or unreadable."""
    data = next((d for n, d in files if n == name), None)
    if data is None:
        return None
    try:
        return json.loads(data.decode("utf-8-sig"), parse_constant=_no_constant, parse_float=_json_number)
    except (ValueError, RecursionError):
        return None


def _is_signed_record(s: Any) -> bool:
    """A record the registry signed, never one load_trust would read as a plain record."""
    return isinstance(s, dict) and isinstance(s.get("record"), dict) and isinstance(s.get("signature"), str)


# Names the builder can write: no "..", no control or direction characters, nothing absolute.
_NAME = re.compile(r"(?!.*(?:^|/)\.\.?(?:/|$))(?!.*/(?:/|$))[A-Za-z0-9._\-][A-Za-z0-9._\-/]{0,199}")


def _check_manifest(files: Files, m: Any, expected: Optional[str]) -> str:
    """The manifest's hash, once every file matches it."""
    entries = m.get("files") if isinstance(m, dict) else None
    if not isinstance(m, dict) or m.get("profile") != PROOF_PACKAGE_FORMAT or m.get("format") != _MANIFEST_FORMAT or not isinstance(entries, list) \
            or not all(isinstance(e, dict) and isinstance(e.get("name"), str) and _NAME.fullmatch(e["name"]) for e in entries) or len({e["name"] for e in entries}) != len(entries):
        raise _Refused("pack_manifest_invalid", "manifest.json")
    try:
        h = _hex(jcs(m).encode("utf-8"))
    except (ValueError, TypeError, RecursionError):
        raise _Refused("pack_manifest_invalid", "manifest.json") from None
    if expected is not None and h != expected:
        raise _Refused("pack_manifest_changed")
    have: dict[str, bytes] = {}
    for n, d in files:
        if n in have:
            raise _Refused("pack_file_unlisted", n)
        have[n] = d
    for e in entries:
        d = have.get(e["name"])
        if d is None:
            raise _Refused("pack_file_missing", e["name"])
        if isinstance(e.get("size"), bool) or len(d) != e.get("size") or _hex(d) != e.get("sha256"):
            raise _Refused("pack_file_changed", e["name"])
    listed = {e["name"] for e in entries}
    for n, _ in files:
        if n not in listed:
            raise _Refused("pack_file_unlisted", n)
    return h


_ISO_TIME = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z")
# Links in the form the builder writes: a lower-case host, no default port, and nothing that is still to be escaped.
_LINK = re.compile(r"https://(?P<host>[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(?P<port>[1-9][0-9]{0,4}))?(?P<path>/[^\x00-\x20\"#<>?^`{}\\\x7f-\U0010ffff]*)(?:\?[^\x00-\x20\"#<>'\x7f-\U0010ffff]*)?(?:#[^\x00-\x20\"<>`\x7f-\U0010ffff]*)?")


def _is_link(u: Any) -> bool:
    m = _LINK.fullmatch(u) if isinstance(u, str) else None
    return m is not None and m["port"] != "443" and int(m["port"] or 1) < 65536 \
        and not any(re.fullmatch(r"(?:\.|%2e){1,2}", s, re.I) for s in m["path"].split("/"))


def _parse_about(a: Any) -> dict[str, Any]:
    def text(k: str, most: int, need: bool = False) -> str:
        v = a.get(k)
        if v is None and not need:
            v = ""
        if not isinstance(v, str) or _u16(v) > most:
            raise ValueError(k)
        return v

    if not isinstance(a, dict):
        raise ValueError("about.json")
    at = text("generated_at", 40, True)
    links = a.get("receipt_links")
    links = {} if links is None else links
    if not a.get("title") or not _ISO_TIME.fullmatch(at) or not math.isfinite(_ms(at)) or not _is_link(a.get("checker_url")) or not isinstance(links, dict) \
            or not all(_u16(k) <= 40 and _is_link(v) for k, v in links.items()):
        raise ValueError("about.json")
    return {"cover_version": a.get("cover_version"), "title": text("title", 200, True), "note": text("note", 4_000), "prepared_by": text("prepared_by", 200),
            "generated_at": at, "checker_url": a["checker_url"], "receipt_links": links}


def _record_items(m: Optional[dict[str, Any]]) -> list[dict[str, Any]]:
    """The files a stamped record message lists, or [] for any other message."""
    meta = (m.get("metadata") or {}).get(RECORD_KEY) if m else None
    if not m or m["type"] != "agent_output" or not isinstance(meta, dict) or isinstance(meta.get("v"), bool) or meta.get("v") != 1:
        return []
    try:
        items = json.loads(m["content"], parse_constant=_no_constant).get("items")
    except (ValueError, AttributeError, RecursionError):
        return []
    out = []
    for i in items if isinstance(items, list) else []:
        if not isinstance(i, dict) or not isinstance(i.get("name"), str) or not isinstance(i.get("sha256"), str):
            continue
        n = i.get("size")
        if isinstance(n, bool) or not isinstance(n, (int, float)) or not abs(n) <= _MAX_SAFE or n != int(n):
            continue
        out.append({"name": i["name"], "sha256": i["sha256"], "size": int(n)})
    return out


def _read_message(wire: bytes, resolver: StaticKeyResolver, trusted_time: str) -> Optional[dict[str, Any]]:
    """What a message with a good receipt says, or None when it cannot be read (encrypted, or a saved blind request)."""
    try:
        facts = inspect_wire(wire)
        if wire[0] == NQ1:  # refused for live use; its signature was checked with the receipt
            m = decode_body(wire, len(wire) - 2420 - 32)
            assert_signable(m)
            return m  # type: ignore[return-value]
        now = int(_ms(trusted_time))
        o = VerifyOptions(resolver, _SignedTimeGuard(), [facts.recipient_key_id] if facts.recipient_key_id else [], True, now=lambda: now)
        r = verify_bqe(wire, o) if wire[0] == BQE else verify_nq(wire, o)
        return r.msg if r.verified else None  # type: ignore[return-value]
    except Exception:
        return None


def _check(named: list[tuple[str, Any]], wires: dict[str, bytes], files: Files, trust_json: dict[str, Any], trust: Trust,
           anchors: Anchors, links: dict[str, str]) -> tuple[list[dict[str, Any]], list[dict[str, Any]], set[tuple[str, int]]]:
    """Checks receipts against wires and reads each message that checks out: (reports, cover items, files listed)."""
    results, _ = verify_folder([(f"{n}.receipt.json", r) for n, r in named], WireIndex(wires), trust, anchors=anchors)
    # Only a record the registry signed can name an agent; a plain record is the sender's own claim.
    signed_ids = {(r.get("key_id"), r.get("agent_id")) for r in (s["record"] for s in trust_json.get("signers") or [] if _is_signed_record(s))
                  if isinstance(r.get("key_id"), str) and isinstance(r.get("agent_id"), str)}
    held = {(_hex(d), len(d)): n for n, d in files}
    listed: set[tuple[str, int]] = set()
    resolver = StaticKeyResolver(list(trust.signers.values()))
    items = []
    for (name, _r), r in zip(named, results):
        wire = wires[r["wire"]] if r.get("wire") and r["status"] == "ok" else None
        msg = _read_message(wire, resolver, r["trusted_time"]) if wire is not None else None
        rec = _record_items(msg)
        listed.update((i["sha256"], i["size"]) for i in rec)
        signer = r.get("signer_key_id") or ""
        agent = trust.signers[signer].agent_id if signer in trust.signers else None
        anchor = r.get("anchor") or {}
        items.append({
            "name": name, "stamped_at": r.get("attested_at") or "", "logged_by": r.get("trusted_time") or "",
            "anchored_at": anchor.get("anchored_at") if anchor.get("ok") else None, "signer_key_id": signer,
            "agent_id": agent if agent and (signer, agent) in signed_ids else None, "fingerprint": r.get("message_sha256") or "",
            "has_message": wire is not None, "message": msg, "files": [{**i, "included": held.get((i["sha256"], i["size"]))} for i in rec],
            "checks_failed": r.get("all_checks_passed") is False, "link": links.get(name),
        })
    return results, items, listed


def _names(receipts: Iterable[Any]) -> list[str]:
    """File stem per receipt: the log index, with the log's id when the package covers more than one log."""
    at = [r["attestation"] for r in receipts]
    many = len({a["log_id"] for a in at}) > 1
    return [f"{a['log_index']}-{a['log_id'][:8]}" if many else str(a["log_index"]) for a in at]


_RECEIPT_FILE = re.compile(r"receipts/([0-9]+(?:-[0-9a-f]{8})?)\.receipt\.json")


def verify_proof_package(files: Union[Files, dict[str, bytes]], *, trust: Any = None, max_age_ms: Optional[float] = None,
                         expected_manifest_sha256: Optional[str] = None, ignore_cover: bool = False) -> dict[str, Any]:
    """Checks a package offline. `files` is every file in it (read_proof_package, or {name: bytes}).

    trust: your own trust.json (GET /api/vernot/trust-keys). Without it the keys inside the package are
    used, and the verdict says so (keys_from "package"): compare key_ids with the published keys.
    expected_manifest_sha256: the hash you were given another way, if any. ignore_cover: accept a cover
    this version cannot rebuild; the receipts are still checked, the pages are not.

    Returns the verdict as a dict: ok, reason, name, failures, manifest_sha256, keys_from, key_ids,
    pages_checked, receipts, files_matched, title, results, warnings. Never raises on a bad package."""
    pack: Files = list(files.items()) if isinstance(files, dict) else list(files)
    v: dict[str, Any] = {
        "ok": False, "failures": [], "keys_from": "package" if trust is None else "you", "key_ids": {"attesters": [], "logs": []}, "pages_checked": False,
        "receipts": {"total": 0, "with_message": 0, "fingerprint_only": 0, "anchored": 0}, "files_matched": 0, "results": [], "warnings": [],
    }
    try:
        _verify(pack, v, trust, max_age_ms, expected_manifest_sha256, ignore_cover)
    except _Refused as x:
        v["reason"] = x.reason
        if x.name:
            v["name"] = x.name
        v["failures"] = v["failures"] or [{"name": x.name or "package", "reason": x.reason}]
        return v
    v["ok"] = True
    return v


def _verify(pack: Files, v: dict[str, Any], own_json: Any, max_age_ms: Optional[float], expected: Optional[str], ignore_cover: bool) -> None:
    manifest = _json(pack, "manifest.json")
    v["manifest_sha256"] = _check_manifest([f for f in pack if f[0] != "manifest.json"], manifest, expected)
    try:
        about = _parse_about(_json(pack, "about.json"))
        if about["generated_at"] != manifest.get("generated_at"):
            raise ValueError("generated_at")
    except ValueError:
        raise _Refused("pack_about_invalid", "about.json") from None
    v["title"] = about["title"]
    pack_trust, anchors_json = _json(pack, "trust.json"), _json(pack, "anchors.json")
    if not isinstance(pack_trust, dict):
        raise _Refused("pack_trust_invalid", "trust.json")
    if not isinstance(anchors_json, dict) or not isinstance(anchors_json.get("anchors"), list):
        raise _Refused("pack_anchors_invalid", "anchors.json")
    anchors = load_anchors(anchors_json)

    named: list[tuple[str, Any]] = []
    for n, _ in pack:
        if not n.startswith("receipts/"):
            continue
        m = _RECEIPT_FILE.fullmatch(n)
        r = _json(pack, n) if m else None
        if not m or not isinstance(r, dict) or not check_attestation_shape(r.get("attestation")):
            raise _Refused("pack_receipt_invalid", n)
        named.append((m[1], r))
    if not named:
        raise _Refused("pack_no_receipts")
    # The order and names the builder gives, so the rebuilt pages match, and a renamed receipt is refused.
    named.sort(key=lambda x: (x[1]["attestation"]["attested_at"], x[1]["attestation"]["log_index"], x[1]["attestation"]["log_id"]))
    for (n, _r), want in zip(named, _names(r for _, r in named)):
        if n != want:
            raise _Refused("pack_receipt_misnamed", f"receipts/{n}.receipt.json")
    wires = {n[len("messages/"):]: d for n, d in pack if n.startswith("messages/")}
    held = [f for f in pack if f[0].startswith("files/")]

    own: Optional[Trust] = None
    trust_json = pack_trust
    if own_json is not None:
        try:
            # The package's signer records count only when your registry key signed them, and yours come last so they win:
            # an old record in the package must not hide a revocation you know about.
            theirs, mine = pack_trust.get("signers"), own_json.get("signers")
            both = isinstance(theirs, list) and (mine is None or isinstance(mine, list))
            trust_json = {**own_json, "signers": [*(s for s in theirs if _is_signed_record(s)), *(mine or [])] if both else mine}
            own = load_trust(trust_json, max_age_ms=max_age_ms)
        except Exception as x:
            v["warnings"].append(str(x))
            raise _Refused("trust_refused" if isinstance(x, TrustError) else "trust_unreadable") from None
    try:
        inside = load_trust(pack_trust, max_age_ms=None if own else max_age_ms)
    except Exception as x:
        v["warnings"].append(str(x))
        raise _Refused("pack_trust_invalid", "trust.json") from None
    trust = own or inside
    v["warnings"].extend(trust.warnings)
    v["key_ids"] = {"attesters": [a.key_id for a in trust.attesters], "logs": [log_id_of(lg.public_key) for lg in trust.logs]}
    if own is None:
        v["warnings"].append("The keys used here came from the package itself. Compare them with the published keys before you rely on this result.")
    if not trust.feed_checked_at:
        v["warnings"].append("No revocation list was given, so a key revoked after its record was saved would not show here.")

    links = about["receipt_links"]
    results, items, listed = _check(named, wires, held, trust_json, trust, anchors, links)
    v["results"] = results
    v["receipts"] = {
        "total": len(named), "with_message": sum(r["status"] == "ok" for r in results), "fingerprint_only": sum(r["status"] == "ok, wire missing" for r in results),
        "anchored": sum(bool((r.get("anchor") or {}).get("ok")) for r in results),
    }
    v["failures"] = [{"name": f"receipts/{n}.receipt.json", "reason": r.get("code") or r["status"]} for (n, _r), r in zip(named, results) if not r["status"].startswith("ok")]
    if v["failures"]:
        raise _Refused("pack_receipt_failed", v["failures"][0]["name"])
    matched = {r.get("wire") for r in results}
    for n in wires:
        if n not in matched:
            raise _Refused("pack_message_unmatched", f"messages/{n}")
    for n, d in held:
        if (_hex(d), len(d)) not in listed:
            raise _Refused("pack_file_not_stamped", n)
        v["files_matched"] += 1

    # The pages people read are rebuilt from what was just checked. Anything else in the package is refused.
    if isinstance(about["cover_version"], bool) or about["cover_version"] != COVER_VERSION:
        if not ignore_cover:
            raise _Refused("pack_cover_version_unknown", "COVER.html")
        v["warnings"].append("This version cannot rebuild the package's cover pages, so do not rely on what they say. The receipts were checked.")
        return
    # Rebuilt with the package's own keys, as the sender's tool did; the verdict above used yours.
    view = _check(named, wires, held, pack_trust, inside, anchors, links)[1] if own else items
    # A name or an anchor time the pages show must hold under your keys too, not only under the sender's.
    for x, y in zip(view, items):
        if (x["agent_id"] and x["agent_id"] != y["agent_id"]) or (x["anchored_at"] and x["anchored_at"] != y["anchored_at"]):
            raise _Refused("pack_page_disagrees", f"receipts/{x['name']}.receipt.json")
    rebuilt = dict(render_pages(about, view))
    for n, d in pack:
        if re.match(r"(?:(?:about|trust|anchors|manifest)\.json\Z|(?:receipts|messages|files)/)", n):
            continue
        if n not in rebuilt:
            raise _Refused("pack_file_unexpected", n)
        if rebuilt.pop(n) != d:
            raise _Refused("pack_page_changed", n)
    for n in rebuilt:
        raise _Refused("pack_file_missing", n)
    v["pages_checked"] = True
