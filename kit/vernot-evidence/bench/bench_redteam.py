# SPDX-License-Identifier: Apache-2.0
"""Extended benchmark: write/verify rates, checkpoint sign, CPU per simulated vehicle, peak RSS, MCAP wrapper
overhead, and the cost of verifying one hour of log. Run: python bench/bench_redteam.py [quick|hour|all]
Numbers depend on the machine; the script prints the CPU count and model."""
import hashlib
import os
import resource
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(HERE, ".."), os.path.join(HERE, "..", "..", "vernot-py"), os.path.join(HERE, "..", "tests")]
from sim.sensors import Stream, default_streams, events  # noqa: E402
from vernot import Vernot, create_identity, public_record  # noqa: E402
from vernot_evidence import EvidenceRecorder, verify_evidence  # noqa: E402


def rss_mb() -> float:
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024


def machine() -> str:
    m = [l.split(":")[1].strip() for l in open("/proc/cpuinfo") if l.startswith("model name")][:1]
    return f"{os.cpu_count()} vCPU, {m[0] if m else '?'}"


def new_rec(path, cp_every_s=1.0, clock=None, **kw):
    me = create_identity()
    kw.setdefault("salt", os.environ.get("BENCH_SALT", "1") != "0")  # BENCH_SALT=0 measures the plain-hash opt-out
    return me, EvidenceRecorder(Vernot(me, [], format="binary"), path, "bench", checkpoint_every_s=cp_every_s, **({"clock": clock} if clock else {}), **kw)


def vehicle(secs=10):
    """Author's mix: 6 cameras @30 Hz (100 KB), lidar @10 Hz (300 KB), IMU @200 Hz, CAN @100 Hz, decision @10 Hz."""
    streams = [Stream(f"/cam{i}", 30, 100_000) for i in range(6)] + [Stream("/lidar", 10, 300_000), Stream("/imu", 200, 100), Stream("/can", 100, 64)]
    pay = {s.name: os.urandom(s.size) for s in streams}
    ev = sorted((k / s.hz, s.name) for s in streams for k in range(int(s.hz * secs)))
    sim = [0.0]
    d = tempfile.mkdtemp()
    p = os.path.join(d, "v.jsonl")
    me, rec = new_rec(p, clock=lambda: sim[0])
    nbytes = sum(len(pay[n]) for _, n in ev)
    c0, w0 = time.process_time(), time.perf_counter()
    for t, n in ev:
        sim[0] = t
        ref = rec.sample(n, pay[n], t_ns=int(t * 1e9))
        if n == "/lidar":
            rec.decision([ref], model={"name": "planner", "version": "4.2"}, plan=b"p", command=b"c", t_ns=int(t * 1e9))
    rec.close()
    cpu, wall = time.process_time() - c0, time.perf_counter() - w0
    size = os.path.getsize(p)
    t0 = time.perf_counter()
    r = verify_evidence(p, [public_record(me, "bench", "x")])
    vt = time.perf_counter() - t0
    print(f"[vehicle {secs}s] {len(ev)} samples, {nbytes / 1e6:.0f} MB sensor data hashed in {wall:.2f}s wall ({secs / wall:.1f}x real time); "
          f"{len(ev) / wall:,.0f} samples/s; {nbytes / 1e6 / wall:,.0f} MB/s hashed")
    print(f"[vehicle] CPU {cpu / secs * 100:.1f}% of one core per simulated vehicle at real-time rate; log {size / secs / 1e3:.1f} KB/s "
          f"({size / secs * 3600 / 1e6:.0f} MB/h); verify {r.records / vt:,.0f} records/s; clean={r.clean}; peak RSS {rss_mb():.0f} MB")
    os.remove(p); os.path.exists(p + ".salt") and os.remove(p + ".salt")


def small_records(n=200_000):
    """Pure bookkeeping rate: tiny payloads, no hashing cost to speak of."""
    d = tempfile.mkdtemp()
    p = os.path.join(d, "s.jsonl")
    me, rec = new_rec(p, cp_every_s=1e9)
    t0 = time.perf_counter()
    for i in range(n):
        rec.sample("/imu", b"x" * 100, t_ns=i)
    w = time.perf_counter() - t0
    rec.close()
    t0 = time.perf_counter()
    r = verify_evidence(p, [public_record(me, "bench", "x")], keep_samples=False)
    v = time.perf_counter() - t0
    print(f"[small records] write {n / w:,.0f} records/s; verify {r.records / v:,.0f} records/s (streaming, keep_samples=False)")
    os.remove(p); os.path.exists(p + ".salt") and os.remove(p + ".salt")


def checkpoint_cost(n=200):
    d = tempfile.mkdtemp()
    me, rec = new_rec(os.path.join(d, "c.jsonl"), cp_every_s=1e9)
    ts = []
    for _ in range(n):
        rec.sample("/x", b"a")
        t0 = time.perf_counter()
        rec.checkpoint()
        ts.append((time.perf_counter() - t0) * 1e3)
    ts.sort()
    print(f"[checkpoint] ML-DSA-44 sign + write: median {ts[n // 2]:.2f} ms, p99 {ts[int(n * .99)]:.2f} ms (runs on the calling thread, once a second)")
    os.remove(os.path.join(d, "c.jsonl")); os.path.exists(os.path.join(d, "c.jsonl.salt")) and os.remove(os.path.join(d, "c.jsonl.salt"))


