# SPDX-License-Identifier: Apache-2.0
"""Fault simulators: torn writes, process kill, clock skew, full disk."""
from __future__ import annotations

import os
import signal
import subprocess
import sys
import textwrap
import time

PKG = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
PY = os.path.abspath(os.path.join(PKG, "..", "vernot-py"))


def tear(path: str, size: int) -> None:
    """Power loss: the file stops at `size` bytes (a torn last line)."""
    with open(path, "r+b") as f:
        f.truncate(size)


class SkewClock:
    """Seconds clock you can jump: wall-clock steps forward/back."""
    def __init__(self, t: float = 1_700_000_000.0) -> None:
        self.t = t

    def __call__(self) -> float:
        return self.t

    def ms(self) -> int:
        return int(self.t * 1000)

    def step(self, dt: float) -> None:
        self.t += dt


CRASH_CHILD = textwrap.dedent("""
    import os, sys, time
    sys.path[:0] = [{py!r}, {pkg!r}, {here!r}]
    from vernot import Vernot, create_identity
    from vernot_evidence import EvidenceRecorder
    me = create_identity(seed=bytes([7]) * 32)
    rec = EvidenceRecorder(Vernot(me, [], format="binary"), sys.argv[1], "car-k", checkpoint_every_records=50)
    print("ready", flush=True)
    i = 0
    while True:
        rec.sample("/imu", b"x%d" % i); i += 1
""")


def run_and_kill(log: str, after_s: float = 1.0) -> int:
    """Starts a recorder in a child process, SIGKILLs it mid-write, returns the log size."""
    code = CRASH_CHILD.format(py=PY, pkg=PKG, here=os.path.dirname(__file__))
    p = subprocess.Popen([sys.executable, "-c", code, log], stdout=subprocess.PIPE)
    assert p.stdout.readline().strip() == b"ready"
    time.sleep(after_s)
    p.send_signal(signal.SIGKILL)
    p.wait()
    return os.path.getsize(log)
