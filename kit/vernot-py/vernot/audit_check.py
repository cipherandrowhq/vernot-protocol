# SPDX-License-Identifier: Apache-2.0
"""The auditor's side of an audit pack (`vernot-audit-pack/1`): checks one pack (the zip from the VERNOT Cloud
dashboard, or one part of a scheduled export), or a whole folder of scheduled exports against the index files
sent with them. Offline. Same checks, codes and answers as `vernot verify-pack` in TypeScript.

It shows that each receipt is real, unchanged and in the log, and that no file is missing. Which receipts belong
to the account is what VERNOT Cloud says, so it cannot show that none was left out of the list.
"""
from __future__ import annotations

import datetime as _dt
import hashlib
import io
import math
import os
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Optional, Union

from .anchor import anchored_checkpoint, consistent_with_anchor
from .offline_verify import Anchors, TrustError, load_trust, verify_one
from .proof_package import UNZIP_MAX_BYTES, Files, _contents, _json, _unzip
from .receipts import Checkpoint, TrustedLog, _ms, verify_checkpoint
from .verify import from_b64url

__all__ = ["AUDIT_PACK_FORMAT", "EXPORT_INDEX_FORMAT", "AUDIT_REASONS", "audit_kind", "verify_audit_pack", "verify_audit_exports", "verify_export_folder"]

AUDIT_PACK_FORMAT = "vernot-audit-pack/1"
EXPORT_INDEX_FORMAT = "vernot-audit-export/1"

#: Each failure code in plain words.
AUDIT_REASONS = {
    "audit_manifest_invalid": "the file list is missing or unreadable",
    "audit_file_changed": "a file was changed after the pack was made",
    "audit_file_missing": "a file is missing",
    "audit_file_unlisted": "a file was added",
    "audit_bundle_invalid": "bundle.json is missing or unreadable",
    "audit_keys_missing": "the pack holds no public keys; pass VERNOT's published keys with --trust",
    "audit_trust_refused": "the keys could not be used",
    "audit_checkpoint_invalid": "the log's signed checkpoint does not check out",
    "audit_log_inconsistent": "two states of the log do not agree with each other",
    "audit_receipt_failed": "a receipt does not check out",
    "audit_receipt_twice": "a receipt is in the pack twice",
    "audit_receipt_outside_range": "a receipt was stamped outside the dates of the pack",
    "audit_time_changed": "a receipt's listed time is not the time that was signed",
    "audit_summary_wrong": "the summary does not match the receipts",
    "export_index_invalid": "an index file is unreadable",
    "export_index_missing": "there is no index file, so it cannot be shown that every part is here",
    "export_part_missing": "a part listed in the index is missing",
    "export_part_changed": "a part is not the one the index lists",
    "export_part_unlisted": "a pack is listed in no index",
    "export_part_failed": "a part does not check out",
    "export_part_mismatch": "a part is not about what the index says",
}

_INDEX_FILE = re.compile(r"vernot-audit-export-([0-9]{4}-[0-9]{2}-[0-9]{2})-to-([0-9]{4}-[0-9]{2}-[0-9]{2})(?:-run-[0-9a-f]{12})?\.json")
_PART_FILE = re.compile(r"vernot-audit-pack-([0-9]{4}-[0-9]{2}-[0-9]{2})-to-([0-9]{4}-[0-9]{2}-[0-9]{2})(?:-run-[0-9a-f]{12})?-part-[0-9]{3,}\.zip")
_HEX64 = re.compile(r"[0-9a-f]{64}")
_DAY = 86_400_000
_COUNTS = ("anchored", "undated", "recorded_failures")


