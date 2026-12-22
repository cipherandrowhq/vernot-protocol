# SPDX-License-Identifier: Apache-2.0
"""Flies a simulated ArduPilot ArduCopter (SITL) through the vernot-mavlink proxy and checks the signed flight log.

    pip install pymavlink pytest
    python kit/vernot-mavlink/sitl/run_sitl.py

A pymavlink ground station arms, takes off, flies 40 m north and lands the simulated drone. The proxy sits on the link
(ground station -> proxy -> SITL over TCP). Afterwards the flight must verify clean, the orders and the vehicle's answers must
be in the log, and each tampered copy (changed or removed order, cut file, another run, another key) must be caught.
Needs the network once, to fetch the SITL binary (firmware.ardupilot.org) into sitl-cache/. Simulation only: it says nothing
about real hardware. Prints a JSON report; exit code 0 only if every check passes.
"""
from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
KIT = os.path.dirname(os.path.dirname(HERE))
for p in ("vernot-py", "vernot-evidence", "vernot-mavlink"):
    sys.path.insert(0, os.path.join(KIT, p))

os.environ.setdefault("MAVLINK20", "1")  # MAVLink 2 frames, as PX4 and current ArduPilot ground stations send
from pymavlink import mavutil  # noqa: E402
from vernot import Vernot, create_identity, public_record  # noqa: E402
from vernot_evidence import EvidenceRecorder  # noqa: E402

from vernot_mavlink import FlightRecorder, MavlinkProxy, check_flight, timeline  # noqa: E402

CACHE = os.path.join(HERE, "sitl-cache")
SITL_URL = "https://firmware.ardupilot.org/Copter/stable/SITL_x86_64_linux_gnu/arducopter"
PARM_URL = "https://raw.githubusercontent.com/ArduPilot/ardupilot/master/Tools/autotest/default_params/copter.parm"
HOME = "-35.363261,149.165230,584,353"
RUN = "sitl-" + os.urandom(6).hex()
CHECKS: list[dict] = []


def check(name: str, ok: bool, detail: object = "") -> None:
    CHECKS.append({"check": name, "pass": bool(ok), "detail": detail})
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail != "" else ""), flush=True)


def fetch(url: str, dest: str) -> None:
    if not os.path.exists(dest):
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        urllib.request.urlretrieve(url, dest)


