# vernot-mavlink

A signed flight log for MAVLink drones, tested in the ArduCopter and PX4 simulators. A proxy sits between the ground station and the vehicle, passes every
MAVLink byte through unchanged, and records what crossed into a tamper-evident [vernot-evidence](../vernot-evidence) log:
each order sent (arm, take off, change mode, upload a mission or geofence, set a parameter) and every telemetry message
the drone sent back. A standard `.tlog` of the same frames is written beside it, so QGroundControl and Mission Planner can open it.

Guide: [60-second drone flight log quickstart](https://vernot.dev/quickstart-drone.html) · [Signed flight log for MAVLink drones](https://vernot.dev/drone-flight-log.html)

## Try it

```sh
pip install vernot-mavlink
```

Runs as is, with no account, drone or network: it records, signs and checks.

```python
import os, tempfile
from pymavlink.dialects.v20 import ardupilotmega as mav
from vernot import Vernot, create_identity, public_record
from vernot_evidence import EvidenceRecorder
from vernot_mavlink import FlightRecorder, check_flight

d = tempfile.mkdtemp()
log, tlog = os.path.join(d, "flight.jsonl"), os.path.join(d, "flight.tlog")
agent = create_identity()
rec = EvidenceRecorder(Vernot(agent, [], format="binary"), log, "drone-1", run="challenge-1")
fl = FlightRecorder(rec, tlog, operator="Sam")

gcs = mav.MAVLink(None, srcSystem=255, srcComponent=190)                    # the ground station
arm = mav.MAVLink_command_long_message(1, 1, mav.MAV_CMD_COMPONENT_ARM_DISARM, 0, 1, 0, 0, 0, 0, 0, 0)
for u in fl.parse("up", bytes(arm.pack(gcs))):                              # one order, as the proxy would see it
    fl.record(u, 1_700_000_000_000_000_000)
fl.close()

report = check_flight(log, tlog, [public_record(agent, "drone-1", "ops")], salt=log + ".salt", run="challenge-1")
print(f"trail ok: {str(report.clean).lower()} ({report.status})")
```

```
ground station  <->  [ vernot-mavlink ]  <->  autopilot
                      flight.jsonl       signed evidence log (hash chain, ML-DSA-44 checkpoints, optional VERNOT Cloud stamps)
                      flight.tlog        the frames
                      flight.jsonl.salt  keep private, with the data
```

```
vernot-mavlink record --ground udpin:127.0.0.1:14551 --vehicle tcp:127.0.0.1:5760 --vehicle-id drone-1 --out flight --run "$CHALLENGE"
vernot-mavlink verify flight --peers keys.json --run "$CHALLENGE"     # exit 0 only for a complete, unedited flight
vernot-mavlink show   flight --peers keys.json                        # verify, then list orders and the drone's answers
```

`record` adds its public key to `keys.json` beside the flight. The check means nothing if the key comes from the person you
doubt, so give `keys.json` to whoever checks ahead of time, or compare the signer id that `record` prints.

Point the ground station at the proxy (here udp port 14551) instead of the drone. Links: `tcp:HOST:PORT` (connect),
`tcpin:` (listen), `udp:` (send to), `udpin:` (listen, first sender becomes the peer), `serial:PATH:BAUD` (needs pyserial).
Set `VERNOT_API_KEY` to stamp with VERNOT Cloud (blind: about 2.5 KB, no flight data); `--no-stamp` turns it off. `--run` is a
challenge you give the proxy so an old flight cannot be passed off as a new one; pass the same value to `verify`.

From Python:

```python
from vernot import Vernot, create_identity
from vernot_evidence import EvidenceRecorder
from vernot_mavlink import FlightRecorder, MavlinkProxy, check_flight

rec = EvidenceRecorder(Vernot(create_identity(), [], format="binary"), "flight.jsonl", "drone-1", run=challenge)
proxy = MavlinkProxy("udpin:127.0.0.1:14551", "tcp:127.0.0.1:5760", FlightRecorder(rec, "flight.tlog", operator="Sam")).start()
...
proxy.stop()
report = check_flight("flight.jsonl", "flight.tlog", [public_record], salt="flight.jsonl.salt", run=challenge)
assert report.clean
```

## What is recorded

- **Every frame, both ways, is a sample**: stream `/mavlink/up/<NAME>` (ground station to drone) or `/mavlink/down/<NAME>`, the time, the size
  and the salted SHA-256 of the whole raw frame. Bytes that are not a frame are forwarded unchanged and recorded as a gap.
- **Every order is also a decision**: the order's own sample plus the latest HEARTBEAT, GLOBAL_POSITION_INT, SYS_STATUS and GPS_RAW_INT
  samples it was sent against, a hash of the command, the sender's system/component id and the operator label. Orders are
  COMMAND_LONG/INT, SET_MODE, mission, geofence and parameter messages, FTP, serial control and a few more (`classify.ORDERS`).
- **Setpoint and stick streams** (SET_POSITION_TARGET_*, MANUAL_CONTROL, RC_CHANNELS_OVERRIDE ...) are samples, plus one decision when the
  stream starts after a quiet spell (2 s).
- **Routine requests** (message intervals, request message, protocol version, capabilities) are samples only. `routine=frozenset()` makes them decisions too.
- Order of events: while the recorder works, an order is recorded **before** it is forwarded (and its bytes flushed to the `.tlog`); telemetry is forwarded first and recorded after. Nothing is edited,
  dropped or reordered, and MAVLink 2 message signing still works through the proxy.
- **Noise on the link:** bytes that are no frame are passed on and counted. A noise byte that looks like the start of a frame holds up an order behind it for at most half a second.
- **What happens when recording fails (disk full, a parser error) is set per command.** Telemetry and the link stay up by default: the bytes
  are still forwarded, the log is `unfinished` or shows a gap, and `proxy.status()` says why. High-risk commands are held instead, so an
  order that could not be recorded never reaches the vehicle (`status()["held"]` counts them). The default hold list (`DEFAULT_HOLD`):
  arm (not disarm), take-off, mission, geofence and parameter writes, file transfer, serial control, log erase, and servo, relay, gripper,
  winch, actuator and engine commands, plus fence enable, set home and calibration. Never held by default: disarm, land, return-to-launch,
  mode changes, parachute and flight termination, so a failing recorder cannot stop a safety action.
  Change it with `MavlinkProxy(..., hold=HoldPolicy.of(messages=[...], commands=[...], arm_only=True))`, `--hold NAME` (repeatable, a message
  or command name) or `--no-hold`. `fail_closed=True` / `--fail-closed` holds everything except the ground station's HEARTBEAT, so the drone
  will usually hit its link-loss failsafe. Choose that on purpose.
- **A link that drops is opened again**, once a second until it is back (a USB radio unplugged, a simulator restarted). The outage is in the log, an order that could not
  be delivered is noted, and the flight is `incomplete`, because frames sent meanwhile are not in it. `--no-reconnect` ends the flight instead.
- **Several vehicles on one link:** an order names the telemetry of the vehicle it was sent to, and an order to all of them names everyone's.
- Links: reads use `select`, never a socket timeout, so a read in one direction cannot cut a send in the other short. A pump that hits an
  unexpected error counts it (`record_errors`, `last_error`) and carries on. A frame with a message id the dialect does not know is kept byte for byte as `UNKNOWN_<id>`; its CRC cannot be checked.

## Checked

`check_flight` runs `verify_evidence` and then re-hashes every frame in the `.tlog` against the signed samples: same bytes, same time,
nothing added, nothing missing. A salted log (the default) needs the salt file to compare bytes. `report.clean` needs a closing checkpoint.

| `report.status` | Meaning |
|---|---|
| `complete` | Signed to the end, and the `.tlog` matches frame for frame |
| `incomplete` | The same, but frames may be missing: a link dropped, a frame could not be recorded, or one was cut in two. `evidence.loss_unknown` says which |
| `unfinished` | The recording stopped at once, as in a power cut. Everything up to the last signed checkpoint can be shown, and `show` lists its orders. A half-written frame at the end of the `.tlog`, or frames no signature had reached, are counted in `frames_unsigned`, left out of `show` and not called tampering. A signed frame that is missing or changed is `invalid` here too |
| `invalid` | Something was changed, removed, added or reordered |

A recorder clock that was set back in flight (GPS time arriving) is listed in `evidence.clock_steps` and is not tampering.

## Tests and numbers

- `PYTHONPATH=../vernot-py:../vernot-evidence python -m pytest tests` (from this folder): 53 tests, including the proxy over TCP and UDP, MAVLink 1 and 2, junk bytes, failure modes, tampering and the command line.
- `python sitl/run_sitl.py`: flies ArduPilot ArduCopter SITL through the proxy, headless, about 20 s; 13 checks including seven kinds of tampering. Fetches the SITL binary once from firmware.ardupilot.org. `sitl/last-report.json` and `sitl/last-timeline.txt` are the last result.
- `python bench/bench.py`: on one cloud core, about 20 to 30 microseconds of CPU per frame including parsing (2 to 3% of a core at 1,050 frames/s), about 0.5 ms added to an order's round trip on loopback, a log of about 186 KB/s and a `.tlog` of about 39 KB/s.

## Limits

Proves what crossed the proxy is unchanged since it was recorded. Does not prove the drone obeyed, that its sensors were right, or who was at
the keyboard: the log carries the MAVLink system id, the link and an operator label you set. Sees only its own link (a second ground
station, an RC transmitter, a companion computer wired to the autopilot and the flight controller's onboard log are outside it), and not telemetry lost
on the radio before the proxy. The log and `.tlog` hold positions and commands in the clear (only the log's hashes are salted): keep them as flight data.
A signing key held in software on the proxy machine can be read by whoever controls it. MAVLink has no login: bind `udpin:`/`tcpin:` to the
interface the ground station uses (not 0.0.0.0) and use MAVLink 2 message signing if the network is shared. A `udpin:` link ignores other senders while its peer
is active and lets a new one take over after 10 s of silence.

Tested in the ArduCopter and PX4 (SIH) simulators. Not tested on a real drone or radio, or against live VERNOT Cloud.
A message id the dialect does not know has no checksum to check. Such a frame is kept as `UNKNOWN_n`, unless a known frame with a good
checksum starts inside it: the outer start is then taken as noise, and the inner frame is recorded.
A tamper-evident record, not a certified flight recorder.
