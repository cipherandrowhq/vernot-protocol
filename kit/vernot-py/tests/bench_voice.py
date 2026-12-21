# SPDX-License-Identifier: Apache-2.0
"""Benchmark for the Python voice kits. Run: PYTHONPATH=. python3 tests/bench_voice.py (prints a table; no assertions)."""
import os
import platform
import resource
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from vernot import create_identity, public_record
from vernot.record import verify_record
from vernot.twilio_stamp import CallRecorder, stamp_recording
from vernot.twilio import VernotLine
from _voice_sim import SETUP, callback, BigBody

rows = {}
agent = create_identity()
rec = CallRecorder("a", agent, None, "conversation")
N = 200_000
t = time.perf_counter()
for _ in range(N):
    rec.say("caller", "hello there")
d = time.perf_counter() - t
rows["say(): turns/s (record only)"] = f"{N / d:,.0f}  ({d / N * 1e6:.1f} us/turn)"

rec = CallRecorder("b", agent, None, "conversation")
for i in range(100):
    rec.say("agent" if i % 2 else "caller", f"turn {i} some words of a sentence")
t = time.perf_counter(); r = rec.close(); d = time.perf_counter() - t
rows["close(): 100-turn call, sign + bundle"] = f"{d * 1000:.0f} ms  ({d * 10:.2f} ms/turn)"
t = time.perf_counter(); verify_record(r.bundle, r.files, [public_record(agent)]); d = time.perf_counter() - t
rows["verify_record(): 100-turn bundle"] = f"{d * 1000:.0f} ms"

line = VernotLine(agent, create_identity())
c = line.call(SETUP)
t = time.perf_counter()
n = 50
f = c.tool("echo", lambda p: p)
for i in range(n):
    f({"i": i})
d = time.perf_counter() - t
rows["tool(): signed tool calls/s (call + result)"] = f"{n / d:.0f}  ({d / n * 1000:.1f} ms/call)"

for label, nbytes in (("10 min, 16 kHz mono 16-bit (19 MB)", 19_200_000), ("60 min, 16 kHz mono 16-bit (115 MB)", 115_200_000), ("60 min, 48 kHz stereo 16-bit (691 MB)", 691_200_000)):
    big = BigBody(nbytes)
    class Res:
        status = 200
        headers = {}
        def read(self, n=-1): return big.read(n)
        def __enter__(self): return self
        def __exit__(self, *a): return False
    before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    t = time.perf_counter()
    sid = "RE" + format(nbytes, "032x")
    stamp_recording(callback(RecordingSid=sid, RecordingUrl=f"https://api.twilio.com/2010-04-01/Accounts/AC1/Recordings/{sid}"), agent=agent, account_sid="AC", auth_token="x", unsafe_skip_verify=True, scope="everything", opener=lambda req, timeout=None: Res())
    d = time.perf_counter() - t
    grew = (resource.getrusage(resource.RUSAGE_SELF).ru_maxrss - before) / 1024
    rows[f"recording hash: {label}"] = f"{d * 1000:.0f} ms  ({nbytes / 1e6 / d:.0f} MB/s), peak RSS growth {grew:.1f} MB"

print(f"\nPython voice kit benchmark (python {platform.python_version()}, {os.cpu_count()} cpu)")
for k, v in rows.items():
    print(f"  {k:<52} {v}")
