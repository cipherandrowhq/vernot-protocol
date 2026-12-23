# The platform adapters against the real software

Each script starts what it needs on this machine, checks the result and exits 1 if anything is not as expected.
None of them has run on a physical robot or drone.

| Script | Runs against | Not covered |
|---|---|---|
| `run_lerobot.py` | LeRobot's own `lerobot-record`, with its simulated PushT robot; `--policy` also runs a published ACT policy with `lerobot-rollout` | A physical arm, real motors and cameras |
| `run_isaac.py` | Isaac Lab with the Newton physics engine on a CPU | Isaac Sim and Isaac ROS, which need an NVIDIA RTX card |
| `run_viam.py` | `viam-server` with its fake parts, the Python SDK and a module it starts | Viam's cloud, physical parts |
| `run_formant.py` | Formant's Agent SDK | The real agent, which needs a Formant account. A stand-in built from Formant's protocol files answers instead |
| `run_dji.py` | A Mosquitto broker, with the messages in DJI's Cloud API documents if you pass `--docs` | A DJI drone, dock or controller |

```sh
pip install 'lerobot[dataset,core_scripts]' gym-pusht pyarrow mcap && python run_lerobot.py
pip install isaaclab newton mcap                             && python run_isaac.py
pip install viam-sdk mcap                                    && python run_viam.py /path/to/viam-server
pip install formant mcap                                     && python run_formant.py
pip install paho-mqtt mcap                                   && python run_dji.py --docs /path/to/Cloud-API-Doc
```

Use a separate environment for each: their dependencies disagree. Last run 22 December 2026 with LeRobot 0.7.1,
Isaac Lab 3.0.0 with Newton 1.6.1, viam-sdk 0.86.1 with the stable viam-server, formant 1.378.0 and Mosquitto 2.0.18.