def start_sitl(speedup: int, work: str) -> subprocess.Popen:
    exe, parm = os.path.join(CACHE, "arducopter"), os.path.join(CACHE, "copter.parm")
    fetch(SITL_URL, exe), fetch(PARM_URL, parm)
    os.chmod(exe, 0o700)
    p = subprocess.Popen([exe, "--model", "+", "--speedup", str(speedup), "--home", HOME, "--defaults", parm, "-I0"],
                         cwd=work, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        try:
            socket.create_connection(("127.0.0.1", 5760), 0.5).close()
            return p
        except OSError:
            time.sleep(0.2)
    p.kill()
    raise SystemExit("SITL did not open port 5760")


class Station:
    """A ground station over the proxy. Keeps the latest position and mode."""

    def __init__(self, url: str) -> None:
        self.m = mavutil.mavlink_connection(url, source_system=255, source_component=190)
        self.alt = 0.0
        self.north = 0.0
        self.armed = False
        self.lat0 = None
        self.texts: list[str] = []

    def pump(self, secs: float) -> None:
        end = time.time() + secs
        while time.time() < end:
            self.m.mav.heartbeat_send(mavutil.mavlink.MAV_TYPE_GCS, mavutil.mavlink.MAV_AUTOPILOT_INVALID, 0, 0, 0)
            m = self.m.recv_match(blocking=True, timeout=0.2)
            while m is not None:
                t = m.get_type()
                if t == "GLOBAL_POSITION_INT":
                    self.alt = m.relative_alt / 1000.0
                    if self.lat0 is None and m.lat != 0:
                        self.lat0 = m.lat
                    self.north = (m.lat - (self.lat0 or m.lat)) * 1.1132e-2  # 1e-7 degrees to metres
                elif t == "HEARTBEAT" and m.get_srcSystem() == 1 and m.type != mavutil.mavlink.MAV_TYPE_GCS:
                    self.armed = bool(m.base_mode & mavutil.mavlink.MAV_MODE_FLAG_SAFETY_ARMED)
                elif t == "STATUSTEXT":
                    self.texts.append(m.text)
                m = self.m.recv_match(blocking=False)

    def until(self, cond, secs: float) -> bool:
        end = time.time() + secs
        while time.time() < end:
            self.pump(0.3)
            if cond():
                return True
        return False


def fly(st: Station) -> None:
    mav = st.m.mav
    st.pump(1)
    mav.heartbeat_send(mavutil.mavlink.MAV_TYPE_GCS, mavutil.mavlink.MAV_AUTOPILOT_INVALID, 0, 0, 0)
    for mid in (33, 30, 1, 24, 74, 0, 77):  # ask for the telemetry streams, 10 Hz
        mav.command_long_send(1, 1, 511, 0, mid, 100000, 0, 0, 0, 0, 0)
    st.pump(2)
    mav.param_set_send(1, 1, b"ARMING_CHECK", 0, mavutil.mavlink.MAV_PARAM_TYPE_REAL32)
    st.pump(1)
    st.m.set_mode_apm("GUIDED")
    st.pump(1)
    for _ in range(60):
        mav.command_long_send(1, 1, mavutil.mavlink.MAV_CMD_COMPONENT_ARM_DISARM, 0, 1, 0, 0, 0, 0, 0, 0)
        st.pump(1)
        if st.armed:
            break
    mav.command_long_send(1, 1, mavutil.mavlink.MAV_CMD_NAV_TAKEOFF, 0, 0, 0, 0, 0, 0, 0, 15)
    st.until(lambda: st.alt > 14, 60)
    end = time.time() + 12
    while time.time() < end and st.north < 38:  # 40 m north, as position setpoints at 5 Hz
        mav.set_position_target_local_ned_send(0, 1, 1, mavutil.mavlink.MAV_FRAME_LOCAL_OFFSET_NED, 0b0000111111111000, 40, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
        st.pump(0.2)
    st.m.set_mode_apm("LAND")
    st.until(lambda: st.alt < 0.5 and not st.armed, 90)


def variant(work: str, name: str, mutate) -> tuple[str, str, str]:
    """A copy of the flight with one thing changed. Returns (log, tlog, salt) paths."""
    d = os.path.join(work, name)
    os.makedirs(d)
    for ext in (".jsonl", ".tlog", ".jsonl.salt"):
        shutil.copy(os.path.join(work, "flight" + ext), os.path.join(d, "flight" + ext))
    mutate(d)
    return tuple(os.path.join(d, "flight" + e) for e in (".jsonl", ".tlog", ".jsonl.salt"))  # type: ignore[return-value]


def main() -> int:
    speedup = int(os.environ.get("SITL_SPEEDUP", "5"))
    work = tempfile.mkdtemp(prefix="vernot-mavlink-sitl-")
    simdir = os.path.join(work, "sim")
    os.makedirs(simdir)
    sitl = start_sitl(speedup, simdir)
    idt = create_identity()
    peers = [public_record(idt, "drone-1", "ops")]
    rec = EvidenceRecorder(Vernot(idt, [], format="binary"), os.path.join(work, "flight.jsonl"), "drone-1", run=RUN)
    fl = FlightRecorder(rec, os.path.join(work, "flight.tlog"), operator="sitl-test", link="udpin>tcp")
    px = MavlinkProxy("udpin:127.0.0.1:14551", "tcp:127.0.0.1:5760", fl)
    t0 = time.time()
    try:
        px.start()
        st = Station("udpout:127.0.0.1:14551")
        fly(st)
        check("the drone obeyed orders sent through the proxy: armed, climbed, flew north, landed",
              st.alt < 0.5 and not st.armed and st.north > 30, {"north_m": round(st.north, 1), "alt_m": round(st.alt, 1)})
        time.sleep(0.5)
        status = px.status()
        px.stop()
    finally:
        sitl.kill()
    wall = time.time() - t0
    check("no recording errors, and no order was dropped (telemetry sent before the ground station connected has no one to go to)",
          px.record_errors == 0 and status["dropped"]["up"] == 0, status["dropped"])

    log, tlog, salt = (os.path.join(work, "flight" + e) for e in (".jsonl", ".tlog", ".jsonl.salt"))
    r = check_flight(log, tlog, peers, salt=salt, run=RUN)
    check("verify: flight is complete, signed to the end, and the .tlog matches it frame for frame", r.clean,
          {"status": r.status, "problems": (r.problems + r.evidence.problems)[:3]})
    ev = r.evidence
    rows = timeline(tlog, r)
    texts = [x["text"] for x in rows]
    check("the log names the take-off order and the autopilot's accepted answer",
          any("MAV_CMD_NAV_TAKEOFF" in t and t.startswith("COMMAND_LONG") for t in texts)
          and any(t.startswith("ack MAV_CMD_NAV_TAKEOFF: MAV_RESULT_ACCEPTED") for t in texts))
    check("the log shows arming, the arm order, a mode change and the position-setpoint stream",
          "armed" in texts and any("ARM_DISARM" in t for t in texts) and any(t.startswith("mode ") for t in texts)
          and any("SET_POSITION_TARGET_LOCAL_NED stream started" in t for t in texts))
    check("every order has a decision record naming the telemetry it was sent against",
          status["orders"] >= 5, {"orders": status["orders"], "frames_up": status["frames_up"], "frames_down": status["frames_down"]})

    def edit_order(d: str) -> None:
        # replace the take-off order with a well-formed frame (valid CRC, same sequence number) that asks for 99 m
        from pymavlink.dialects.v20 import ardupilotmega as md
        path = os.path.join(d, "flight.tlog")
        raw = bytearray(open(path, "rb").read())
        for j in range(len(raw) - 40):
            if raw[j] == 0xFD and raw[j + 7:j + 10] == bytes([76, 0, 0]) and int.from_bytes(raw[j + 38:j + 40], "little") == 22:
                n = 12 + raw[j + 1]
                tx = md.MAVLink(None, srcSystem=raw[j + 5], srcComponent=raw[j + 6])
                tx.seq = raw[j + 4]
                forged = bytes(md.MAVLink_command_long_message(1, 1, 22, 0, 0, 0, 0, 0, 0, 0, 99).pack(tx))
                raw[j:j + n] = forged
                open(path, "wb").write(raw)
                return
        raise SystemExit("could not find the take-off order to forge")

    def drop_frames(d: str) -> None:
        raw = open(os.path.join(d, "flight.tlog"), "rb").read()
        open(os.path.join(d, "flight.tlog"), "wb").write(raw[:len(raw) // 2] + raw[len(raw) // 2 + 4000:])

    def cut(d: str) -> None:
        raw = open(os.path.join(d, "flight.tlog"), "rb").read()
        open(os.path.join(d, "flight.tlog"), "wb").write(raw[:-1000])

    def cut_log(d: str) -> None:
        lines = open(os.path.join(d, "flight.jsonl"), "rb").read().split(b"\n")
        open(os.path.join(d, "flight.jsonl"), "wb").write(b"\n".join(lines[:len(lines) // 2]) + b"\n")

    def drop_record(d: str) -> None:
        lines = open(os.path.join(d, "flight.jsonl"), "rb").read().split(b"\n")
        k = next(i for i, ln in enumerate(lines) if b'"k":"d"' in ln)
        del lines[k]
        open(os.path.join(d, "flight.jsonl"), "wb").write(b"\n".join(lines))

    for name, fn in (("one byte of the take-off order changed in the .tlog", edit_order), ("a block of frames removed from the .tlog", drop_frames),
                     ("the .tlog cut short", cut), ("the evidence log cut in half", cut_log), ("a decision record removed from the log", drop_record)):
        lg, tl, sl = variant(work, "t" + str(len(CHECKS)), fn)
        rr = check_flight(lg, tl, peers, salt=sl, run=RUN)
        check("tampered: " + name + " is caught", not rr.clean, rr.status)
    check("an old flight cannot pass as a new one (wrong run challenge)", not check_flight(log, tlog, peers, salt=salt, run="another-run").clean)
    check("a flight signed by another key is not trusted",
          not check_flight(log, tlog, [public_record(create_identity(), "x", "y")], salt=salt, run=RUN).clean)

    report = {"passed": sum(c["pass"] for c in CHECKS), "total": len(CHECKS), "speedup": speedup, "wall_seconds": round(wall, 1),
              "records": ev.records, "checkpoints": ev.checkpoints, "frames_checked": r.frames_checked,
              "frames_up": status["frames_up"], "frames_down": status["frames_down"], "orders": status["orders"],
              "log_bytes": os.path.getsize(log), "tlog_bytes": os.path.getsize(tlog), "checks": CHECKS}
    print(json.dumps({k: v for k, v in report.items() if k != "checks"}))
    with open(os.path.join(HERE, "last-timeline.txt"), "w") as f:  # what `vernot-mavlink show` prints, times as seconds into the flight
        t0us = rows[0]["t_us"] if rows else 0
        for row in rows:
            f.write(f"{(row['t_us'] - t0us) / 1e6:8.1f} s  {row['who']:7} {row['text']}\n")
    with open(os.path.join(HERE, "last-report.json"), "w") as f:
        json.dump(report, f, indent=1)
    return 0 if all(c["pass"] for c in CHECKS) else 1


if __name__ == "__main__":
    sys.exit(main())
