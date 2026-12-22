# SPDX-License-Identifier: Apache-2.0
"""MavlinkProxy: sits between a ground station and the vehicle, passes every byte through, and records it.

    ground station <-> [ udpin:127.0.0.1:14551  proxy  tcp:127.0.0.1:5760 ] <-> autopilot

Up (ground station to vehicle): each frame is recorded first, then forwarded. Down (telemetry): forwarded at
once, then recorded. If recording fails (disk full, a parser error) the default is to keep the link up: the bytes
are still forwarded, the failure is counted in status(), and the log is then "unfinished" or shows a gap. With
hold=... (default DEFAULT_HOLD) the orders it names, such as arming, take-off, mission and geofence uploads, parameter
changes and payload or actuator commands, are held back until the recorder works again; telemetry and every other
frame keep flowing. fail_closed=True holds everything except the ground station's HEARTBEAT, which usually trips the
drone's link-loss failsafe: choose that on purpose.
A link given as a spec string is opened again when it drops (a USB radio unplugged, a simulator restarted), once a second
until it is back. The outage is in the log, and the flight is then "incomplete", because frames sent meanwhile are not in it.
The proxy does not edit, drop or delay frames, and MAVLink 2 signing keeps working through it.
"""
from __future__ import annotations

import threading
import time
from typing import Any, Optional, Union

from .classify import DEFAULT_HOLD, DOWN, ORDERS, UP, HoldPolicy, Unit
from .flightlog import FlightRecorder
from .links import Link, open_link

__all__ = ["MavlinkProxy"]

RETRY_S = 1.0  # between tries to open a dropped link
STALE_S = 0.5  # a frame whose last bytes have not come by now is noise that looked like one; a slow radio needs under 0.3 s


