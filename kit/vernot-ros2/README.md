# vernot_ros2

Signed ROS 2 topics. The fleet operator signs each command with its ML-DSA-44 key. The robot runs
only commands that verify, come from a key allowed on that topic, haven't been seen before and
aren't stale. Everything else is dropped and logged.

Guide: [Try to hijack a robot fleet (live lab)](https://vernot.dev/robots.html) · [Robots, drones and field systems](https://vernot.dev/field-systems.html)

```python
import rclpy
from rclpy.node import Node
from vernot import Vernot, create_identity, public_record
from vernot_ros2 import VerifiedSubscription

class Arm(Node):
    def __init__(self, me, operator_record):
        super().__init__("arm7")
        self.cmds = VerifiedSubscription(self, "/arm7/cmd", Vernot(me, [operator_record]), self.on_cmd,
                                         allow_key_ids=[operator_record.key_id])

    def on_cmd(self, msg, result):
        self.get_logger().info(f"{result.agent_id}: {msg['content']}")
```

## Install (ROS 2 Jazzy on Ubuntu 24.04)

Ubuntu's Python refuses a plain `pip install`, and forcing it breaks on the system's `cryptography`. Use a virtual
environment that can still see ROS:

```sh
source /opt/ros/jazzy/setup.bash
python3 -m venv --system-site-packages ~/vernot-venv && source ~/vernot-venv/bin/activate
pip install vernot
cd <your workspace> && python -m colcon build --packages-select vernot_ros2 && source install/setup.bash
```

Clone or copy `kit/vernot-ros2` into your workspace's `src/` first.

Build your own packages that use VERNOT the same way: `python -m colcon build`, with the environment active. Plain
`colcon build` writes the system Python into each node, and `ros2 run` then fails with `No module named 'vernot'`.

## Use

On the operator side: `SignedPublisher(node, "/arm7/cmd", Vernot(operator, [])).publish("task_request", "pause at dock 3")`.

- Pass `trail=Trail(robot_vernot)` to `VerifiedSubscription` and the robot keeps its own signed log: each command it ran
  and each message it refused (with the reason). Seal it and anyone can check what the robot was told and what it did.
  Tested without ROS (`test/test_topic.py`); not run on the Webots demo.
- The signed envelope travels as JSON in `std_msgs/String`. Each message is about 3.5 KB.
- Use it for commands, events and handoffs, not for motor control loops. SROS2 (DDS Security) protects
  the transport. This package proves who wrote each message, and that proof still holds after the message is logged.
- Keep each robot's secret key wherever the owner provisions it. The signer interface for hardware-held keys is
  on the later list.
- Status: tested in simulation, not on a real robot. Tested two ways: with a stand-in node (`test/test_topic.py`), and on ROS 2 Jazzy driving an
  e-puck in the Webots simulator (below). Needs the `vernot` Python package (`kit/vernot-py`).

## Webots demo (ROS 2 Jazzy, Webots R2025a, e-puck)

`examples/epuck_guard.py` runs on the robot: it turns verified commands on `/signed_cmd` into `/cmd_vel`.
`examples/epuck_send.py` is the operator: one signed command, then four attacks, then another signed command.

```sh
ros2 launch webots_ros2_epuck robot_launch.py          # Webots + the e-puck driver
python3 examples/epuck_guard.py &                       # PYTHONPATH: this package, kit/vernot-py, examples/
python3 examples/epuck_send.py
```

Result (`demo/run-output.txt`): the signed forward command moved the robot 30 cm; the replay, a fleet key not
allowed on this robot, an unknown key and a command altered in transit each moved it 0 cm and were logged as
`replay`, `sender_not_allowed`, `key_unknown` and `bad_signature`; the next signed command turned it.

- `demo/vernot-epuck-demo.mp4`: a 27 second clip of a run with on screen labels (same outcome).
- `demo/web/`: the run exported as a Webots web animation (interactive 3D with a timeline). Serve the folder over
  HTTP; it loads the Webots viewer from cyberbotics.com.
- Demo keys come from fixed seeds (`examples/demo_keys.py`). Never do that outside a demo.
