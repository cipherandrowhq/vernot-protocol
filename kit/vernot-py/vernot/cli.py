# SPDX-License-Identifier: Apache-2.0
"""vernot: check VERNOT receipts offline, from files you saved. No network.

    vernot verify receipt <receipt.json> --trust <trust.json> [--wire <file>] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--json]
    vernot verify dir <receipts-dir> --wires <wires-dir> --trust <trust.json> [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--warn-missing-wires] [--json]

Also `python -m vernot ...`. Same options, output and exit codes as the TypeScript command:
exit 0 when every receipt is ok; 1 when a receipt fails, a wire does not match, or (unless
--warn-missing-wires) a wire is missing; 2 on bad usage or an unreadable trust.json.
"""
from __future__ import annotations

import json
import os
import re
import sys
from typing import Any, Callable, Optional, Union

from .witness import parse_witness_key
from .offline_verify import Anchors, TrustError, WireIndex, format_line, load_anchors, load_trust, verify_folder, verify_one

USAGE = """usage:
  vernot verify receipt <receipt.json> --trust <trust.json> [--wire <file>] [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--json]
  vernot verify dir <receipts-dir> --wires <wires-dir> --trust <trust.json> [--anchors <anchors.json>] [--require-anchor] [--require-witness <vkey>]... [--witness-quorum N] [--warn-missing-wires] [--json]"""

_VALUE_FLAGS = {"trust", "wire", "wires", "anchors", "witness-quorum"}
_REPEAT_FLAGS = {"require-witness"}
_BOOL_FLAGS = {"json", "require-anchor", "warn-missing-wires", "help"}


def _parse(argv: list[str]) -> Union[str, tuple[list[str], dict[str, Union[str, bool]]]]:
    pos: list[str] = []
    flags: dict[str, Union[str, bool]] = {}
    flags["_witnesses"] = []  # type: ignore[assignment]
    i = 0
    while i < len(argv):
        a = argv[i]
        if not a.startswith("--"):
            pos.append(a)
        else:
            name = a[2:]
            if name in _BOOL_FLAGS:
                flags[name] = True
            elif name in _REPEAT_FLAGS:
                i += 1
                if i >= len(argv) or argv[i].startswith("--"):
                    return f"--{name} needs a value"
                flags["_witnesses"].append(argv[i])  # type: ignore[union-attr]
            elif name in _VALUE_FLAGS:
                i += 1
                if i >= len(argv) or argv[i].startswith("--"):
                    return f"--{name} needs a value"
                flags[name] = argv[i]
            else:
                return f"unknown option --{name}"
        i += 1
    return pos, flags


def _read_json(path: str) -> Any:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _dump(v: Any) -> str:
    return json.dumps(v, indent=2, ensure_ascii=False)


def _anchor_lines(r: dict[str, Any]) -> list[str]:
    cmd = (r.get("anchor") or {}).get("ots_command")
    return [f"  bitcoin (optional): save the anchor's ots field as a file, then run: {cmd}"] if cmd else []


