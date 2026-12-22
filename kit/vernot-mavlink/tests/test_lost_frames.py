"""Frames that are lost, changed or moved: a flight must never read better than its files can show."""
import random
import struct
import threading
import time

import pytest
from helpers import GCS, Rig, arm, hb, mav, pos, takeoff
from vernot.jcs import jcs
from vernot_evidence.core import _digest, read_log

from vernot_mavlink import MavlinkProxy, check_flight
from vernot_mavlink.flightlog import Framer
from vernot_mavlink.tlog import read_tlog
from vernot_mavlink.verify import timeline

S = 1_000_000_000


def chk(rig):
    return check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1")


def frames(rig):
    return [(ts, raw) for ts, raw, _ in read_tlog(rig.tlog)]


def put(rig, fs):
    with open(rig.tlog, "wb") as f:
        f.write(b"".join(struct.pack(">Q", ts) + raw for ts, raw in fs))


def flight(tmp_path, close=True):
    rig, t = Rig(tmp_path), time.time_ns()
    rig.down(hb(), t)
    rig.up(arm(), t + S)
    rig.down(pos(10), t + 2 * S)
    rig.up(takeoff(15), t + 3 * S)
    rig.down(pos(4000), t + 4 * S)
    rig.fl.rec.checkpoint()
    if close:
        rig.close()
    return rig


def cut_close(rig):
    """What anyone with the files can do without a key: drop the closing checkpoint."""
    lines = open(rig.log, "rb").read().splitlines(True)
    assert lines[-1].startswith(b'{"envelope"')
    open(rig.log, "wb").write(b"".join(lines[:-1]))


def append(rig, rec):
    with open(rig.log, "ab") as f:
        f.write(jcs(rec).encode() + b"\n")


# ---- what the files show ----
def test_signed_frames_are_on_disk_before_the_signature(tmp_path):
    rig = flight(tmp_path, close=False)  # nobody flushed or closed the .tlog
    r = chk(rig)
    assert r.status == "unfinished" and r.frames_checked == 5 and not r.frames_missing and not r.problems


def test_last_signed_frame_of_an_unfinished_flight_changed(tmp_path):
    rig = flight(tmp_path, close=False)
    fs = frames(rig)
    put(rig, fs[:-1] + [(fs[-1][0], pos(90000))])
    assert chk(rig).status == "invalid"


def test_closing_line_dropped_and_later_frames_replaced(tmp_path):
    rig = flight(tmp_path)
    cut_close(rig)
    fs = frames(rig)
    put(rig, [fs[0], (fs[1][0], takeoff(99))])
    assert chk(rig).status == "invalid"


@pytest.mark.parametrize("i", range(5))
def test_signed_frame_deleted_from_an_unfinished_flight(tmp_path, i):
    rig = flight(tmp_path)
    cut_close(rig)
    fs = frames(rig)
    del fs[i]
    put(rig, fs)
    r = chk(rig)
    assert r.status == "invalid" and r.frames_missing == 1 and r.problems == ["1 signed frames are missing from the .tlog"]


def test_order_added_without_the_key_is_not_listed(tmp_path):
    rig = flight(tmp_path)
    cut_close(rig)
    fs, raw, stream = frames(rig), takeoff(500), "/mavlink/up/COMMAND_LONG"
    ts = fs[-1][0] + 1_000_000
    seq = sum(1 for r in read_log(rig.log)[0] if r.get("stream") == stream)
    salt = bytes.fromhex(open(rig.salt).read().strip())
    append(rig, {"k": "s", "stream": stream, "t": str(ts * 1000), "sha256": _digest(raw, salt), "size": len(raw), "seq": seq})
    put(rig, fs + [(ts, raw)])
    r = chk(rig)
    assert r.status == "unfinished" and r.frames_unsigned == 1 and r.frames_checked == 5
    assert not any("500" in row["text"] for row in timeline(rig.tlog, r))


@pytest.mark.parametrize("i", range(4))
def test_neighbours_swapped(tmp_path, i):
    rig = flight(tmp_path)
    fs = frames(rig)
    fs[i], fs[i + 1] = fs[i + 1], fs[i]
    put(rig, fs)
    assert chk(rig).status == "invalid"


def test_clock_step_that_nothing_signed_is_not_listed(tmp_path):
    rig = flight(tmp_path)
    cut_close(rig)
    append(rig, {"k": "j", "stream": "/mavlink/down/HEARTBEAT", "from": "9000000000", "to": "1"})
    r = chk(rig)
    assert r.status == "unfinished" and not r.evidence.clock_steps


