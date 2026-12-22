# SPDX-License-Identifier: Apache-2.0
"""FlightRecorder: turns MAVLink frames into signed evidence. No sockets here; MavlinkProxy feeds it.

Every frame, both ways, is one evidence sample whose bytes are the raw frame (and is written to a .tlog).
Every discrete order (arm, take off, change mode, upload a mission or geofence, set a parameter ...) also
gets a decision record that names the order and the latest telemetry it was sent against. Continuous
setpoints and sticks are samples; the first one after a quiet spell gets a decision too.
"""
from __future__ import annotations

import json
import threading
import time
from typing import Any, Optional

from pymavlink.dialects.v20 import ardupilotmega as mav
from vernot_evidence import EvidenceRecorder

from .classify import CONTEXT, DOWN, ORDERS, ROUTINE_COMMANDS, STREAMING_SETPOINTS, UP, Unit, classify, describe, is_order, target_system
from .tlog import TlogWriter

__all__ = ["FlightRecorder", "Framer", "new_parser", "TOOL"]

TOOL = "vernot-mavlink 0.1.0"


def new_parser() -> Any:
    """A pymavlink parser that keeps every byte: bad bytes come back as BAD_DATA runs, never dropped."""
    p = mav.MAVLink(None, srcSystem=0, srcComponent=0)
    p.robust_parsing = True
    return p


class Framer:
    """Splits one direction of a link into frames and runs of other bytes. Every byte comes out once, in order.
    pymavlink's own parser throws away everything a noise byte that looks like a frame start claims to hold, real frames
    included. This one gives up only the noise byte and looks again from the next one."""

    def __init__(self) -> None:
        self._mav = new_parser()
        self.buf = b""
        self.since = 0.0  # when the frame at the start of buf began to wait for its last bytes

    @staticmethod
    def _length(b: bytes, i: int) -> int:
        """The length of the frame at i, 0 if none can start there, -1 if more bytes are needed to tell."""
        if b[i] == 0xFE:
            return -1 if len(b) - i < 2 else 8 + b[i + 1]
        if b[i] != 0xFD:
            return 0
        if len(b) - i < 3:
            return -1
        return 0 if b[i + 2] & ~1 else 12 + b[i + 1] + (13 if b[i + 2] & 1 else 0)

    @staticmethod
    def _known(b: bytes, i: int) -> bool:
        """Whether the message id of the frame at i is one this dialect knows, so that its checksum can be checked."""
        v1 = b[i] == 0xFE
        n = 6 if v1 else 10
        return len(b) - i >= n and (b[i + 5] if v1 else int.from_bytes(b[i + 7:i + 10], "little")) in mav.mavlink_map

    def _decode(self, raw: bytes) -> Any:
        try:
            return self._mav.decode(bytearray(raw))
        except Exception:  # not a frame after all: bad checksum, or a payload that does not fit its type
            return None

    def _inside(self, b: bytes, i: int, n: int) -> Optional[bool]:
        """Whether a frame with a good checksum starts inside the n bytes at i. None: more bytes are needed to tell."""
        short = False
        for j in range(i + 1, i + n):
            k = self._length(b, j)
            if not k or k > 0 and not self._known(b, j):
                continue
            if k < 0 or j + k > len(b):
                short = True
            elif self._decode(b[j:j + k]) is not None:
                return True
        return None if short else False

    def give_up(self) -> list[Any]:
        """The frame at the start of buf will not be finished. What follows the last whole frame can still be one, and waits."""
        out = self.feed(b"", final=True)
        if len(out) > 1 and isinstance(out[-1], bytes):
            out += self.feed(out.pop())
        return out

    def feed(self, data: bytes, final: bool = False) -> list[Any]:
        """pymavlink messages, and bytes for a run that is no frame. final: do not wait for the rest of a frame."""
        b, out = self.buf + data, []  # type: ignore[var-annotated]
        i = bad = 0
        while i < len(b):
            n = self._length(b, i)
            if n < 0 or i + n > len(b):
                if not final:
                    break
                n = 0
            m = self._decode(b[i:i + n]) if n else None
            if m is not None and not self._known(b, i):  # no checksum to check: a real frame inside shows this start is noise
                inside = self._inside(b, i, n)
                if inside is None and not final:
                    break
                m = None if inside else m
            if m is None:
                i += 1
                continue
            if bad < i:
                out.append(b[bad:i])
            out.append(m)
            i += n
            bad = i
            final = final and i < len(b)
        if bad < i:
            out.append(b[bad:i])
        if i or not self.buf:
            self.since = time.monotonic()
        self.buf = b[i:]
        return out


