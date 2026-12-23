# vernot-evidence

Signed evidence logs for robots and self-driving vehicles: a hash-chained record of every sensor chunk and every
decision, signed with ML-DSA-44 at capture time and stamped now and then by VERNOT Cloud.

Guide: [Signed sensor and decision evidence for robots and self-driving vehicles](https://vernot.dev/blog/signed-sensor-and-decision-evidence-robots-self-driving.html)

## Try it

```sh
pip install vernot-evidence
```

Runs as is, with no account, drone or network: it records, signs and checks.

```python
import os, tempfile
from vernot import Vernot, create_identity, public_record
from vernot_evidence import EvidenceRecorder, verify_evidence

d = tempfile.mkdtemp()
log = os.path.join(d, "drive.jsonl")
agent = create_identity()
rec = EvidenceRecorder(Vernot(agent, [], format="binary"), log, "car-17", run="challenge-1")
cam = rec.sample("/camera/front", b"frame-1", t_ns=1_000_000_000)
lidar = rec.sample("/lidar", b"sweep-1", t_ns=1_000_000_000)
rec.decision([cam, lidar], model={"name": "planner", "version": "4.2"}, plan=b"slow down", command=b"brake 0.4")
rec.close()

report = verify_evidence(log, [public_record(agent, "car-17", "ops")], run="challenge-1")
print(f"trail ok: {str(report.clean).lower()} ({report.status})")
```

```python
from vernot import Vernot, create_identity
from vernot_evidence import EvidenceRecorder, verify_evidence

rec = EvidenceRecorder(Vernot(create_identity(), [], format="binary"), "drive.jsonl", "car-17")  # stamper=... for Cloud
img = rec.sample("/camera/front", frame_bytes, t_ns=t)
pts = rec.sample("/lidar", sweep_bytes, t_ns=t)
rec.decision([img, pts], model={"name": "planner", "version": "4.2"}, plan=plan_bytes, command=cmd_bytes)
rec.close()
report = verify_evidence("drive.jsonl", [public_record], run=expected_run)   # add data=lambda stream, seq: bytes and salt="drive.jsonl.salt" to re-hash the chunks
assert report.clean   # signed to the end, nothing changed, and no message known or suspected to be missing
```

- `vernot_evidence.mcap_io.EvidenceMcapWriter` wraps an `mcap` writer; `check_mcap(path, report)` checks a file holds exactly the signed messages.
- `vernot_evidence.ros2.attach(node, rec, [(topic, type)])` records raw serialized messages from ROS 2 topics; see [ROS 2](#ros-2).
- Log: JSON Lines. Samples, decisions, checkpoints, stamp results. Times are nanoseconds as strings. Chain and checkpoint format: `vernot_evidence/core.py`.
- Read `report.status`: `complete` (closed, nothing wrong, nothing missing), `incomplete` (closed and nothing changed, but messages were lost, or a loss could not be ruled out: see `lost_by_stream` and `loss_unknown`), `started_late` (nothing missing from the first recorded message on, but some streams were already being sent before it: see `started_late`), `unfinished` (crash, cut tail or still open: never clean) or `invalid` (tamper or damage; `bad_from`/`bad_to` and `bad_lines` locate the first break).
- Pin who and which drive: `peers` are the only keys trusted; pass `run=` (a challenge you gave the vehicle as `EvidenceRecorder(..., run=...)`) so an old log cannot be passed off as new.
- **Salted by default.** Hashes are SHA-256(salt || data), so tiny values (a brake flag, a stuck reading) cannot be guessed from a shared log. The salt is not in the log. It is a random 16-byte value written to a sidecar file `<log>.salt` (hex, mode 0600, created before the log) and also returned as `recorder.salt`. Keep it private, with the data it protects; do not share it with the log. Pass `salt=<bytes or the .salt path>` to `verify_evidence(..., data=...)` and `check_mcap(..., salt=)` to re-check data. Chain and signature checks, blind stamps and `report.clean` never need it, so losing the salt only loses data re-checks (a salted log checked with `data=` and no salt reports that it cannot re-check). `salt=False` opts out (plain SHA-256, guessable for tiny values, no sidecar); `salt=b"..."` brings your own; `salt_path=` moves the sidecar, `salt_path=False` writes none. The MCAP wrapper and ROS 2 adapter follow the recorder, so they are salted too. The blind stamp carries no record hashes and no salt.
- A write failure (disk full) stops the recorder and `close()` raises; the log is then `unfinished`. `recorder.status()` shows failures. `rec.gap(stream, n)` records lost messages, and `rec.loss_unknown(stream, reason)` says they may be missing and you cannot tell. Either one makes the log `incomplete`.
- A clock that is set back (no battery clock, then GPS or network time) is written into the log and listed in `report.clock_steps`. It is not treated as tampering. A time that goes back with no such record is.
- `verify_evidence(..., keep_samples=False)` streams a log of any size in bounded memory (1.8 M records, 281 MB: 41 MB peak). Log lines must be exactly the canonical bytes; anything else is reported.
- Defaults: checkpoint every 1 s or 5,000 records, one stamp per 30 s plus one at close. Stamps are blind.
- `python bench/bench.py` measures speed and size; `python bench/bench_redteam.py all` adds CPU per vehicle, RSS, MCAP wrapper overhead and a one-hour verify. Tests: `PYTHONPATH=../vernot-py:. python -m pytest tests` (run from this folder; `tests/test_adversarial.py` is the red-team suite, `tests/sim/` its simulators).

## LeRobot, Isaac Lab, Viam, Formant and DJI

Adapters for five more robot platforms: see [PLATFORMS.md](https://github.com/cipherandrowhq/vernot-protocol/blob/main/kit/vernot-evidence/PLATFORMS.md) for how to add each, what it was tested against and what it cannot see.

## ROS 2

ROS 2 Jazzy uses the system Python, and `pip install` outside a virtual environment is refused there. Make one that can see ROS:

```sh
source /opt/ros/jazzy/setup.bash
python3 -m venv --system-site-packages ~/vernot-venv && . ~/vernot-venv/bin/activate
pip install vernot-evidence
```

Build your own packages with `python -m colcon build` in that environment. Plain `colcon build` writes the system Python into
each node, and `ros2 run` then fails with `No module named 'vernot_evidence'`.

```python
subs = attach(node, rec, [("/camera/front", Image), ("/imu", Imu)])   # from vernot_evidence.ros2 import attach
rclpy.spin(node)
rec.close()                                                            # before node.destroy_node() and rclpy.shutdown()
```

- **A recording that lost messages is never `complete`.** Each message carries its publisher's sequence number, so a jump becomes a gap with the count. `close()` first reads what still waits in the queue, which also shows what a full queue threw away.
- **Where a loss cannot be seen, the log says so**, per topic, in `report.loss_unknown`:

  | Reason | What it means |
  |---|---|
  | `no_sequence_numbers` | Cyclone DDS sends none, so every topic recorded over it says this. Use Fast DDS if you need to show nothing was lost. |
  | `several_publishers` | More than one publisher on the topic. rclpy does not say which one sent a message. |
  | `publisher_restarted` | What the old one sent last, or the new one sent first, is not known. |
  | `queue_full_at_start` | The queue was full when it was first read, so messages before the first one may have been lost. |
  | `no_messages`, `no_publisher` | Nothing arrived. Check the topic name. |
  | `qos_incompatible` | You passed a `qos=` that a publisher cannot serve. |
  | `queue_not_read` | The node was destroyed before `rec.close()`. |

- **Most sensors read `started_late`, and that is normal.** The sensor was already running, or published before the recorder had
  found it, so its first messages are not in the log. Nothing is missing after that: `report.started_late` gives the time each
  topic's recording begins. For `complete`, the publisher must wait until the recorder is connected before it sends anything.
  `report.clean` is only true for `complete`, so check a robot recording with `report.status in ("complete", "started_late")`.
- **QoS is matched to each topic's publishers** unless you pass `qos=`, so best-effort sensors and latched topics (`/map`, `/tf_static`) are recorded. `attach` waits up to `wait_s=2.0` seconds for publishers to be found.
- Not covered: a message the network loses after the last one received, unless the middleware reports it. On a latched topic the publisher's machine and the recorder's must agree on the time.
- `tests/sim/ros_real.py` runs these cases on a real ROS 2, for either middleware.

Proves the recorded data and decision log are unchanged since capture. Does not prove the sensors were right, and does
not explain a model's reasoning beyond what a decision record names. Records after the last signed checkpoint are
reported as `unsigned_tail`. Check limits: `check_mcap` does not check MCAP chunk-index offsets, message indexes or the header profile string. Run on real ROS 2 Jazzy on one computer, with Fast DDS and Cyclone DDS. The platform adapters ran against each platform's own software in simulation, except Formant (a stand-in agent) and DJI (documented messages only). Not run on a robot or vehicle, not run against live Cloud.