def test_both_directions_at_once_stay_in_order(tmp_path):
    rig = Rig(tmp_path)
    up, down = [takeoff(i) for i in range(300)], [pos(i) for i in range(300)]
    ts = [threading.Thread(target=lambda f=f, fs=fs: [f(x) for x in fs]) for f, fs in ((rig.up, up), (rig.down, down))]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    rig.close()
    r = chk(rig)
    assert r.clean and r.frames_checked == 600, r.problems


def test_frame_the_log_refuses_is_taken_back_out_of_the_tlog(tmp_path):
    rig, real, n = Rig(tmp_path), None, [0]
    real = rig.rec.sample

    def sample(*a, **kw):
        n[0] += 1
        if n[0] == 2:
            raise RuntimeError("refused")
        return real(*a, **kw)
    rig.rec.sample = sample
    rig.down(hb())
    with pytest.raises(RuntimeError):
        rig.down(pos(1))
    rig.down(pos(2))
    rig.close()
    r = chk(rig)
    assert r.status == "incomplete" and r.frames_checked == 2 and r.evidence.loss_unknown == {"/mavlink/down": "recorder_error"}, r.problems


# ---- the proxy ----
class Wire:
    """A link that delivers the given chunks, then nothing."""

    def __init__(self, *rx):
        self.rx, self.tx = list(rx), b""

    def read(self, *_):
        if self.rx:
            return self.rx.pop(0)
        time.sleep(0.005)
        return b""

    def write(self, b):
        self.tx += b
        return True

    def close(self):
        pass


def fly(rig, ground, vehicle, secs=0.3):
    px = MavlinkProxy(ground, vehicle, rig.fl).start()
    time.sleep(secs)
    px.stop()
    return px


def fail_parse(rig, direction, nth):
    real, n = rig.fl.parse, [0]

    def parse(d, b, **kw):
        if d == direction and b:
            n[0] += 1
            if n[0] == nth:
                raise ValueError("parser")
        return real(d, b, **kw)
    rig.fl.parse = parse


def test_telemetry_lost_to_a_parser_error(tmp_path):
    rig, g = Rig(tmp_path), Wire()
    fail_parse(rig, "down", 2)
    fly(rig, g, Wire(hb(), pos(1), hb()))
    r = chk(rig)
    assert pos(1) in g.tx and r.status == "incomplete" and r.evidence.lost == len(pos(1))


def test_order_forwarded_after_a_parser_error(tmp_path):
    rig, v = Rig(tmp_path), Wire()
    fail_parse(rig, "up", 1)
    fly(rig, Wire(arm()), v)
    assert v.tx == arm() and chk(rig).status == "incomplete"


def test_parser_error_does_not_lose_the_bytes_that_were_waiting(tmp_path):
    rig, v = Rig(tmp_path), Wire()
    fail_parse(rig, "up", 2)
    px = fly(rig, Wire(arm()[:9], arm()[9:]), v)
    assert v.tx == arm() and chk(rig).evidence.lost == len(arm()) and not px.dropped["up"]


def test_tlog_that_refuses_one_frame(tmp_path):
    rig, g, n = Rig(tmp_path), Wire(), [0]
    real = rig.fl.tlog.write

    def write(t, f):
        n[0] += 1
        if n[0] == 2:
            raise OSError(28, "No space left on device")
        real(t, f)
    rig.fl.tlog.write = write
    fly(rig, g, Wire(hb(), pos(1), hb()))
    r = chk(rig)
    assert pos(1) in g.tx and r.status == "incomplete" and r.frames_checked == 2, r.problems


NOISE = b"\xfd\xff"  # reads as the start of a 267-byte frame


@pytest.mark.parametrize("secs", [0.1, 0.8])
def test_noise_does_not_hide_the_frame_behind_it(tmp_path, secs):
    """0.1 s: found when the proxy stops. 0.8 s: found while it runs."""
    rig, g, v = Rig(tmp_path), Wire(NOISE + arm()), Wire(hb(), NOISE + pos(7))
    fly(rig, g, v, secs)
    r = chk(rig)
    assert v.tx == NOISE + arm() and g.tx == hb() + NOISE + pos(7)
    assert r.status == "complete" and r.frames_checked == 3 and r.evidence.lost == 4
    assert any("ARM" in row["text"] for row in timeline(rig.tlog, r))