def hash_rates():
    b = os.urandom(24_883_200)  # one raw 4K RGB frame
    t0 = time.perf_counter()
    for _ in range(20):
        hashlib.sha256(b).digest()
    one = 20 * len(b) / (time.perf_counter() - t0) / 1e6
    res = {}
    for th in (1, 2, 4):
        def w():
            for _ in range(10):
                hashlib.sha256(b).digest()
        ts = [threading.Thread(target=w) for _ in range(th)]
        t0 = time.perf_counter()
        [t.start() for t in ts]
        [t.join() for t in ts]
        res[th] = th * 10 * len(b) / (time.perf_counter() - t0) / 1e6
    need = 60 * len(b) / 1e6
    print(f"[hash] SHA-256 {one:,.0f} MB/s on one core; threads: " + ", ".join(f"{k}->{v:,.0f} MB/s" for k, v in res.items())
          + f". One raw 4K60 stream needs {need:,.0f} MB/s: {'fits' if one > need else 'does NOT fit'} one core here; encoded video (a few MB/s) is far below.")


def mcap_overhead(secs=10):
    from mcap.writer import CompressionType, Writer
    from sim.replay import make_mcap
    streams = [Stream(f"/cam{i}", 30, 20_000) for i in range(6)] + [Stream("/lidar", 10, 60_000), Stream("/imu", 200, 100), Stream("/can", 100, 64)]
    d = tempfile.mkdtemp()
    out = []
    for comp in (CompressionType.NONE, CompressionType.ZSTD):
        p = os.path.join(d, "plain.mcap")
        t0 = time.perf_counter()
        with open(p, "wb") as fh:
            w = Writer(fh, compression=comp)
            w.start()
            ids = {s.name: w.register_channel(s.name, "raw", 0) for s in streams}
            n = 0
            for t, nm, b in events(secs, streams):
                w.add_message(ids[nm], t, b, t)
                n += 1
            w.finish()
        plain = time.perf_counter() - t0
        me, rec = new_rec(os.path.join(d, "w.jsonl"))
        t0 = time.perf_counter()
        make_mcap(rec, os.path.join(d, "w.mcap"), secs, streams, compression=comp)
        wrapped = time.perf_counter() - t0
        rec.close()
        out.append(f"{comp.name}: plain {n / plain:,.0f} msg/s, wrapped {n / wrapped:,.0f} msg/s (+{(wrapped / plain - 1) * 100:.0f}% time; includes the cost of generating the same messages in both)")
        for f in ("w.jsonl", "w.jsonl.salt", "w.mcap", "plain.mcap"):
            os.path.exists(os.path.join(d, f)) and os.remove(os.path.join(d, f))
    print("[mcap wrapper] " + " | ".join(out))


def sorted_events(streams, secs):
    """Time-ordered (t, stream) without holding the whole hour in memory: one second at a time."""
    for sec in range(secs):
        for t, n in sorted((sec + k / s.hz, s.name) for s in streams for k in range(s.hz)):
            yield t, n


def hour():
    """Verify one hour: same record count as the author's mix (about 490 samples/s plus decisions), tiny payloads
    because the log never holds payloads. Writes the log, then verifies it in a fresh process to get a clean peak RSS."""
    d = tempfile.mkdtemp()
    p = os.path.join(d, "h.jsonl")
    sim = [0.0]
    me, rec = new_rec(p, clock=lambda: sim[0])
    streams = [Stream(f"/cam{i}", 30, 8) for i in range(6)] + [Stream("/lidar", 10, 8), Stream("/imu", 200, 8), Stream("/can", 100, 8)]
    t0 = time.perf_counter()
    for t, n in sorted_events(streams, 3600):
        sim[0] = t
        ref = rec.sample(n, b"12345678", t_ns=int(t * 1e9))
        if n == "/lidar":
            rec.decision([ref], model={"name": "planner", "version": "4.2"}, plan=b"p", command=b"c", t_ns=int(t * 1e9))
    rec.close()
    wt = time.perf_counter() - t0
    size = os.path.getsize(p)
    key = public_record(me, "bench", "x")
    code = ("import sys,time,resource;sys.path[:0]=%r;from vernot_evidence import verify_evidence;from vernot import KeyRecord;"
            "import base64;k=KeyRecord(%r,bytes.fromhex(%r),%r,'bench','x',%r);t=time.perf_counter();"
            "r=verify_evidence(%r,[k],keep_samples=False);dt=time.perf_counter()-t;"
            "hwm=[l for l in open('/proc/self/status') if l.startswith('VmHWM')][0].split()[1];"
            "print(r.records,r.checkpoints,r.clean,round(dt,1),int(hwm)//1024)") % (
        sys.path[:3], key.key_id, key.public_key.hex(), key.algorithm, key.registered_at, p)
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=1800)
    recs, cps, ok, dt, mb = out.stdout.split() if out.stdout else ("?", "?", "?", "?", "?")
    print(f"[1 hour] {recs} records, {cps} checkpoints, log {size / 1e6:.0f} MB; write took {wt:.0f}s; "
          f"verify (streaming) {dt}s = {int(recs) / float(dt):,.0f} records/s, clean={ok}, verifier peak RSS {mb} MB" if out.stdout else out.stderr[-500:])
    os.remove(p); os.path.exists(p + ".salt") and os.remove(p + ".salt")


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else "quick"
    print(f"machine: {machine()}")
    if what == "hour":
        hour()
        sys.exit()
    vehicle(10)
    small_records()
    checkpoint_cost()
    hash_rates()
    mcap_overhead()
    if what == "all":
        hour()
    print(f"[process] peak RSS {rss_mb():.0f} MB")
