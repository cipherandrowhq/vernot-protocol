# SPDX-License-Identifier: Apache-2.0
"""Per-call overhead of a signed trail. Run: python kit/vernot-py/bench/overhead.py  (no network; stamping off)."""
import statistics as st
import time

from vernot import Vernot, create_identity, public_record
from vernot.trail import Trail

me = create_identity()
peers = [public_record(me)]


def run(fmt: str, redactable: bool, n: int = 200) -> tuple[float, float]:
    t = Trail(Vernot(me, peers, format=fmt), redactable=redactable)
    lat = []
    for i in range(n):
        s = time.perf_counter()
        t.call(i, "lookup", {"acct": "abc", "n": i})
        t.result(i, {"balance": 12})
        lat.append((time.perf_counter() - s) * 1000)
    lat.sort()
    return st.median(lat), lat[int(0.95 * n)]


for fmt in ("binary", "json"):
    for red in (False, True):
        m, p = run(fmt, red)
        print(f"python {fmt:6} redactable={red!s:5} tool call + result (2 signatures): median {m:.2f} ms, p95 {p:.2f} ms")