def test_order_behind_noise_goes_out_while_the_proxy_runs(tmp_path):
    rig, v = Rig(tmp_path), Wire()
    px = MavlinkProxy(Wire(NOISE + arm()), v, rig.fl).start()
    end = time.monotonic() + 3
    while arm() not in v.tx and time.monotonic() < end:
        time.sleep(0.01)
    assert arm() in v.tx
    px.stop()


def test_frame_cut_in_two_by_a_long_pause(tmp_path):
    rig, g, v = Rig(tmp_path), Wire(), Wire(pos(7)[:12])
    px = MavlinkProxy(g, v, rig.fl).start()
    time.sleep(0.8)
    v.rx.append(pos(7)[12:])
    time.sleep(0.1)
    px.stop()
    r = chk(rig)
    assert g.tx == pos(7) and r.status == "incomplete" and r.evidence.lost == len(pos(7))


# ---- the framer ----
def test_framer_keeps_every_byte_and_finds_every_frame():
    rnd = random.Random(7)
    for _ in range(200):
        want, data = [], b""
        for _ in range(rnd.randint(1, 12)):
            if rnd.random() < 0.4:
                data += bytes(rnd.choice([0xFD, 0xFE, 0, 0xFF, rnd.randrange(256)]) for _ in range(rnd.randint(1, 9)))
            f = rnd.choice([hb(), pos(rnd.randrange(9999)), arm(), takeoff(rnd.randrange(99))])
            want.append(f)
            data += f
        p, out, i = Framer(), [], 0
        while i < len(data):
            n = rnd.randint(1, 60)
            out += p.feed(data[i:i + n])
            i += n
        out += p.feed(b"", final=True)
        raw = [m if isinstance(m, bytes) else bytes(m.get_msgbuf()) for m in out]
        got = [bytes(m.get_msgbuf()) for m in out if not isinstance(m, bytes) and not m.get_type().startswith("UNKNOWN")]
        assert b"".join(raw) == data
        if not any(not isinstance(m, bytes) and m.get_type().startswith("UNKNOWN") for m in out):
            assert got == want


class Timed:
    """A link that hands over each piece at its time, in seconds after the first read."""

    def __init__(self, *rx):
        self.rx, self.tx, self.t0 = list(rx), b"", None

    def read(self, *_):
        self.t0 = self.t0 or time.monotonic()
        if self.rx and time.monotonic() - self.t0 >= self.rx[0][0]:
            return self.rx.pop(0)[1]
        time.sleep(0.005)
        return b""

    def write(self, d):
        self.tx += d
        return True

    def close(self):
        pass


@pytest.mark.parametrize("second_half,status", [(0.7, "complete"), (1.4, "incomplete")])
def test_an_order_cut_in_two_behind_noise_and_a_whole_frame(tmp_path, second_half, status):
    """What follows the last whole frame gets its own wait. When that runs out too, the flight says so."""
    rig, order = Rig(tmp_path), arm()
    ground, vehicle = Timed((0, b"\xfd\xff\x00" + hb(GCS) + order[:12]), (second_half, order[12:])), Timed()
    px = MavlinkProxy(ground, vehicle, rig.fl).start()
    time.sleep(second_half + 0.3)
    px.stop()
    r = check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="challenge-1")
    assert order in vehicle.tx and r.status == status
    assert (px.flight.orders == 1) is (status == "complete")


def test_a_noise_byte_cannot_hide_an_order_in_an_unknown_message():
    for seq in range(256):
        tx = mav.MAVLink(None, srcSystem=255, srcComponent=190)
        tx.seq = seq
        order = bytes(mav.MAVLink_command_long_message(1, 1, 400, 0, 1, 0, 0, 0, 0, 0, 0).pack(tx))
        out = Framer().feed(b"\xfe" + order + b"".join(hb(tx) for _ in range(14)), True)
        assert [m if isinstance(m, bytes) else m.get_type() for m in out[:2]] == [b"\xfe", "COMMAND_LONG"], seq


def test_an_unknown_message_is_still_one_frame():
    raw = b"\xfd\x05\x00\x00\x07\x01\x01\xff\xff\x7f" + b"\xfe\x01\x02\x03\x04" + b"\x99\x99"
    out = Framer().feed(raw + hb() * 9)
    assert out[0].get_msgbuf() == raw and len(out) == 10
