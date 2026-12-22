import socket
import time

import pytest
from helpers import FakeVehicle, Rig, ack, arm, free_port, hb, interval, pos, setpoint, takeoff, wait

from vernot_evidence import read_log
from vernot_mavlink import MavlinkProxy, check_flight
from vernot_mavlink.links import open_link


def connect(port):
    s = socket.create_connection(("127.0.0.1", port), 5)
    s.settimeout(0.1)
    return s


def start(tmp, **kw):
    veh = FakeVehicle()
    rig = Rig(tmp)
    gport = free_port()
    px = MavlinkProxy(f"tcpin:127.0.0.1:{gport}", f"tcp:127.0.0.1:{veh.port}", rig.fl, **kw).start()
    g = connect(gport)
    return veh, rig, px, g


def recv_all(s, want, secs=5.0):
    got, end = b"", time.time() + secs
    while len(got) < want and time.time() < end:
        try:
            d = s.recv(65536)
            if not d:
                break
            got += d
        except socket.timeout:
            pass
    return got


def test_bytes_pass_through_unchanged_and_the_flight_verifies(tmp_path):
    veh, rig, px, g = start(tmp_path)
    up = hb() + arm() + b"\xaa\xbb" + takeoff(12)        # includes junk the proxy must not eat
    g.sendall(up)
    assert wait(lambda: len(veh.got) >= len(up))
    assert veh.got == up
    down = hb(armed=True) + pos(3000) + ack()
    veh.send(down)
    assert recv_all(g, len(down)) == down
    time.sleep(0.2)
    px.stop()
    g.close(), veh.close()
    r = check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1")
    assert r.clean, (r.problems, r.evidence.problems)
    assert r.frames_checked == 6 and r.evidence.lost == 2
    assert px.status()["orders"] == 2 and px.record_errors == 0


def test_an_order_is_recorded_before_the_vehicle_sees_it(tmp_path):
    veh, rig, px, g = start(tmp_path)
    at_record = []
    real = rig.fl.record

    def spy(u, t):
        if u.direction == "up" and u.kind == "frame":
            at_record.append(len(veh.got))  # bytes the vehicle holds when the order is written to the log
        return real(u, t)

    rig.fl.record = spy
    g.sendall(takeoff(20))
    assert wait(lambda: len(veh.got) == len(takeoff(20)))
    assert at_record == [0]
    px.stop(), g.close(), veh.close()


def test_a_recording_failure_does_not_cut_the_link_by_default(tmp_path):
    veh, rig, px, g = start(tmp_path)
    rig.fl.rec.failed = "disk full"                   # as if the log could not be written
    g.sendall(setpoint())                             # not a held order: it still goes through
    assert wait(lambda: len(veh.got) == len(setpoint()))
    assert px.record_errors >= 1 and px.status()["evidence"]["failed"]
    with pytest.raises(Exception):
        px.stop()
    g.close(), veh.close()


def test_fail_closed_keeps_unrecorded_orders_off_the_vehicle(tmp_path):
    veh, rig, px, g = start(tmp_path, fail_closed=True)
    rig.fl.rec.failed = "disk full"
    g.sendall(takeoff(20))
    assert wait(lambda: px.record_errors >= 1)
    time.sleep(0.3)
    assert veh.got == b"" and px.status()["dropped"]["up"] == len(takeoff(20))
    with pytest.raises(Exception):
        px.stop()
    g.close(), veh.close()


def test_udp_ground_station_and_a_listening_vehicle(tmp_path):
    rig = Rig(tmp_path)
    vport, gport = free_port(), free_port()
    vs = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    vs.bind(("127.0.0.1", vport))
    vs.settimeout(5)
    px = MavlinkProxy(f"udpin:127.0.0.1:{gport}", f"udp:127.0.0.1:{vport}", rig.fl).start()
    gs = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    gs.settimeout(5)
    gs.sendto(arm(), ("127.0.0.1", gport))
    data, addr = vs.recvfrom(65535)
    assert data == arm()
    vs.sendto(hb(), addr)
    got, _ = gs.recvfrom(65535)
    assert got == hb()
    time.sleep(0.2)
    px.stop()
    r = check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1")
    assert r.clean and r.frames_checked == 2


def test_bad_link_spec():
    from vernot_mavlink.links import open_link
    with pytest.raises(ValueError):
        open_link("carrier-pigeon:1")