def main(argv: list[str], out: Optional[Callable[[str], None]] = None, err: Optional[Callable[[str], None]] = None) -> int:
    """Runs the command; returns the exit code. `out` and `err` take one message each (default: print)."""
    o = out or (lambda s: print(s))
    e = err or (lambda s: print(s, file=sys.stderr))
    p = _parse(argv)
    if isinstance(p, str):
        e(f"{p}\n{USAGE}")
        return 2
    pos, flags = p
    cmd, what, target = (pos + [None, None, None])[:3]
    if flags.get("help") or cmd != "verify" or what not in ("receipt", "dir") or not target:
        e(USAGE)
        return 2
    trust_path = flags.get("trust")
    if not isinstance(trust_path, str):
        e(f"--trust <trust.json> is required\n{USAGE}")
        return 2
    as_json = flags.get("json") is True
    require_anchor = flags.get("require-anchor") is True
    warn_missing = flags.get("warn-missing-wires") is True

    require_witness = None
    wkeys: list[str] = flags["_witnesses"]  # type: ignore[assignment]
    if wkeys:
        try:
            ws = [parse_witness_key(k) for k in wkeys]
            qs = flags.get("witness-quorum")
            q = len(ws)
            if isinstance(qs, str):
                if not re.fullmatch(r"[0-9]+", qs):
                    raise ValueError("bad quorum")
                q = int(qs)
            if q < 1 or q > len(ws):
                raise ValueError("--witness-quorum must be a whole number from 1 to the number of --require-witness keys")
            if len({w.name for w in ws}) != len(ws):
                raise ValueError("two --require-witness keys have the same name")
            require_witness = (ws, q)
        except ValueError as x:
            e(str(x))
            return 2
    elif isinstance(flags.get("witness-quorum"), str):
        e("--witness-quorum needs at least one --require-witness")
        return 2

    try:
        trust = load_trust(_read_json(trust_path))
    except TrustError as x:
        e(str(x))
        return 2
    except Exception as x:
        e(f"cannot read trust file: {x}")
        return 2
    anchors: Optional[Anchors] = None
    if isinstance(flags.get("anchors"), str):
        try:
            anchors = load_anchors(_read_json(flags["anchors"]))  # type: ignore[arg-type]
        except Exception as x:
            e(f"cannot read anchors file: {x}")
            return 2
    if not as_json:
        for w in trust.warnings:
            e(f"warning: {w}")

    if what == "receipt":
        try:
            receipt = _read_json(target)
        except Exception as x:
            e(f"cannot read receipt: {x}")
            return 2
        wire: Optional[bytes] = None
        if isinstance(flags.get("wire"), str):
            try:
                with open(flags["wire"], "rb") as f:  # type: ignore[arg-type]
                    wire = f.read()
            except Exception as x:
                e(f"cannot read wire: {x}")
                return 2
        r = {"file": os.path.basename(target), **verify_one(receipt, wire, trust, anchors=anchors, require_anchor=require_anchor, require_witness=require_witness)}
        if as_json:
            o(_dump({**r, "feed_checked_at": trust.feed_checked_at, "warnings": trust.warnings}))
        else:
            o(format_line(r))
            for line in _anchor_lines(r):
                o(line)
        if r["status"] == "ok":
            return 0
        if r["status"] == "ok, wire missing":
            return 0 if warn_missing else 1
        return 1

    wires_dir = flags.get("wires")
    if not isinstance(wires_dir, str):
        e(f"--wires <wires-dir> is required for verify dir\n{USAGE}")
        return 2
    try:
        files = sorted(f for f in os.listdir(target) if f.endswith(".json") and os.path.isfile(os.path.join(target, f)))
        wire_files = sorted(f for f in os.listdir(wires_dir) if os.path.isfile(os.path.join(wires_dir, f)))
    except Exception as x:
        e(f"cannot read folder: {x}")
        return 2
    blobs = {}
    for f in wire_files:
        with open(os.path.join(wires_dir, f), "rb") as fh:
            blobs[f] = fh.read()
    receipts = []
    for f in files:
        try:
            receipts.append((f, _read_json(os.path.join(target, f))))
        except Exception:
            receipts.append((f, None))
    results, summary = verify_folder(receipts, WireIndex(blobs), trust, anchors=anchors, require_anchor=require_anchor, require_witness=require_witness)
    if as_json:
        o(_dump({"results": results, "summary": summary, "feed_checked_at": trust.feed_checked_at, "warnings": trust.warnings}))
    else:
        for r in results:
            o(format_line(r))
            for line in _anchor_lines(r):
                o(line)
        o(f"{summary['total']} receipts: {summary['ok']} ok, {summary['wire_missing']} wire missing, "
          f"{summary['wire_mismatch']} wire mismatch, {summary['failed']} failed" + (f", {summary['anchored']} anchored" if anchors else ""))
        if summary["wire_missing"]:
            o("A receipt with its wire missing is valid, but you cannot show what was signed without the wire.")
    if summary["failed"] or summary["wire_mismatch"]:
        return 1
    if summary["wire_missing"] and not warn_missing:
        return 1
    return 0


def run() -> None:
    """Console entry point."""
    sys.exit(main(sys.argv[1:]))


if __name__ == "__main__":
    run()