def _hex(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def _is_num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _same_num(x: Any, n: int) -> bool:
    return _is_num(x) and x == n


def _day_of(ms: float) -> str:
    return (_dt.datetime(1970, 1, 1) + _dt.timedelta(milliseconds=ms)).strftime("%Y-%m-%d").zfill(10)


def _day_ms(day: str) -> float:
    return _ms(f"{day}T00:00:00.000Z")


def audit_kind(files: Union[Files, dict[str, bytes], list[str]]) -> Optional[str]:
    """What a folder or zip holds: "pack", "export" or None (perhaps a proof package). A list of names is enough for an export."""
    names = [f if isinstance(f, str) else f[0] for f in (files.items() if isinstance(files, dict) else files)]
    if any(_INDEX_FILE.fullmatch(n) or _PART_FILE.fullmatch(n) for n in names):
        return "export"
    pairs = [f for f in (files.items() if isinstance(files, dict) else files) if not isinstance(f, str)]
    m = _json(pairs, "manifest.json")
    return "pack" if isinstance(m, dict) and m.get("format") == AUDIT_PACK_FORMAT else None


@dataclass
class _Checked:
    verdict: dict[str, Any]
    #: "<log origin> <log index>" -> (anchored, undated, recorded_failures)
    receipts: dict[str, tuple[bool, bool, bool]] = field(default_factory=dict)
    first: Optional[int] = None
    last: Optional[int] = None


class _Stop(Exception):
    def __init__(self, reason: str, name: Optional[str] = None):
        super().__init__(reason)
        self.reason, self.name = reason, name


def _empty_counts() -> dict[str, int]:
    return {"total": 0, "anchored": 0, "undated": 0, "recorded_failures": 0}


def _count(to: dict[str, int], t: tuple[bool, bool, bool]) -> None:
    for k, on in zip(_COUNTS, t):
        to[k] += on


def _check_pack(files: Files, trust: Any, max_age_ms: Optional[float]) -> _Checked:
    v: dict[str, Any] = {"ok": False, "failures": [], "keys_from": "pack" if trust is None else "you", "key_ids": {"attesters": [], "logs": []},
                         "receipts": _empty_counts(), "whole": True, "warnings": []}
    out = _Checked(v)
    try:
        _run_pack(files, trust, max_age_ms, v, out)
        v["ok"] = True
    except _Stop as x:
        if not v["failures"]:
            v["failures"].append({"name": x.name or "pack", "reason": x.reason})
        v["reason"] = x.reason
        if x.name:
            v["name"] = x.name
    return out


def _run_pack(files: Files, own: Any, max_age_ms: Optional[float], v: dict[str, Any], out: _Checked) -> None:
    manifest = _json(files, "manifest.json")
    if not isinstance(manifest, dict) or manifest.get("format") != AUDIT_PACK_FORMAT or not isinstance(manifest.get("files"), dict):
        raise _Stop("audit_manifest_invalid", "manifest.json")
    listed = manifest["files"]
    names = {n for n, _ in files}
    if len(names) != len(files):
        raise _Stop("audit_file_unlisted")
    for n, d in files:
        if n == "manifest.json":
            continue
        if n not in listed:
            raise _Stop("audit_file_unlisted", n)
        if listed[n] != _hex(d):
            raise _Stop("audit_file_changed", n)
    for n in listed:
        if n not in names:
            raise _Stop("audit_file_missing", n)

    b = _json(files, "bundle.json")
    if (not isinstance(b, dict) or b.get("format") != AUDIT_PACK_FORMAT or not all(isinstance(b.get(k), dict) for k in ("log", "range", "summary"))
            or not isinstance(b.get("checkpoint"), str) or not all(isinstance(b.get(k), list) for k in ("receipts", "checkpoints", "consistency", "anchors"))
            or not all(isinstance(r, dict) for r in b["receipts"])
            or not all(isinstance(a, dict) and isinstance(a.get("statement"), dict) and isinstance(a["statement"].get("checkpoints"), list) for a in b["anchors"])
            or not all(isinstance(c, dict) and isinstance(c.get("proof"), list) for c in b["consistency"])):
        raise _Stop("audit_bundle_invalid", "bundle.json")
    summary, log_info = b["summary"], b["log"]
    v["company_id"], v["log"] = str(b.get("company_id")), str(log_info.get("origin"))
    from_ms, to_ms = _ms(b["range"].get("from")), _ms(b["range"].get("to"))
    if not math.isfinite(from_ms) or not math.isfinite(to_ms):
        raise _Stop("audit_bundle_invalid", "bundle.json")
    v["range"] = {"from": _day_of(from_ms), "to": _day_of(to_ms)}
    v["whole"] = summary.get("complete") is True and "part" not in summary
    v["receipts"]["total"] = len(b["receipts"])

    if own is None and not (log_info.get("public_key") and log_info.get("attester_public_key")):
        raise _Stop("audit_keys_missing")
    try:
        trust = load_trust(own if own is not None else {
            "attester": {"public_key": log_info["attester_public_key"]},
            "receipt_log": {"public_key": log_info["public_key"], "origin": log_info.get("origin")}}, max_age_ms=max_age_ms)
    except (TrustError, ValueError, TypeError, KeyError) as x:
        v["warnings"].append(str(x))
        raise _Stop("audit_trust_refused") from None
    v["warnings"].extend(trust.warnings)
    v["key_ids"] = {"attesters": [a.key_id for a in trust.attesters], "logs": [_hex(lg.public_key) for lg in trust.logs]}

    def read(note: Any, lg: TrustedLog) -> Optional[Checkpoint]:
        try:
            return verify_checkpoint(note, lg.public_key, lg.origin)
        except Exception:
            return None

    # The newest state of the log: every other checkpoint in the pack must be an earlier state of it.
    log = next((lg for lg in trust.logs if lg.origin == log_info.get("origin") and read(b["checkpoint"], lg)), None)
    head = read(b["checkpoint"], log) if log else None
    if log is None or head is None:
        raise _Stop("audit_checkpoint_invalid", "bundle.json")
    proofs = {c["from_size"]: c["proof"] for c in b["consistency"] if _is_num(c.get("from_size")) and _same_num(c.get("to_size"), head.size)}

    def agrees(cp: Checkpoint) -> bool:
        try:
            return consistent_with_anchor(cp, head, [from_b64url(h) for h in proofs.get(cp.size, [])])
        except Exception:
            return False

    for i, note in enumerate(b["checkpoints"]):
        cp = read(note, log)
        if cp is None:
            raise _Stop("audit_checkpoint_invalid", f"checkpoint {i}")
        if not agrees(cp):
            raise _Stop("audit_log_inconsistent", f"checkpoint {i}")
    for i, a in enumerate(b["anchors"]):
        try:
            cp = anchored_checkpoint(a, log.public_key, log.origin)
        except Exception:
            raise _Stop("audit_bundle_invalid", f"timestamp {i}") from None
        if cp is not None and not agrees(cp):
            raise _Stop("audit_log_inconsistent", f"timestamp {i}")

    anchors = Anchors(b["anchors"], [{"from": c.get("from_size"), "to": c.get("to_size"), "hashes": c["proof"]} for c in b["consistency"]])
    trust.logs = [log]
    cache: dict[Any, Any] = {}
    seen: set[int] = set()
    times: list[str] = []
    passed = 0
    for r in b["receipts"]:
        i = r.get("log_index")
        name, ref = f"receipt {i}", r.get("checkpoint_ref")
        receipt = {"attestation": r.get("attestation"), "inclusion": r.get("inclusion"),
                   "checkpoint": b["checkpoints"][ref] if isinstance(ref, int) and not isinstance(ref, bool) and 0 <= ref < len(b["checkpoints"]) else None}
        if "batch" in r:
            receipt["batch"] = r["batch"]
        elif "signature" in r:
            receipt["signature"] = r["signature"]
        try:
            rep = verify_one(receipt, None, trust, anchors=anchors, anchor_cache=cache, audit_record=True)
        except Exception:
            rep = {"code": "invalid_message"}
        code = rep.get("code")
        if not code:
            at = r["attestation"]["attested_at"]
            ms = _ms(at)
            if not _same_num(i, r["attestation"]["log_index"]):
                code = "bad_inclusion"
            elif i in seen:
                code = "audit_receipt_twice"
            else:
                seen.add(i)
                if _ms(r.get("stamped_at")) != ms:
                    code = "audit_time_changed"
                elif ms < from_ms or ms > to_ms:
                    code = "audit_receipt_outside_range"
        if code:
            v["failures"].append({"name": name, "reason": code})
            continue
        times.append(at)
        t = (rep.get("anchor", {}).get("ok") is True, rep.get("late_checkpoint") is True, not rep["all_checks_passed"])
        out.receipts[f"{log.origin} {i}"] = t
        _count(v["receipts"], t)
        passed += bool(rep["all_checks_passed"])
    if v["failures"]:
        f = v["failures"][0]
        raise _Stop(f["reason"] if f["reason"] in AUDIT_REASONS else "audit_receipt_failed", f["name"])
    times.sort()
    n, in_range = len(b["receipts"]), summary.get("receipts_in_range")
    if (not _same_num(summary.get("receipts_in_pack"), n) or not _same_num(summary.get("all_checks_passed"), passed)
            or not _same_num(summary.get("some_checks_failed"), n - passed) or summary.get("first_at") != (times[0] if times else None)
            or summary.get("last_at") != (times[-1] if times else None) or not _same_num(summary.get("anchors"), len(b["anchors"]))):
        raise _Stop("audit_summary_wrong", "bundle.json")
    if _is_num(in_range) and (in_range < n or (summary.get("complete") is True and in_range != n)):
        raise _Stop("audit_summary_wrong", "bundle.json")
    if seen:
        out.first, out.last = min(seen), max(seen)


def verify_audit_pack(files: Union[Files, dict[str, bytes]], *, trust: Any = None, max_age_ms: Optional[float] = None) -> dict[str, Any]:
    """Checks one audit pack offline. Pass every file in the zip (read_proof_package reads one).

    trust is your own trust.json (GET /api/vernot/trust-keys). Without it the keys inside the pack are used, and
    "keys_from" says "pack": compare "key_ids" with the published ones."""
    return _check_pack(list(files.items()) if isinstance(files, dict) else list(files), trust, max_age_ms).verdict


def verify_audit_exports(names: list[str], read: Callable[[str], bytes], *, trust: Any = None, max_age_ms: Optional[float] = None,
                         max_bytes: int = UNZIP_MAX_BYTES) -> dict[str, Any]:
    """Checks a folder of scheduled exports: every index, every part each one lists (present, the right SHA-256,
    about the same account, days and log), and every receipt in every part. Files that are not part of an export
    are left alone. `read` is called once per file, so only one part is held at a time."""
    v: dict[str, Any] = {"ok": False, "failures": [], "keys_from": "pack" if trust is None else "you", "key_ids": {"attesters": [], "logs": []},
                         "exports": [], "receipts": _empty_counts(), "gaps": [], "warnings": []}
    have, listed, counted = set(names), set(), set()
    days: list[tuple[float, float]] = []

    def bad(name: str, reason: str, detail: str = "") -> None:
        v["failures"].append({"name": name, "reason": reason, **({"detail": detail} if detail else {})})

    indexes = sorted(n for n in names if _INDEX_FILE.fullmatch(n))
    if not indexes:
        bad("folder", "export_index_missing")
    for file in indexes:
        before = len(v["failures"])
        m = _INDEX_FILE.fullmatch(file)
        assert m is not None
        start, end = m[1], m[2]
        ix = _json([(file, read(file))], file)
        rng = ix.get("range") if isinstance(ix, dict) else None
        if (not isinstance(ix, dict) or ix.get("format") != EXPORT_INDEX_FORMAT or not isinstance(rng, dict) or rng.get("from") != start or rng.get("to") != end
                or not isinstance(ix.get("files"), list)
                or not all(isinstance(f, dict) and isinstance(f.get("file"), str) and _PART_FILE.fullmatch(f["file"])
                           and isinstance(f.get("sha256"), str) and _HEX64.fullmatch(f["sha256"]) for f in ix["files"])):
            bad(file, "export_index_invalid")
            continue
        company = str(ix.get("company_id"))
        if v.setdefault("company_id", company) != company:
            bad(file, "export_part_mismatch", "another account")
        days.append((_day_ms(start), _day_ms(end)))
        in_export: set[str] = set()
        receipts = undated = 0
        for p in ix["files"]:
            part = p["file"]
            if part in listed:
                bad(part, "export_part_mismatch", "listed twice")
                continue
            listed.add(part)
            if part not in have:
                bad(part, "export_part_missing")
                continue
            z = read(part)
            if _hex(z) != p["sha256"]:
                bad(part, "export_part_changed")
                continue
            try:
                c = _check_pack(_contents(_unzip(io.BytesIO(z), max_bytes)), trust, max_age_ms)
            except (ValueError, OSError) as x:
                bad(part, "export_part_failed", str(x))
                continue
            r = c.verdict
            for k in ("attesters", "logs"):
                v["key_ids"][k].extend(i for i in r["key_ids"][k] if i not in v["key_ids"][k])
            v["warnings"].extend(w for w in r["warnings"] if w not in v["warnings"])
            if not r["ok"]:
                bad(part, "export_part_failed", f"{r['name'] + ': ' if r.get('name') else ''}{r['failures'][0]['reason']}")
                continue
            if (r["company_id"] != company or r["range"] != {"from": start, "to": end} or r["log"] != p.get("log")
                    or not _same_num(p.get("receipts"), r["receipts"]["total"]) or c.first != p.get("first_index") or c.last != p.get("last_index")):
                bad(part, "export_part_mismatch")
                continue
            if not in_export.isdisjoint(c.receipts):
                bad(part, "audit_receipt_twice")
                continue
            receipts += r["receipts"]["total"]
            undated += r["receipts"]["undated"]
            in_export.update(c.receipts)
            # Exports of overlapping days hold the same receipts: count each once.
            for k, t in c.receipts.items():
                if k not in counted:
                    counted.add(k)
                    v["receipts"]["total"] += 1
                    _count(v["receipts"], t)
        if len(v["failures"]) == before and not (_same_num(ix.get("receipts"), receipts) and _same_num(ix.get("undated"), undated)):
            bad(file, "export_part_mismatch", "the totals do not add up")
        v["exports"].append({"file": file, "ok": len(v["failures"]) == before, "from": start, "to": end, "parts": len(ix["files"]), "receipts": ix.get("receipts")})
    # A repeated export that never finished leaves parts with no index. That is no fault of the finished one for those days.
    for n in names:
        m = _PART_FILE.fullmatch(n)
        if m is None or n in listed:
            continue
        index = n.replace("vernot-audit-pack-", "vernot-audit-export-").split("-part-")[0]
        if "-run-" in index and f"{index}.json" not in have and any(a <= _day_ms(m[1]) and b >= _day_ms(m[2]) for a, b in days):
            v["warnings"].append(f"{n}: part of an export that did not finish; another export covers these days")
        else:
            bad(n, "export_part_unlisted")
    days.sort(key=lambda d: d[0])
    covered = days[0][1] if days else 0.0
    for a, z_ in days:
        if a > covered + _DAY:
            v["gaps"].append({"from": _day_of(covered + _DAY), "to": _day_of(a - _DAY)})
        covered = max(covered, z_)
    if v["failures"]:
        v["reason"], v["name"] = v["failures"][0]["reason"], v["failures"][0]["name"]
    v["ok"] = not v["failures"]
    return v


def _folder_names(path: str) -> list[str]:
    return [e.name for e in os.scandir(path) if e.is_file(follow_symlinks=False)]


def verify_export_folder(path: Union[str, "os.PathLike[str]"], *, trust: Any = None, max_age_ms: Optional[float] = None) -> dict[str, Any]:
    """verify_audit_exports on a folder on disk."""
    root = os.fspath(path)

    def read(name: str) -> bytes:
        with open(os.path.join(root, name), "rb") as f:
            return f.read()

    return verify_audit_exports(_folder_names(root), read, trust=trust, max_age_ms=max_age_ms)