def test_a_parser_error_forwards_the_bytes_and_records_a_gap_by_default(tmp_path):
    veh, rig, px, g = start(tmp_path)
    real = rig.fl.parse
    boom = {"n": 0}

    def flaky(d, data):
        boom["n"] += 1
        if boom["n"] == 1:
            raise RuntimeError("parser exploded")
        return real(d, data)

    rig.fl.parse = flaky
    g.sendall(takeoff(10))
    assert wait(lambda: len(veh.got) == len(takeoff(10)))
    assert px.record_errors == 1
    g.sendall(arm())                                   # the next frame is parsed and recorded normally
    assert wait(lambda: len(veh.got) == len(takeoff(10)) + len(arm()))
    px.stop(), g.close(), veh.close()
    r = check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1")
    assert r.evidence.lost == len(takeoff(10)) and r.frames_checked == 1


def test_fail_closed_drops_a_parser_error_and_lets_only_heartbeats_through(tmp_path):
    from helpers import GCS, b
    from pymavlink.dialects.v20 import ardupilotmega as mav
    veh, rig, px, g = start(tmp_path, fail_closed=True)
    real = rig.fl.parse
    n = {"i": 0}

    def flaky(d, data):
        n["i"] += 1
        if n["i"] == 1:
            raise RuntimeError("parser exploded")
        return real(d, data)

    rig.fl.parse = flaky
    g.sendall(takeoff(10))
    assert wait(lambda: px.dropped["up"] == len(takeoff(10)))
    assert veh.got == b""
    rig.fl.rec.failed = "disk full"                    # now every record fails
    gcs_hb = b(mav.MAVLink_heartbeat_message(mav.MAV_TYPE_GCS, mav.MAV_AUTOPILOT_INVALID, 0, 0, 0, 3), GCS)
    g.sendall(gcs_hb + setpoint() + arm())
    assert wait(lambda: len(veh.got) >= len(gcs_hb))
    time.sleep(0.3)
    assert veh.got == gcs_hb and px.status()["unrecorded_forwarded"] == 1
    with pytest.raises(Exception):
        px.stop()
    g.close(), veh.close()


def test_udp_listener_ignores_strangers_while_its_peer_is_active(tmp_path):
    from vernot_mavlink.links import Udp
    port = free_port()
    link = Udp("127.0.0.1", port, True)
    a, b = socket.socket(socket.AF_INET, socket.SOCK_DGRAM), socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    a.sendto(b"gs", ("127.0.0.1", port))
    assert link.read(1) == b"gs"
    b.sendto(b"intruder", ("127.0.0.1", port))
    assert link.read(0.3) == b""
    assert link.peer[1] == a.getsockname()[1]
    link.PEER_SILENCE_S = 0.1                           # a restarted ground station comes back on a new port
    time.sleep(0.2)
    b.sendto(b"new gs", ("127.0.0.1", port))
    assert link.read(1) == b"new gs" and link.peer[1] == b.getsockname()[1]
    link.close()


def test_proxy_stops_when_the_vehicle_link_closes(tmp_path):
    veh, rig, px, g = start(tmp_path, reconnect=False)
    assert px.running
    veh.close()
    veh.conn.close()
    assert wait(lambda: not px.running)
    px.stop()
    g.close()


def test_vehicle_link_comes_back_and_the_outage_is_in_the_log(tmp_path, monkeypatch):
    monkeypatch.setattr("vernot_mavlink.proxy.RETRY_S", 0.05)
    veh, rig, px, g = start(tmp_path)
    veh.send(hb())
    assert recv_all(g, len(hb())) == hb()
    port = veh.port
    veh.close()
    veh.conn.close()
    assert wait(lambda: px.link_drops["down"] == 1)
    g.sendall(arm())  # recorded, and it cannot be delivered
    assert wait(lambda: px.dropped["up"] == len(arm()))
    assert px.running
    back = FakeVehicle(port)
    assert wait(lambda: back.conn is not None)
    back.send(hb(armed=True))
    assert recv_all(g, len(hb())) == hb(armed=True)
    g.sendall(takeoff(9))
    assert wait(lambda: back.got == takeoff(9))
    px.stop()
    g.close(), back.close()
    r = check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1")
    assert r.status == "incomplete" and not r.clean and not r.problems, r.problems
    assert r.evidence.loss_unknown == {"/mavlink/down": "vehicle_link_lost"} and r.frames_checked == 4
    assert px.record_errors == 0, px.last_error
    events = [x["meta"]["event"] for x in read_log(rig.log)[0] if x.get("meta", {}).get("event")]
    assert events[0] == "vehicle_link_lost" and "vehicle_link_back" in events and "order_not_delivered" in events


def test_stop_while_a_link_is_down_ends_cleanly(tmp_path):
    veh, rig, px, g = start(tmp_path)
    veh.close()
    veh.conn.close()
    assert wait(lambda: px.link_drops["down"] == 1)
    px.stop()
    g.close()
    assert not px.running and check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1").status == "incomplete"


