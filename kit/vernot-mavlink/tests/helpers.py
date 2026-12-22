import socket
import threading
import time

from pymavlink.dialects.v20 import ardupilotmega as mav
from vernot import Vernot, create_identity, public_record
from vernot_evidence import EvidenceRecorder

from vernot_mavlink import FlightRecorder

GCS = mav.MAVLink(None, srcSystem=255, srcComponent=190)
VEH = mav.MAVLink(None, srcSystem=1, srcComponent=1)


def b(m, tx):
    return bytes(m.pack(tx))


def takeoff(alt=15.0):
    return b(mav.MAVLink_command_long_message(1, 1, mav.MAV_CMD_NAV_TAKEOFF, 0, 0, 0, 0, 0, 0, 0, alt), GCS)


def arm():
    return b(mav.MAVLink_command_long_message(1, 1, mav.MAV_CMD_COMPONENT_ARM_DISARM, 0, 1, 0, 0, 0, 0, 0, 0), GCS)


def interval():
    return b(mav.MAVLink_command_long_message(1, 1, 511, 0, 33, 100000, 0, 0, 0, 0, 0), GCS)


def hb(tx=VEH, armed=False):
    return b(mav.MAVLink_heartbeat_message(mav.MAV_TYPE_QUADROTOR, mav.MAV_AUTOPILOT_ARDUPILOTMEGA,
                                           (mav.MAV_MODE_FLAG_SAFETY_ARMED if armed else 0) | 1, 4, 3, 3), tx)


def pos(alt_mm=0, lat=-353632610, lon=1491652300):
    return b(mav.MAVLink_global_position_int_message(1000, lat, lon, 584000 + alt_mm, alt_mm, 0, 0, 0, 0), VEH)


def ack(cmd=mav.MAV_CMD_NAV_TAKEOFF, res=0):
    return b(mav.MAVLink_command_ack_message(cmd, res), VEH)


def setpoint():
    return b(mav.MAVLink_set_position_target_local_ned_message(0, 1, 1, 1, 0b0000111111111000, 1, 2, -3, 0, 0, 0, 0, 0, 0, 0, 0), GCS)


class Rig:
    """An evidence recorder, a flight recorder and the keys to check them."""

    def __init__(self, tmp, name="flight", **kw):
        self.idt = create_identity()
        self.peers = [public_record(self.idt, "drone-1", "ops")]
        self.log, self.tlog = str(tmp / f"{name}.jsonl"), str(tmp / f"{name}.tlog")
        self.rec = EvidenceRecorder(Vernot(self.idt, [], format="binary"), self.log, "drone-1", run=kw.pop("run", "challenge-1"))
        self.fl = FlightRecorder(self.rec, self.tlog, operator="test pilot", **kw)
        self.salt = self.log + ".salt"

    def up(self, data, t=None):
        for u in self.fl.parse("up", data):
            self.fl.record(u, t or time.time_ns())

    def down(self, data, t=None):
        for u in self.fl.parse("down", data):
            self.fl.record(u, t or time.time_ns())

    def close(self):
        return self.fl.close()


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


class FakeVehicle:
    """A TCP server that records what it receives and sends what it is told to."""

    def __init__(self, port=0):
        self.srv = socket.socket()
        self.srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.srv.bind(("127.0.0.1", port))
        self.srv.listen(1)
        self.port = self.srv.getsockname()[1]
        self.got = b""
        self.conn = None
        self._t = threading.Thread(target=self._run, daemon=True)
        self._t.start()

    def _run(self):
        c, _ = self.srv.accept()
        self.conn = c
        c.settimeout(0.1)
        while True:
            try:
                d = c.recv(65536)
                if not d:
                    return
                self.got += d
            except socket.timeout:
                continue
            except OSError:
                return

    def send(self, data):
        while self.conn is None:
            time.sleep(0.01)
        self.conn.sendall(data)

    def close(self):
        for s in (self.conn, self.srv):
            try:
                s and s.close()
            except OSError:
                pass


def wait(cond, secs=5.0):
    end = time.time() + secs
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.01)
    return False
