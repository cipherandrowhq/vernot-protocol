# SPDX-License-Identifier: Apache-2.0
"""Checks a flight: the signed evidence log, and the .tlog that holds the frames it signed.

check_flight() runs verify_evidence() and then re-hashes every frame in the .tlog against the signed samples:
same bytes, same time, nothing added, nothing missing. timeline() lists the orders and the vehicle's answers.
"""
from __future__ import annotations

import bisect
import os
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional, Union

from pymavlink import mavutil
from pymavlink.dialects.v20 import ardupilotmega as mav
from vernot_evidence import EvidenceReport, load_salt, verify_evidence
from vernot_evidence.core import Sample, _digest

from .classify import DOWN, ROUTINE_COMMANDS, STREAMING_SETPOINTS, UP, Unit, classify, command_name, describe, is_order, target_system
from .flightlog import new_parser
from .tlog import read_tlog

__all__ = ["FlightReport", "check_flight", "timeline"]

SESSION = "/mavlink/session"


@dataclass
class FlightReport:
    evidence: EvidenceReport
    problems: list[str] = field(default_factory=list)
    frames_checked: int = 0
    #: Recorded frames that are not in the .tlog, and .tlog frames that no signature covers.
    frames_missing: int = 0
    frames_unsigned: int = 0
    #: True when the recording stopped at once (a power cut): the .tlog ends in a half-written frame, or with frames that
    #: the signed log had not reached. Such a flight is "unfinished". Only the end of the file can be excused this way.
    torn_tail: bool = False
    key: Optional[bytes] = field(default=None, repr=False)  # the salt, so timeline() can tell each frame's direction

    @property
    def clean(self) -> bool:
        """The evidence log is signed to the end, the .tlog matches it frame for frame, and no link was lost on the way."""
        return self.status == "complete"

    @property
    def status(self) -> str:
        if self.evidence.status == "invalid" or self.problems:
            return "invalid"
        if not self.evidence.intact:
            return "unfinished"
        # Bytes that are no MAVLink frame (noise when a serial port opens) are counted in evidence.lost and are no missing frame.
        return "incomplete" if self.evidence.loss_unknown or self.evidence.started_late else "complete"


def _frames(tlog: str) -> Iterable[tuple[int, Unit]]:
    p = new_parser()
    for ts, raw, ok in read_tlog(tlog):
        if not ok:
            yield ts, Unit("?", "bad", raw)
            continue
        ms = p.parse_buffer(raw) or []
        for m in ms:
            u = classify("?", m)
            yield ts, u


class _Matcher:
    """Pairs .tlog frames with the signed samples, in the order they were recorded. A .tlog does not say which way a frame
    went; the signed log does. After a frame that does not match, the next one may skip ahead, so one edit is one problem."""

    def __init__(self, rep: EvidenceReport, key: Optional[bytes]) -> None:
        self.key, self.next, self.signed_count = key, 0, rep.signed_count
        self.recs = [r for s, r in rep.samples.items() if s[0].startswith(("/mavlink/up/", "/mavlink/down/"))]
        self.signed = sum(1 for r in self.recs if r.index < rep.signed_count)
        self.missing_signed = 0  # signed frames that were skipped
        self.missing = 0
        self._where: Optional[dict[str, list[int]]] = None

    def match(self, u: Unit) -> Optional[Sample]:
        """The record of this frame, or None if it is not a later one than the last."""
        h = _digest(u.raw, self.key)
        i = self.next
        if i >= len(self.recs) or self.recs[i].sha256 != h:
            if self._where is None:
                self._where = {}
                for n, r in enumerate(self.recs):
                    self._where.setdefault(r.sha256, []).append(n)
            at = self._where.get(h, [])
            k = bisect.bisect_left(at, i)
            if k == len(at):
                return None
            self._skip(at[k])
            i = at[k]
        self.next = i + 1
        return self.recs[i]

    def _skip(self, to: int) -> None:
        self.missing += to - self.next
        self.missing_signed += max(0, min(to, self.signed) - self.next)

    def finish(self) -> None:
        self._skip(len(self.recs))
        self.next = len(self.recs)