def test_udp_link_by_host_name_gets_its_answers():
    import socket as s
    veh = s.socket(s.AF_INET, s.SOCK_DGRAM)
    veh.bind(("127.0.0.1", 0))
    link = open_link(f"udp:localhost:{veh.getsockname()[1]}")
    assert link.write(b"hello")
    _, addr = veh.recvfrom(100)
    veh.sendto(b"telemetry", addr)
    assert link.read(2) == b"telemetry"
    link.close(), veh.close()


def _broken(rig):
    rig.fl.rec.failed = "disk full"


def test_default_hold_holds_risky_orders_but_not_telemetry_or_safety_commands(tmp_path):
    from helpers import GCS, b
    from pymavlink.dialects.v20 import ardupilotmega as mav
    veh, rig, px, g = start(tmp_path)
    _broken(rig)
    servo = b(mav.MAVLink_command_long_message(1, 1, mav.MAV_CMD_DO_SET_SERVO, 0, 9, 1900, 0, 0, 0, 0, 0), GCS)
    disarm = b(mav.MAVLink_command_long_message(1, 1, mav.MAV_CMD_COMPONENT_ARM_DISARM, 0, 0, 0, 0, 0, 0, 0, 0), GCS)
    rtl = b(mav.MAVLink_command_long_message(1, 1, mav.MAV_CMD_NAV_RETURN_TO_LAUNCH, 0, 0, 0, 0, 0, 0, 0, 0), GCS)
    param = b(mav.MAVLink_param_set_message(1, 1, b"WPNAV_SPEED", 900, mav.MAV_PARAM_TYPE_REAL32), GCS)
    g.sendall(arm() + takeoff(10) + servo + param + setpoint() + disarm + rtl)
    ok = setpoint() + disarm + rtl
    assert wait(lambda: len(veh.got) >= len(ok))
    time.sleep(0.3)
    assert veh.got == ok                                   # held: arm, take-off, servo, parameter. Passed: setpoint, disarm, return to launch
    st = px.status()
    assert st["held"] == 4 and st["unrecorded_forwarded"] == 3 and st["dropped"]["up"] == len(arm() + takeoff(10) + servo + param)
    veh.send(hb())                                         # telemetry still flows to the ground station
    assert recv_all(g, len(hb())) == hb()
    with pytest.raises(Exception):
        px.stop()
    g.close(), veh.close()


def test_hold_is_customisable_per_command(tmp_path):
    from vernot_mavlink import HoldPolicy
    from helpers import GCS, b
    from pymavlink.dialects.v20 import ardupilotmega as mav
    veh, rig, px, g = start(tmp_path, hold=HoldPolicy.of(messages=["SET_MODE"], commands=["DO_PARACHUTE"]))
    _broken(rig)
    chute = b(mav.MAVLink_command_long_message(1, 1, mav.MAV_CMD_DO_PARACHUTE, 0, 2, 0, 0, 0, 0, 0, 0), GCS)
    setmode = b(mav.MAVLink_set_mode_message(1, 1, 4), GCS)
    g.sendall(arm() + chute + setmode)                     # arm is not in this policy; the parachute and the mode change are
    assert wait(lambda: len(veh.got) >= len(arm()))
    time.sleep(0.3)
    assert veh.got == arm() and px.status()["held"] == 2
    with pytest.raises(Exception):
        px.stop()
    g.close(), veh.close()


def test_held_orders_flow_normally_while_the_recorder_works(tmp_path):
    veh, rig, px, g = start(tmp_path)
    g.sendall(arm() + takeoff(10))
    assert wait(lambda: len(veh.got) == len(arm() + takeoff(10)))
    assert px.status()["held"] == 0
    px.stop(), g.close(), veh.close()


def test_cli_hold_flags(tmp_path):
    from vernot_mavlink.cli import _hold
    import argparse
    from vernot_mavlink import DEFAULT_HOLD
    h = _hold(argparse.Namespace(hold=["DO_PARACHUTE", "SET_MODE"], no_hold=["NAV_TAKEOFF", "PARAM_SET"]))
    assert 208 in h.commands and 22 not in h.commands and "SET_MODE" in h.messages and "PARAM_SET" not in h.messages
    assert 400 in DEFAULT_HOLD.commands


# ---- bug classes found in review of a parallel implementation ----

def _command_long(cmd, params, tx=None):
    from helpers import GCS, b
    from pymavlink.dialects.v20 import ardupilotmega as mav
    return b(mav.MAVLink_command_long_message(1, 1, cmd, 0, *params), tx or GCS)


