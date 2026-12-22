# SPDX-License-Identifier: Apache-2.0
"""Speed and size check. Simulates 10 s of a vehicle: 6 cameras @30 Hz (100 KB), lidar @10 Hz (300 KB),
IMU @200 Hz (100 B), CAN @100 Hz (64 B), decisions @10 Hz. Run: python bench/bench.py"""
import os, sys, tempfile, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..")); sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "vernot-py"))
from vernot import Vernot, create_identity, public_record
from vernot_evidence import EvidenceRecorder, verify_evidence

SECS = 10
STREAMS = [(f"/cam{i}", 30, 100_000) for i in range(6)] + [("/lidar", 10, 300_000), ("/imu", 200, 100), ("/can", 100, 64)]
me = create_identity()
v = Vernot(me, [], format="binary")
p = tempfile.mktemp(suffix=".jsonl")
sim = [0.0]
rec = EvidenceRecorder(v, p, "bench", checkpoint_every_s=1.0, clock=lambda: sim[0], salt=os.environ.get("BENCH_SALT", "1") != "0")
payload = {n: os.urandom(sz) for n, _, sz in STREAMS}
events = sorted((k / hz, n) for n, hz, _ in STREAMS for k in range(hz * SECS))
nbytes = sum(len(payload[n]) for _, n in events)
t0 = time.perf_counter(); last = None
for i, (t, n) in enumerate(events):
    sim[0] = t
    ref = rec.sample(n, payload[n], t_ns=int(t * 1e9))
    if n == "/lidar":
        last = ref
        rec.decision([ref], model={"name": "planner", "version": "4.2"}, plan=b"p", command=b"c", t_ns=int(t * 1e9))
el = time.perf_counter() - t0
rec.close()
t1 = time.perf_counter()
r = verify_evidence(p, [public_record(me, "bench", "x")]); vt = time.perf_counter() - t1
print(f"simulated {SECS} s of vehicle time: {len(events)} samples, {nbytes/1e6:.0f} MB of sensor data")
print(f"recording took {el:.2f} s of CPU wall time (1 core) = {SECS/el:.1f}x real time; {len(events)/el:,.0f} samples/s; {nbytes/1e6/el:,.0f} MB/s hashed")
print(f"log: {os.path.getsize(p)/1e3:.0f} KB for {SECS} s = {os.path.getsize(p)/SECS/1e3:.1f} KB/s; {r.checkpoints} checkpoints; ok={r.ok}")
t = time.perf_counter(); n = 0
rec3 = EvidenceRecorder(v, tempfile.mktemp(), "bench"); rec3.sample("x", b"a")
for _ in range(50): rec3.sample("x", b"a"); rec3.checkpoint(); n += 1
print(f"one checkpoint (ML-DSA-44 sign): {(time.perf_counter()-t)/n*1e3:.2f} ms")
print(f"verify whole log: {vt:.2f} s ({len(events)/vt:,.0f} records/s)")
os.remove(p)
for f in (p + ".salt", rec3.salt_path):
    if f and os.path.exists(f): os.remove(f)
os.remove(rec3._f.name) if os.path.exists(rec3._f.name) else None
