# ROS 2 and MCAP sensor evidence: sign what a robot sensed and decided

**Problem:** a robot or vehicle does something unexpected and nobody can show which sensor data and decision led to it, or that the recording was not changed.
**What this does:** a hash-chained, ML-DSA-44 signed log of every sensor chunk and decision, written as the robot runs, optionally wrapping an MCAP writer.

Status: `vernot-evidence` 0.1.0 on PyPI. Simulation only (Webots and a simulated quadcopter); the ROS 2 attach helper is tested with a stand-in node. Not run on a real robot or vehicle.

```python
from vernot import Vernot, create_identity, public_record
from vernot_evidence import EvidenceRecorder, verify_evidence

me = create_identity()
rec = EvidenceRecorder(Vernot(me, [], format="binary"), "drive.jsonl", "car-17")
img = rec.sample("/camera/front", frame_bytes, t_ns=t)
pts = rec.sample("/lidar", sweep_bytes, t_ns=t)
rec.decision([img, pts], model={"name": "planner", "version": "4.2"}, plan=plan_bytes, command=cmd_bytes)
rec.close()
report = verify_evidence("drive.jsonl", [public_record(me)])
assert report.clean   # clean needs a verified closing checkpoint, not only "no tampering found"
```

Hashes are salted by default, so a shared log does not let anyone guess small values. Signing the commands sent to a robot (the operator signs, the robot refuses forged, edited, replayed or misaddressed ones) is a separate ROS 2 command gate, not covered here.

Guide: https://vernot.dev/blog/signed-sensor-and-decision-evidence-robots-self-driving.html