def test_nan_and_infinite_command_params_do_not_break_signing_or_show(tmp_path):
    from vernot_mavlink import timeline, DEFAULT_HOLD
    rig = Rig(tmp_path)
    nan, inf = float("nan"), float("inf")
    frames = [_command_long(183, [nan, inf, -inf, nan, 0, 0, 0]),   # DO_SET_SERVO
              _command_long(400, [nan, 0, 0, 0, 0, 0, 0]),           # ARM_DISARM, param1 NaN
              _command_long(22, [0, 0, 0, nan, nan, nan, 15.0])]      # TAKEOFF with NaN yaw/lat/lon
    for i, f in enumerate(frames):
        rig.up(f, t=1_000_000_000 + i)
        assert DEFAULT_HOLD.holds is not None
    rig.up(hb(), t=1_000_000_100)
    rig.close()
    rep = check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1")
    assert rep.clean, rep.problems
    rows = timeline(rig.tlog, rep)
    assert sum("DO_SET_SERVO" in r["text"] for r in rows) == 1


def test_a_pump_that_hits_an_unexpected_error_keeps_going(tmp_path):
    veh, rig, px, g = start(tmp_path)
    real, boom = px.vehicle.write, {"n": 0}

    def flaky(b):
        if boom["n"] == 0:
            boom["n"] = 1
            raise RuntimeError("unexpected")  # not an OSError: the old pump thread would have died here
        return real(b)
    px.vehicle.write = flaky
    g.sendall(setpoint())
    wait(lambda: px.record_errors >= 1)
    assert px.running
    g.sendall(setpoint())
    wait(lambda: len(veh.got) >= len(setpoint()))
    assert px.running and "unexpected" in px.last_error
    px.stop()


def test_sending_while_reading_does_not_cut_a_big_write_short():
    import threading
    from vernot_mavlink.links import TcpServer
    srv = TcpServer("127.0.0.1", 0)
    c = socket.create_connection(("127.0.0.1", srv.port), 5)
    srv.read(1.0)  # accept
    stop, got = threading.Event(), bytearray()

    def reader():  # the other pump: reads with a short timeout the whole time
        while not stop.is_set():
            srv.read(0.02)
    t = threading.Thread(target=reader, daemon=True)
    t.start()
    payload = bytes(range(256)) * 65536  # 16 MB: bigger than the socket buffers, so the send must block
    done = threading.Event()
    result = {}

    def writer():
        result["ok"] = srv.write(payload)
        done.set()
    threading.Thread(target=writer, daemon=True).start()
    time.sleep(0.5)  # let the send block with the peer not reading
    while len(got) < len(payload):
        d = c.recv(1 << 20)
        if not d:
            break
        got += d
    assert done.wait(10) and result["ok"] and bytes(got) == payload
    stop.set()
    t.join(2)
    srv.close()
    c.close()


def test_frames_with_the_same_timestamp_verify_in_order_and_swapped_ones_are_flagged(tmp_path):
    from vernot_mavlink import read_tlog
    rig = Rig(tmp_path)
    a, b2 = hb(armed=False), hb(armed=True)
    rig.down(a, t=5_000_000_000)
    rig.down(b2, t=5_000_000_000)
    rig.close()
    assert check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1").clean
    frames = list(read_tlog(rig.tlog))
    assert [f for _, f, _ in frames] == [a, b2]
    swapped = tmp_path / "swapped.tlog"
    import struct
    swapped.write_bytes(b"".join(struct.pack(">Q", ts) + f for ts, f, _ in reversed(frames)))
    assert not check_flight(rig.log, str(swapped), rig.peers, salt=rig.salt, run="challenge-1").clean


def test_unknown_message_ids_are_recorded_as_frames_not_dropped(tmp_path):
    """The dialect cannot check the CRC of an id it does not know, so such a frame is kept byte for byte as UNKNOWN_<id>."""
    import struct
    rig = Rig(tmp_path)
    payload = b"\x01\x02\x03\x04"
    unknown = b"\xfd" + bytes([len(payload), 0, 0, 5, 1, 1]) + (60000).to_bytes(3, "little") + payload + struct.pack("<H", 0x1234)
    units = rig.fl.parse("up", unknown)
    assert [u.name for u in units] == ["UNKNOWN_60000"] and units[0].raw == unknown
    rig.up(unknown, t=1_000_000_000)
    rig.up(hb(), t=1_000_000_001)
    rig.close()
    rep = check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1")
    assert rep.clean and rep.frames_checked == 2, rep.problems