class MavlinkProxy:
    def __init__(self, ground: Union[str, Link], vehicle: Union[str, Link], flight: FlightRecorder, *, fail_closed: bool = False,
                 hold: Optional[HoldPolicy] = None, reconnect: bool = True) -> None:
        self.ground = open_link(ground) if isinstance(ground, str) else ground
        self.vehicle = open_link(vehicle) if isinstance(vehicle, str) else vehicle
        self._specs = {UP: ground if isinstance(ground, str) else None, DOWN: vehicle if isinstance(vehicle, str) else None}
        self.link_drops = {UP: 0, DOWN: 0}  # times the ground link (up) or the vehicle link (down) had to be opened again
        self.flight, self.fail_closed = flight, fail_closed
        self.hold = HoldPolicy(everything=True) if fail_closed else (DEFAULT_HOLD if hold is None else hold)
        self.reconnect = reconnect
        self.held = 0
        self.last_held = ""
        self._stop = threading.Event()
        self._threads: list[threading.Thread] = []
        self.record_errors = 0
        self.last_error: Optional[str] = None
        self.bytes = {UP: 0, DOWN: 0}
        self.unrecorded_forwarded = 0  # frames forwarded although the recorder failed (heartbeats under fail_closed, anything not held otherwise)
        self.dropped = {UP: 0, DOWN: 0}  # bytes not forwarded (fail_closed only, or no peer)

    # ---- running ----
    def start(self) -> "MavlinkProxy":
        for name, fn in (("up", self._up), ("down", self._down)):
            t = threading.Thread(target=fn, name=f"vernot-mavlink-{name}", daemon=True)
            t.start()
            self._threads.append(t)
        return self

    @property
    def running(self) -> bool:
        """False once either link has closed for good (or stop() ran): the proxy cannot carry a flight any more."""
        return not self._stop.is_set() and bool(self._threads) and all(t.is_alive() for t in self._threads)

    def run_forever(self) -> None:
        self.start()
        try:
            while self.running:
                time.sleep(0.2)
        except KeyboardInterrupt:
            pass

    def stop(self, timeout: float = 30.0) -> dict[str, Any]:
        """Stops the link, signs the closing checkpoint and closes the files. Returns the recorder's summary.
        timeout bounds the wait for the closing stamp."""
        self._stop.set()
        for t in self._threads:
            t.join(2.0)
        for d in (UP, DOWN):  # what still waits behind a noise byte or half a frame belongs in the log
            try:
                self._handle(d, self.flight.parse(d, b"", final=True))
            except Exception as e:
                self._fail(e)
        self.ground.close()
        self.vehicle.close()
        return self.flight.close(timeout)

    def status(self) -> dict[str, Any]:
        return {"frames_up": self.flight.frames[UP], "frames_down": self.flight.frames[DOWN], "orders": self.flight.orders,
                "bad_bytes": self.flight.bad_bytes, "record_errors": self.record_errors, "last_error": self.last_error,
                "evidence": self.flight.rec.status(), "bytes": dict(self.bytes), "dropped": dict(self.dropped),
                "unrecorded_forwarded": self.unrecorded_forwarded, "link_drops": dict(self.link_drops), "held": self.held, "last_held": self.last_held}

    # ---- pumps ----
    def _fail(self, e: BaseException) -> None:
        self.record_errors += 1
        self.last_error = f"{type(e).__name__}: {e}"

    def _up(self) -> None:
        self._guard(self._up_loop)

    def _down(self) -> None:
        self._guard(self._down_loop)

    def _guard(self, loop: Any) -> None:
        """A pump that hits an unexpected error counts it and carries on; it only ends when its link closes."""
        while not self._stop.is_set():
            try:
                loop()
                return
            except Exception as e:
                self._fail(e)
                time.sleep(0.05)

    def _reopen(self, direction: str) -> bool:
        """The link that `direction` is read from has closed. Opens it again and returns True, or False to end the flight."""
        spec = self._specs[direction]
        if spec is None or not self.reconnect or self._stop.is_set():
            return False
        self.link_drops[direction] += 1
        name = "ground" if direction == UP else "vehicle"
        (self.ground if direction == UP else self.vehicle).close()
        try:
            self.flight.reset_parser(direction)
            self.flight.rec.loss_unknown(f"/mavlink/{direction}", f"{name}_link_lost")
            self.flight.event(f"{name}_link_lost")
        except Exception as e:
            self._fail(e)
        while not self._stop.wait(RETRY_S):
            try:
                link = open_link(spec)
            except (OSError, ValueError, RuntimeError):
                continue
            if self._stop.is_set():  # stop() has already closed the old one
                link.close()
                break
            if direction == UP:
                self.ground = link
            else:
                self.vehicle = link
            try:
                self.flight.event(f"{name}_link_back")
            except Exception as e:
                self._fail(e)
            return True
        return False

    def _parse(self, direction: str, b: bytes) -> Optional[list[Unit]]:
        """The units in b and whatever waited before it. None after a parser error, which the log then names."""
        waiting = self.flight.parsers[direction].buf
        try:
            return self.flight.parse(direction, b)
        except Exception as e:  # the bytes are not framed, so they cannot be recorded as frames
            self._fail(e)
        self.flight.reset_parser(direction)
        b = waiting + b
        sent = direction == DOWN or not self.fail_closed
        if sent:
            try:
                self.flight.rec.gap(f"/mavlink/{direction}", len(b), reason="parser_error")
                self.flight.rec.loss_unknown(f"/mavlink/{direction}", "parser_error")  # they may have held whole frames
            except Exception as e:
                self._fail(e)
        if direction == UP and not (sent and self.vehicle.write(b)):
            self.dropped[UP] += len(b)
        return None

    def _stale(self, direction: str) -> None:
        """Bytes that look like the start of a frame, whose end never comes, must not hold up what is behind them."""
        if self.flight.waiting_s(direction) < STALE_S:
            return
        units = self.flight.give_up(direction)
        self._handle(direction, units)
        if all(u.kind == "bad" for u in units):  # it could be a real frame cut in two by a long pause
            self.flight.rec.loss_unknown(f"/mavlink/{direction}", "frame_cut_short")

    def _handle(self, direction: str, units: list[Unit]) -> None:
        if direction == UP:
            self._send_up(units)
            return
        for u in units:  # one failed record does not skip the rest
            try:
                self.flight.record(u, time.time_ns())
            except Exception as e:
                self._fail(e)

    def _not_delivered(self, u: Unit) -> None:
        """An order is recorded before it is sent, so the log must also say when it did not go out."""
        if u.kind == "frame" and u.name in ORDERS:
            try:
                self.flight.event("order_not_delivered", order=u.name)
            except Exception as e:
                self._fail(e)

    def _up_loop(self) -> None:
        while not self._stop.is_set():
            b = self.ground.read()
            if b is None:
                if self._reopen(UP):
                    continue
                return
            self.bytes[UP] += len(b)
            if b:
                self._send_up(self._parse(UP, b) or [])
            self._stale(UP)

    def _send_up(self, units: list[Unit]) -> None:
        for u in units:
            ok = True
            try:
                self.flight.record(u, time.time_ns())
            except Exception as e:
                self._fail(e)
                ok = not self.hold.holds(u)
                if ok:
                    self.unrecorded_forwarded += 1
                else:
                    self.held += 1
                    self.last_held = u.name
            if ok:
                if not self.vehicle.write(u.raw):
                    self.dropped[UP] += len(u.raw)
                    self._not_delivered(u)
            else:
                self.dropped[UP] += len(u.raw)

    def _down_loop(self) -> None:
        while not self._stop.is_set():
            b = self.vehicle.read()
            if b is None:
                if self._reopen(DOWN):
                    continue
                return
            if b:
                self.bytes[DOWN] += len(b)
                if not self.ground.write(b):
                    self.dropped[DOWN] += len(b)
                self._handle(DOWN, self._parse(DOWN, b) or [])
            self._stale(DOWN)
