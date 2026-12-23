# LeRobot, Isaac Lab, Viam, Formant and DJI

Each adapter writes to the same signed log as the rest of this package. Your robot keeps running if recording fails: the
problem is counted, and the log reads `incomplete` or `unfinished`, never `complete`.

| Platform | What you add | Tested against (22 December 2026) |
|---|---|---|
| Hugging Face LeRobot | `vernot-lerobot` in front of the LeRobot command | LeRobot 0.7.1's own record and rollout tools, with simulated robots and a published ACT policy |
| NVIDIA Isaac Lab | `EvidenceEnv(env, rec)` | Isaac Lab 3.0.0 with the Newton engine, on a CPU. Not Isaac Sim |
| Viam | `ViamRecorder(rec).attach(part)`, or a module in the machine's configuration | `viam-server` with its fake parts, viam-sdk 0.86.1 |
| Formant | `attach(client, rec)` | Agent SDK 1.378.0 against a stand-in agent. Not the real agent |
| DJI Cloud API | `vernot-dji record --broker HOST` | The 552 message samples in DJI's documents, through a Mosquitto broker. Not a DJI drone |

Nothing here has run on a physical robot or drone. The scripts are in [`tests/platforms`](tests/platforms).

## Keeping the data as well as its signature

The log holds hashes. To re-check the data later you need the data, so pass `keep="run.mcap"` (any adapter; needs
`pip install 'vernot-evidence[mcap]'`) and check the file with `check_mcap("run.mcap", report, "run.jsonl.salt")`.
To sign files another tool wrote, use `seal_files(rec, folder)` before `rec.close()` and `check_files(folder, report, salt)` later.
The recording's own files are left out if they sit in that folder, and the log names every file left out.

## LeRobot

```sh
vernot-lerobot record --vernot.log=run.jsonl --robot.type=so101_follower --teleop.type=so101_leader --dataset.repo_id=me/cups ...
vernot-lerobot verify run.jsonl --peers keys.json --dataset ~/.cache/huggingface/lerobot/me/cups
```

`record`, `rollout`, `teleoperate` and `replay` take LeRobot's own options, plus `--vernot.log`, `--vernot.key`, `--vernot.name`,
`--vernot.run` and `--vernot.keep`. Each observation, action and what the driver says it sent is signed as it happens. When the tool
ends, every dataset file is signed too. For a policy, each decision names it and carries the SHA-256 of its weights.

`verify` compares the dataset with the log row by row: an edited value, two swapped rows or pictures, or a row removed from inside an
episode is reported with its episode and frame.

- Video is compressed after capture, so its pixels cannot be compared with what the camera gave. The video file is signed as LeRobot wrote it.
- Rows cut from the start or end of an episode, and whole episodes removed, show in the file check, not in the row check.
- The row check does not fit datasets whose values a LeRobot processor changed, or recorded with action interpolation.
- For a dataset recorded in several sessions, give each log its own episodes: `--episodes 10-19`.
- LeRobot changes files if you edit, merge or resume a dataset. Sign it again afterwards, or check the older copy.
- A decision names the last observation read. A policy that plans several steps ahead may have used an earlier one.

In your own code: `from vernot_evidence.lerobot import attach`, then `attach(robot, rec, model={"name": "act"})`.

## Isaac Lab

```python
from vernot_evidence.isaac import EvidenceEnv
env = EvidenceEnv(gym.make("Isaac-Cartpole-Direct", cfg=cfg), rec, model={"name": "cartpole-ppo", "version": "12"})
```

It works on any Gymnasium environment. Of many parallel copies it records copy 0; choose others with `env_ids=[0, 3]`. The first record
says how many copies there were and which are in the log. Two copies added about 1 ms a step on a CPU.

For a robot running Isaac ROS, or Isaac Sim publishing ROS 2 topics, use the [ROS 2 adapter](README.md#ros-2). That pairing has not been tested.

## Viam

```python
from vernot_evidence.viam import ViamRecorder
signer = ViamRecorder(rec, operator="warehouse-3")
signer.attach(base); signer.attach(lidar)
```

Only calls made through those objects are seen. To sign a sensor for every caller, run the module on the machine and wrap the sensor:

```json
{
  "modules": [{"type": "local", "name": "vernot", "executable_path": "/opt/vernot/module.sh"}],
  "components": [{
    "name": "lidar-signed", "api": "rdk:component:sensor", "model": "vernot:evidence:sensor",
    "attributes": {"sensor": "lidar", "log_dir": "/var/lib/vernot", "machine": "cart-7", "keep": true}
  }]
}
```

`module.sh` is two lines: `#!/bin/sh` and `exec /opt/vernot/venv/bin/python -m vernot_evidence.viam "$@"`. Each start writes a new log.
`check_capture(folder, [(report, salt), ...])` compares the data manager's `.capture` files with the logs.

- Readings from the last second before a crash may be in Viam's files and not in the log. They are reported.
- Calls that stream (`stream_ticks`, `get_audio`) are noted, what flows through them is not, and the log says `stream_not_recorded`.
- Input controller events are recorded as your callback gets them. They carry no counter, so a lost one cannot be seen, and the log says so.
- The module covers sensors. It is not in Viam's registry.

## Formant

```python
from formant.sdk.agent.v1 import Client
from vernot_evidence.formant import attach
client = Client()
attach(client, rec, operator="ops@example")      # before registering callbacks
```

Signs what this program posts and the commands and teleop messages it receives. Data another program sends to the agent is not seen.
A picture or file posted by its path has its contents signed too. One on the web, or over 256 MB, does not, and the log then says
`linked_file_not_recorded`. A datapoint the agent refused is recorded as refused, even when the SDK is set to ignore that. If the command stream drops, or a callback
raises (the SDK then stops reading commands without saying so), the log reads `incomplete`.

## DJI

```sh
pip install 'vernot-evidence[dji]'
vernot-dji record --broker 10.0.0.5:1883 --sn DOCK_SERIAL --sn DRONE_SERIAL --out flight
vernot-dji seal DJIFlightRecord_2026-12-22.txt --out landed
vernot-dji verify flight --peers keys.json
```

DJI's drones are closed, so nothing here runs on one. If you use DJI's Cloud API (DJI Dock, or Pilot 2 with your own server), this joins your
MQTT broker as a listener and signs telemetry, state, each order from the cloud side and the answer. It never publishes.

- **It never reads `complete`.** DJI's messages carry no counter, so a lost one cannot be seen, and the log says `no_sequence_numbers`.
  Losses that do show are recorded: an answer to an order that never arrived, a jump in the joystick sequence, a dropped connection, silence.
- Orders given on the pilot's sticks do not pass through the broker.
- Messages that hold a password, token or signed link, or cannot be read as JSON, are signed but not written to the payload file. Treat that file as private all the same.
- A slow listener makes a broker drop messages. On Mosquitto, raise `max_queued_messages` for a busy fleet.
- Closing the recording removes its session from the broker. After a crash the session stays until the broker expires it: on Mosquitto, set `persistent_client_expiration`.
- `seal` signs a flight record from the moment you copied it. It says nothing about what happened to the file before.
- In the United States, new DJI models have been barred from FCC equipment authorization since 22 December 2025. Models authorized before that can still be used. Check the rules for your work before buying.
