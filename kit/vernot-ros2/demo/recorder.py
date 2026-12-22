# SPDX-License-Identifier: Apache-2.0
import os, sys, time
sys.path.insert(0, "/usr/local/webots/lib/controller/python")
from controller import Supervisor
s = Supervisor(); out = sys.argv[1]; secs = float(sys.argv[2]); step = int(s.getBasicTimeStep())
os.makedirs(os.path.dirname(out), exist_ok=True)
while not os.path.exists("/tmp/claude-0/sim/go"):      # keep the simulation running until asked to record
    if s.step(step) == -1: sys.exit()
print("start", s.animationStartRecording(out), flush=True); t0 = time.time()
while time.time() - t0 < secs and s.step(step) != -1: pass
print("stop", s.animationStopRecording(), flush=True)
while s.step(step) != -1: pass
