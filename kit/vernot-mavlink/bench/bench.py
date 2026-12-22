# SPDX-License-Identifier: Apache-2.0
"""Cost of recording a flight, and the delay the proxy adds.  Run: python bench/bench.py

1. Recorder: 60 s of ArduPilot-like traffic (1,000 telemetry frames/s down, 50 setpoints/s up, an order every 5 s)
   fed straight to FlightRecorder: CPU per frame, log and .tlog size, verify time.
2. Proxy: orders sent through the proxy to a TCP echo vehicle, round trip with and without it (loopback).
"""
import os
import socket
import statistics
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
KIT = os.path.dirname(os.path.dirname(HERE))
for p in ("vernot-py", "vernot-evidence", "vernot-mavlink"):
    sys.path.insert(0, os.path.join(KIT, p))
sys.path.insert(0, os.path.join(KIT, "vernot-mavlink", "tests"))

from helpers import Rig, arm, hb, pos, setpoint, takeoff  # noqa: E402

from vernot_mavlink import MavlinkProxy, check_flight  # noqa: E402

SECS = 60
tmp = __import__("pathlib").Path(tempfile.mkdtemp())
rig = Rig(tmp, run="bench")
down = [hb(), pos(1000), pos(2000)]
sp, orders = setpoint(), [arm(), takeoff(15)]
t = time.time_ns()
events = []
for i in range(SECS * 1000):
    events.append((i * 1_000_000, "d", down[i % 3]))
for i in range(SECS * 50):
    events.append((i * 20_000_000, "u", sp))
for i in range(SECS // 5):
    events.append((i * 5_000_000_000, "u", orders[i % 2]))
events.sort(key=lambda e: e[0])
c0 = time.process_time()
w0 = time.perf_counter()
n = 0
for ts, d, b in events:
    for u in rig.fl.parse("down" if d == "d" else "up", b):  # parsing is part of the cost
        rig.fl.record(u, t + ts)
        n += 1
cpu, wall = time.process_time() - c0, time.perf_counter() - w0
rig.close()
t1 = time.perf_counter()
r = check_flight(rig.log, rig.tlog, rig.peers, salt=rig.salt, run="bench")
vt = time.perf_counter() - t1
print(f"recorder: {n:,} frames = {SECS} s of flight; CPU {cpu:.2f} s ({cpu / SECS * 100:.1f}% of one core while flying), {cpu / n * 1e6:.0f} us per frame")
print(f"          log {os.path.getsize(rig.log) / 1e6:.2f} MB, .tlog {os.path.getsize(rig.tlog) / 1e6:.2f} MB for {SECS} s; clean={r.clean}; check {vt:.2f} s")

# 2. proxy delay
srv = socket.socket()
srv.bind(("127.0.0.1", 0))
srv.listen(1)
vport = srv.getsockname()[1]


def echo():
    c, _ = srv.accept()
    c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    while True:
        d = c.recv(65536)
        if not d:
            return
        c.sendall(d)


threading.Thread(target=echo, daemon=True).start()
rig2 = Rig(tmp, "p", run="bench2")
gs = socket.socket()
gs.bind(("127.0.0.1", 0))
gport = gs.getsockname()[1]
gs.close()
px = MavlinkProxy(f"tcpin:127.0.0.1:{gport}", f"tcp:127.0.0.1:{vport}", rig2.fl).start()
g = socket.create_connection(("127.0.0.1", gport), 5)
g.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
f = takeoff(15)
rtt = []
for _ in range(500):
    s = time.perf_counter()
    g.sendall(f)
    got = b""
    while len(got) < len(f):
        got += g.recv(4096)
    rtt.append((time.perf_counter() - s) * 1e6)
px.stop()
# direct, same echo path without the proxy
d_srv = socket.socket()
d_srv.bind(("127.0.0.1", 0))
d_srv.listen(1)


def echo2():
    c, _ = d_srv.accept()
    c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    while True:
        d = c.recv(65536)
        if not d:
            return
        c.sendall(d)


threading.Thread(target=echo2, daemon=True).start()
dg = socket.create_connection(("127.0.0.1", d_srv.getsockname()[1]), 5)
dg.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
direct = []
for _ in range(500):
    s = time.perf_counter()
    dg.sendall(f)
    got = b""
    while len(got) < len(f):
        got += dg.recv(4096)
    direct.append((time.perf_counter() - s) * 1e6)


def q(x, p):
    return sorted(x)[int(len(x) * p) - 1]


print(f"proxy:    order round trip (ground station -> proxy -> vehicle echo -> back), loopback: "
      f"median {statistics.median(rtt):.0f} us, p99 {q(rtt, .99):.0f} us; direct median {statistics.median(direct):.0f} us, p99 {q(direct, .99):.0f} us")
print(f"          the order's own record (hash, chain, append) is written before it is forwarded; a checkpoint signature adds ~2 ms once a second")
