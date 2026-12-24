# SPDX-License-Identifier: Apache-2.0
"""vernot-mavlink record | verify | show

  vernot-mavlink record --ground udpin:127.0.0.1:14551 --vehicle tcp:127.0.0.1:5760 --vehicle-id drone-1 --out flight
      Writes flight.jsonl (signed evidence), flight.tlog (frames) and flight.jsonl.salt (keep private), and adds the
      recorder's public key to keys.json in the same folder. Give that file to whoever checks, apart from the flight.
      A link that drops is opened again and the outage is in the log; --no-reconnect ends the flight instead.
      Point the ground station at udp port 14551 instead of the vehicle. --run CHALLENGE pins this flight.
      Stamps with VERNOT Cloud when VERNOT_API_KEY is set (VERNOT_API_URL, default https://api.vernot.dev); --no-stamp turns it off.
  vernot-mavlink verify flight --peers keys.json [--run CHALLENGE] [--signer KEY_ID]
      Exit 0 only if the flight is complete, signed to the end and the .tlog matches it frame for frame.
  vernot-mavlink show flight --peers keys.json     verify, then list the orders and the vehicle's answers
"""
from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import time
from typing import Any, Optional

from vernot import Vernot, public_record
from vernot.identity_file import load_or_create_identity
from vernot.verify import KeyRecord

from .classify import DEFAULT_HOLD, HoldPolicy
from .flightlog import FlightRecorder
from .proxy import MavlinkProxy
from .verify import check_flight, timeline

DEFAULT_API_URL = "https://api.vernot.dev"


def _peers(path: str) -> list[KeyRecord]:
    with open(path, encoding="utf-8") as f:
        j = json.load(f)
    return [KeyRecord.from_json(x) for x in (j if isinstance(j, list) else [j])]


def _write_peers(path: str, rec: KeyRecord) -> None:
    """Adds this recorder's public key to the list of keys a checker needs. Never holds a secret."""
    have = _peers(path) if os.path.exists(path) else []
    if any(k.key_id == rec.key_id for k in have):
        return
    with open(path, "w", encoding="utf-8") as f:
        json.dump([k.to_json() for k in [*have, rec]], f, indent=1)


def _hold(a: argparse.Namespace) -> HoldPolicy:
    from dataclasses import replace
    from .classify import _cmd_id
    msgs, cmds = set(DEFAULT_HOLD.messages), set(DEFAULT_HOLD.commands)
    for names, add in ((a.hold, True), (a.no_hold, False)):
        for n in names:
            try:
                (cmds.add if add else cmds.discard)(_cmd_id(n))
            except ValueError:
                (msgs.add if add else msgs.discard)(n)
    return replace(DEFAULT_HOLD, messages=frozenset(msgs), commands=frozenset(cmds))


def _record(a: argparse.Namespace) -> int:
    from vernot_evidence import EvidenceRecorder
    idt = load_or_create_identity(a.key)
    stamper: Any = None
    key = os.environ.get("VERNOT_API_KEY")
    if key and not a.no_stamp:
        from vernot.stamp import Stamper
        try:
            stamper = Stamper(os.environ.get("VERNOT_API_URL") or DEFAULT_API_URL, key)
        except ValueError as e:  # never a reason not to record
            print(f"recording without stamps. VERNOT_API_KEY: {e}", file=sys.stderr)
    log = a.out + ".jsonl"
    for f in (log, a.out + ".tlog", log + ".salt"):
        if os.path.exists(f):
            print(f"{f} already exists: one flight per file name; pick another --out", file=sys.stderr)
            return 2
    peers = os.path.join(os.path.dirname(a.out), "keys.json")
    _write_peers(peers, public_record(idt, a.vehicle_id, a.operator or "operator"))
    rec = EvidenceRecorder(Vernot(idt, [], format="binary"), log, a.vehicle_id, stamper=stamper, run=a.run)
    fl = FlightRecorder(rec, a.out + ".tlog", operator=a.operator, link=f"{a.ground.split(':')[0]}>{a.vehicle.split(':')[0]}")
    px = MavlinkProxy(a.ground, a.vehicle, fl, fail_closed=a.fail_closed, hold=_hold(a), reconnect=not a.no_reconnect).start()
    print(f"recording to {log}; signer {idt.key_id} (public key in {peers}); run {rec.run}; stamping {'on' if stamper else 'off'}", file=sys.stderr)
    stop = []
    signal.signal(signal.SIGINT, lambda *_: stop.append(1))
    signal.signal(signal.SIGTERM, lambda *_: stop.append(1))
    while not stop and px.running:
        time.sleep(0.2)
    link_lost = not stop
    s = px.stop()
    print(json.dumps({"closed": s, "status": px.status()}, default=str), file=sys.stderr)
    if link_lost:
        print("a link closed: the flight log is closed too", file=sys.stderr)
    return 3 if link_lost else (2 if px.record_errors else 0)


