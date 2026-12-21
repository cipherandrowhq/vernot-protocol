# MAVLink flight log: a signed, tamper-evident record of every order and all telemetry

**Problem:** after an incident you need to show who ordered the take-off, what the drone reported just before, and that the log was not edited. A .tlog or ULog carries no proof.
**What this does:** a proxy between the ground station and the autopilot forwards every byte unchanged and writes a signed, hash-chained log of each order and all telemetry, with a normal `.tlog` beside it.

Status: SDK 0.6.0 (`vernot-mavlink`, `vernot-evidence`). Tested on the ArduPilot ArduCopter simulator only. Not tested on PX4 or a real aircraft. VERNOT does not make a flight safe; keep your own safety controller, geofence and stop logic.

```sh
pip install vernot-mavlink
vernot-mavlink record --ground udpin:127.0.0.1:14551 --vehicle tcp:127.0.0.1:5760 \
  --vehicle-id drone-1 --out flight --run "$CHALLENGE"
vernot-mavlink verify flight --peers keys.json --run "$CHALLENGE"   # exit 0 only for a complete, unedited flight
vernot-mavlink show   flight --peers keys.json
```

Point QGroundControl or Mission Planner at the proxy's port. To see the check fail, change one byte of `flight.jsonl` and run `verify` again. If recording fails, telemetry stays up and high-risk orders (arm, take-off, mission and parameter writes) are held; disarm, land and return-to-launch are never held by default.

Limits: the signing key is a file on the machine running the proxy. A signature proves who signed and that nothing changed since, not that the drone did what it was told.

Guide: https://vernot.dev/quickstart-drone.html · https://vernot.dev/drone-flight-log.html