class FlightRecorder:
    """rec: an EvidenceRecorder (the vehicle's or the proxy's key). tlog: path for the .tlog copy of the frames.
    operator: a label for who is flying (recorded as given; the link cannot tell people apart).
    routine: command ids that only ask for data; they are recorded as samples, not decisions (pass frozenset() for none)."""

    def __init__(self, rec: EvidenceRecorder, tlog: Optional[str] = None, *, operator: str = "",
                 routine: frozenset[int] = ROUTINE_COMMANDS, stream_gap_s: float = 2.0, link: str = "") -> None:
        self.rec, self.operator, self.routine, self.stream_gap_s = rec, operator, routine, stream_gap_s
        try:
            self.tlog = TlogWriter(tlog) if tlog else None
        except BaseException:  # e.g. the .tlog exists: close the evidence log cleanly instead of leaving it open
            try:
                rec.close()
            finally:
                raise
        self._flushed = time.monotonic()
        self._lock = threading.Lock()
        self._order = threading.Lock()  # both directions share the .tlog: its frames are in the order of the signed records
        rec.on_sign.append(self._before_signing)
        self._ctx_lock = threading.Lock()
        self._ctx: dict[tuple[int, int, str], dict[str, Any]] = {}  # (system, component, message name): the latest one
        self._last_sp: dict[tuple[str, int], float] = {}
        self.parsers = {UP: Framer(), DOWN: Framer()}
        self.frames = {UP: 0, DOWN: 0}
        self.orders = 0
        self.bad_bytes = 0
        meta = {"tool": "vernot-mavlink", "operator": operator, "link": link}
        rec.sample("/mavlink/session", json.dumps({"tool": TOOL, "operator": operator, "link": link}, sort_keys=True).encode(),
                   kind="session", meta=meta)

    # ---- feeding ----
    def reset_parser(self, direction: str) -> bytes:
        """Forget a half-read frame (after a parser error), so the next bytes start clean. Returns what was waiting."""
        with self._lock:
            waiting, self.parsers[direction] = self.parsers[direction].buf, Framer()
        return waiting

    def waiting_s(self, direction: str) -> float:
        """How long a frame has been waiting for its last bytes; 0 if none is."""
        p = self.parsers[direction]
        return time.monotonic() - p.since if p.buf else 0.0

    def parse(self, direction: str, data: bytes, final: bool = False) -> list[Unit]:
        """Splits bytes into frames and bad runs. Partial frames wait for the next call; with final=True nothing waits.
        Bytes are never dropped."""
        with self._lock:
            ms = self.parsers[direction].feed(data, final)
        return self._units(direction, ms)

    def give_up(self, direction: str) -> list[Unit]:
        """Stops waiting for the end of the frame that has waited longest."""
        with self._lock:
            ms = self.parsers[direction].give_up()
        return self._units(direction, ms)

    @staticmethod
    def _units(direction: str, ms: list[Any]) -> list[Unit]:
        return [Unit(direction, "bad", m) if isinstance(m, bytes) else classify(direction, m) for m in ms]

    def record(self, u: Unit, t_ns: int) -> Optional[dict[str, Any]]:
        """Writes one unit. Returns the decision ref if it was an order. If it cannot be written the flight is "incomplete"."""
        try:
            return self._record(u, t_ns)
        except Exception:
            try:
                self.rec.loss_unknown(f"/mavlink/{u.direction}", "recorder_error")
            except Exception:  # the log itself has failed, so it will not be closed and says so
                pass
            raise

    def _before_signing(self) -> None:
        """A signed record says its frame is in the .tlog, so the frame has to be on disk first."""
        if self.tlog is not None:
            self.tlog.flush(sync=self.rec.fsync)

    def _record(self, u: Unit, t_ns: int) -> Optional[dict[str, Any]]:
        if u.kind == "bad":
            self.bad_bytes += len(u.raw)
            self.rec.gap(f"/mavlink/{u.direction}", len(u.raw), t_ns=t_ns, reason="unparsed_bytes")
            return None
        with self._order:
            if self.tlog is not None:
                self.tlog.write(t_ns, u.raw)
            try:
                ref = self.rec.sample(u.stream, u.raw, t_ns=t_ns)
            except Exception:
                if self.tlog is not None:
                    self.tlog.undo()
                raise
        if self.tlog is not None and (u.direction == UP and u.name in ORDERS or time.monotonic() - self._flushed > 0.5):
            self.tlog.flush()  # an order's bytes are on disk before it is forwarded; the rest at least twice a second
            self._flushed = time.monotonic()
        self.frames[u.direction] += 1
        if u.direction == DOWN:
            if u.name in CONTEXT:
                with self._ctx_lock:
                    self._ctx[(u.sysid, u.compid, u.name)] = ref
            return None
        if is_order(u, self.routine) or self._setpoint_start(u, t_ns):
            note = describe(u) + (" (setpoint stream started)" if u.name in STREAMING_SETPOINTS else "")
            self.orders += 1
            with self._ctx_lock:
                to = target_system(u)  # another vehicle on the same link has nothing to do with this order
                ctx = [r for (sysid, _c, _n), r in self._ctx.items() if to in (0, sysid)]
            return self.rec.decision([ref] + ctx, t_ns=t_ns, note=note, command=u.raw,
                                     model={"name": "mavlink-uplink", "operator": self.operator, "from": f"{u.sysid}/{u.compid}"})
        return None

    def _setpoint_start(self, u: Unit, t_ns: int) -> bool:
        if u.name not in STREAMING_SETPOINTS:
            return False
        t = t_ns / 1e9
        key = (u.name, target_system(u))
        prev = self._last_sp.get(key)
        self._last_sp[key] = t
        return prev is None or abs(t - prev) > self.stream_gap_s  # abs: the clock can be set back

    def event(self, name: str, **more: Any) -> None:
        """Something about the link itself, such as an order that could not be delivered."""
        meta = {"event": name, **more}
        self.rec.sample("/mavlink/session", json.dumps(meta, sort_keys=True).encode(), kind="session", meta=meta)

    def flush(self) -> None:
        if self.tlog is not None:
            self.tlog.flush()

    def close(self, timeout: Optional[float] = 30.0) -> dict[str, Any]:
        """Signs the closing checkpoint (stamped if a stamper was given) and closes the log and .tlog."""
        try:
            return self.rec.close(timeout)
        finally:
            if self.tlog is not None:
                self.tlog.close()