def _verify(a: argparse.Namespace, show: bool = False) -> int:
    log, tlog, salt = a.flight + ".jsonl", a.flight + ".tlog", a.salt or (a.flight + ".jsonl.salt")
    try:
        peers = _peers(a.peers)
    except (OSError, ValueError, KeyError, TypeError) as e:
        print(f"cannot read the trusted keys in {a.peers}: {e}. record writes keys.json beside the flight.", file=sys.stderr)
        return 2
    r = check_flight(log, tlog, peers, salt=salt if os.path.exists(salt) else None, run=a.run, signer=a.signer)
    print(f"{r.status}: {r.evidence.records} records, {r.evidence.checkpoints} checkpoints, {r.frames_checked} frames checked, "
          f"stamped through record {r.evidence.stamped_count}")
    ev = r.evidence
    for s, why in ev.loss_unknown.items():
        print(f"  frames may be missing on {s}: {why}")
    if r.torn_tail or ev.torn_tail or r.status == "unfinished":
        print(f"  the recording stopped without closing: {ev.signed_count} of {ev.records} records are signed, {r.frames_unsigned} frames at the end are not in the signed log")
    if ev.lost:
        print(f"  {ev.lost} bytes were not MAVLink frames; they were passed on and counted")
    if ev.clock_steps:
        print(f"  the recorder's clock was set back {len(ev.clock_steps)} time(s), at most {max(n for _, n in ev.clock_steps) / 1e9:.1f} s")
    for p in (r.evidence.problems + r.problems)[:20]:
        print("  problem:", p)
    if show and r.status != "invalid":
        for row in timeline(tlog, r):
            t = time.strftime("%H:%M:%S", time.gmtime(row["t_us"] // 1_000_000)) + f".{row['t_us'] % 1_000_000 // 1000:03d}"
            print(f"  {t} UTC  {row['who']:7} {row['text']}")
    return 0 if r.clean else 1


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(prog="vernot-mavlink", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("record")
    r.add_argument("--ground", required=True), r.add_argument("--vehicle", required=True), r.add_argument("--vehicle-id", required=True)
    r.add_argument("--out", required=True), r.add_argument("--key"), r.add_argument("--run"), r.add_argument("--operator", default="")
    r.add_argument("--no-stamp", action="store_true"), r.add_argument("--fail-closed", action="store_true", help="hold every uplink frame but the ground station heartbeat if the recorder fails")
    r.add_argument("--no-reconnect", action="store_true", help="end the flight when a link drops, instead of opening it again")
    r.add_argument("--hold", action="append", default=[], metavar="MESSAGE_OR_CMD", help="also hold this message name or MAV_CMD (e.g. DO_PARACHUTE or SET_MODE) if it cannot be recorded; repeatable")
    r.add_argument("--no-hold", action="append", default=[], metavar="MESSAGE_OR_CMD", help="stop holding a default (e.g. NAV_TAKEOFF); repeatable")
    for n in ("verify", "show"):
        v = sub.add_parser(n)
        v.add_argument("flight"), v.add_argument("--peers", required=True), v.add_argument("--run"), v.add_argument("--signer"), v.add_argument("--salt")
    a = ap.parse_args(argv)
    if a.cmd == "record":
        return _record(a)
    return _verify(a, show=a.cmd == "show")


if __name__ == "__main__":
    sys.exit(main())