def check_flight(log: str, tlog: str, peers: Any, *, salt: Union[bytes, str, "os.PathLike[str]", None] = None,
                 run: Optional[str] = None, vehicle: Optional[str] = None, signer: Optional[str] = None,
                 **kw: Any) -> FlightReport:
    """log: the evidence .jsonl. tlog: the .tlog written beside it. peers: the keys you trust (who signed).
    run= is the challenge you gave the proxy; pass it so an old flight cannot be passed off as this one.
    A salted log (the default) needs salt= (bytes, or the `.salt` file) to compare bytes. Never raises."""
    rep = verify_evidence(log, peers, run=run, vehicle=vehicle, signer=signer, keep_samples=True, **kw)
    out = FlightReport(rep)
    problems = out.problems

    def prob(m: str) -> None:
        if len(problems) < 100:
            problems.append(m)

    try:
        key = load_salt(salt)
    except (OSError, ValueError) as e:
        prob(f"salt unreadable: {e}")
        return out
    if rep.salted and key is None:
        prob("log is salted: pass salt= (bytes or the .salt sidecar path) to check the .tlog's bytes")
        return out
    if key is not None and not rep.salted:
        prob("a salt was given but the log is not salted")
        return out
    out.key = key
    mt = _Matcher(rep, key)
    tail: list[str] = []  # what does not match, for as long as nothing after it does
    try:
        for ts, u in _frames(tlog):
            if u.kind != "frame":
                tail.append(f"tlog: bytes that are not a MAVLink frame at the end or in the middle of the file ({len(u.raw)} bytes)")
                continue
            rec = mt.match(u)
            if rec is None:
                out.frames_unsigned += 1
                tail.append(f"tlog frame {u.name} (record {out.frames_checked + out.frames_unsigned}) is not the next signed one: edited, inserted or reordered")
                continue
            for m in tail:
                prob(m)
            tail = []
            if ts != int(rec.t) // 1000:
                prob(f"{rec.stream}#{rec.seq}: time differs from the signed log")
            if rec.index >= rep.signed_count:
                out.frames_unsigned += 1
            else:
                out.frames_checked += 1
    except Exception as e:  # unreadable file
        prob(f"tlog unreadable: {type(e).__name__}: {e}")
    mt.finish()
    out.frames_missing = mt.missing
    # Each signature is written after the frames it covers, so a power cut can only cost frames that nothing signed.
    if mt.missing_signed:
        prob(f"{mt.missing_signed} signed frames are missing from the .tlog")
    out.torn_tail = rep.status == "unfinished" and not mt.missing_signed and bool(tail or out.frames_unsigned)
    for m in tail if not out.torn_tail else ():
        prob(m)
    return out


_RESULT = mav.enums["MAV_RESULT"]


def timeline(tlog: str, flight: FlightReport, routine: frozenset[int] = ROUTINE_COMMANDS) -> list[dict[str, Any]]:
    """Orders and the vehicle's answers, in file order: orders (and the first setpoint after a quiet spell), COMMAND_ACK,
    STATUSTEXT, arm and disarm, mode changes. flight is what check_flight() returned for the same .tlog; each frame's direction
    comes from the signed log, so a vehicle's own MISSION_COUNT is never listed as an order. Frames that no signature covers are left out."""
    rows: list[dict[str, Any]] = []
    state: dict[tuple[int, int], tuple[bool, str]] = {}
    first_veh: Optional[tuple[int, int]] = None
    last_sp: dict[tuple[str, int], int] = {}
    mt = _Matcher(flight.evidence, flight.key)
    for ts, u in _frames(tlog):
        if u.kind != "frame":
            continue
        rec = mt.match(u)
        if rec is None or rec.index >= mt.signed_count:
            continue
        d = UP if rec.stream.startswith("/mavlink/up/") else DOWN
        m = u.msg
        out: list[str] = []
        who = "vehicle"
        if d == UP:
            who = "order"
            if u.name in STREAMING_SETPOINTS:
                sp = (u.name, target_system(u))
                prev = last_sp.get(sp)
                last_sp[sp] = ts
                if prev is None or abs(ts - prev) > 2_000_000:
                    out.append(f"{u.name} stream started from {u.sysid}/{u.compid}")
            elif is_order(Unit(UP, "frame", u.raw, u.name, m, u.sysid, u.compid), routine):
                out.append(describe(u) + f" from {u.sysid}/{u.compid}" + _params(u))
        elif u.name == "COMMAND_ACK":
            if int(m.command) not in routine:  # answers to "send me this stream" are not worth a line
                res = _RESULT.get(int(m.result))
                out.append(f"ack {command_name(int(m.command))}: {res.name if res else m.result}")
        elif u.name == "STATUSTEXT":
            out.append("says: " + str(m.text).rstrip("\x00"))
        elif u.name == "HEARTBEAT" and m.type != mav.MAV_TYPE_GCS and m.autopilot != mav.MAV_AUTOPILOT_INVALID:
            me = (u.sysid, u.compid)
            first_veh = first_veh or me
            who = "vehicle" if me == first_veh else f"vehicle {u.sysid}"
            a = bool(m.base_mode & mav.MAV_MODE_FLAG_SAFETY_ARMED)
            try:
                md = mavutil.mode_string_v10(m)
            except Exception:
                md = str(m.custom_mode)
            old = state.get(me)
            if old is not None and a != old[0]:
                out.append("armed" if a else "disarmed")
            if old is not None and md != old[1]:
                out.append(f"mode {md}")
            state[me] = (a, md)
        for text in out:
            rows.append({"who": who, "text": text, "t_us": ts})
    return rows


def _params(u: Unit) -> str:
    m = u.msg
    if u.name == "COMMAND_LONG":
        ps = [m.param1, m.param2, m.param3, m.param4, m.param5, m.param6, m.param7]
        return " (" + ", ".join(f"{x:g}" for x in ps) + ")"
    return ""
