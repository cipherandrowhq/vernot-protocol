# SPDX-License-Identifier: Apache-2.0
"""Shared by the command-line tools: open a recording with a saved key, and print what a check found."""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import time
from typing import Any, Optional

from vernot import Vernot, public_record
from vernot.identity_file import load_or_create_identity
from vernot.verify import KeyRecord

from ._tap import leave_unsealed
from .core import EvidenceRecorder, EvidenceReport

DEFAULT_API_URL = "https://api.vernot.dev"


def missing(tool: str, modules: dict[str, str]) -> bool:
    """Says how to install what a command needs, before it starts a log. `modules` maps a top-level module to its pip name."""
    absent = [pip for m, pip in modules.items() if importlib.util.find_spec(m) is None]
    for pip in dict.fromkeys(absent):
        print(f"{tool}: this needs one more package: pip install '{pip}'", file=sys.stderr)
    return bool(absent)


def read_peers(path: str) -> list[KeyRecord]:
    with open(path, encoding="utf-8") as f:
        j = json.load(f)
    return [KeyRecord.from_json(x) for x in (j if isinstance(j, list) else [j])]


def write_peers(path: str, rec: KeyRecord) -> None:
    """Adds this recorder's public key to the list a checker needs. Never holds a secret. Raises, and leaves the file as
    it was, if the file holds something else."""
    have = read_peers(path) if os.path.exists(path) else []
    if any(k.key_id == rec.key_id for k in have):
        return
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump([k.to_json() for k in [*have, rec]], f, indent=1)
    os.replace(tmp, path)


def default_log(tool: str) -> str:
    return time.strftime(f"{tool}-%Y%m%d-%H%M%S.jsonl", time.gmtime())


def open_recording(log: str, vehicle: str, *, key: Optional[str] = None, run: Optional[str] = None, stamp: bool = True) -> EvidenceRecorder:
    """A recorder signed with the key in `key` (made on first use). Stamps when VERNOT_API_KEY is set."""
    if os.path.exists(log):
        raise FileExistsError(f"{log} exists; a recording never adds to an old log")
    idt = load_or_create_identity(key)
    peers, pub = os.path.join(os.path.dirname(log), "keys.json"), public_record(idt, vehicle, "operator")
    try:
        write_peers(peers, pub)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:  # someone else's keys.json: never a reason not to record
        print(f"vernot: {peers} is not a list of public keys ({type(e).__name__}), so it was left alone", file=sys.stderr)
        peers = log + ".keys.json"
        write_peers(peers, pub)
    stamper: Any = None
    api_key = os.environ.get("VERNOT_API_KEY")
    if api_key and stamp:
        from vernot.stamp import Stamper

        try:
            stamper = Stamper(os.environ.get("VERNOT_API_URL") or DEFAULT_API_URL, api_key)
        except ValueError as e:  # never a reason not to record
            print(f"vernot: recording without stamps. VERNOT_API_KEY: {e}", file=sys.stderr)
    rec = EvidenceRecorder(Vernot(idt, [], format="binary"), log, vehicle, stamper=stamper, run=run)
    leave_unsealed(rec, peers)  # a later recording may add its key to it
    print(f"vernot: recording to {log}; signer {idt.key_id} (public key in {peers}); run {rec.run}; "
          f"stamping {'on' if stamper else 'off'}", file=sys.stderr)
    return rec


def show_report(r: EvidenceReport, problems: list[str]) -> int:
    """Prints a check. Returns 0 only if nothing is wrong and nothing is known or suspected to be missing."""
    notes = []
    if r.status == "unfinished":  # a crash also leaves files unsealed and a dataset half written: that is not tampering
        notes = [p for p in problems if p == "the log signs no files" or p.startswith("dataset unreadable")]
        problems = [p for p in problems if p not in notes]
    status = "invalid" if problems else r.status
    print(f"{status}: {r.records} records, {r.checkpoints} checkpoints, signed by {r.signer or 'nobody'}")
    for s, n in list(r.lost_by_stream.items())[:20]:
        print(f"  lost on {s}: {n}")
    for s, why in list(r.loss_unknown.items())[:20]:
        print(f"  may be missing on {s}: {why}")
    if r.status == "unfinished":
        print(f"  the recording stopped without closing: {r.signed_count} of {r.records} records are signed")
    for p in notes:
        print("  not checked:", p)
    for p in (r.problems + problems)[:20]:
        print("  problem:", p)
    return 0 if status == "complete" else 1
