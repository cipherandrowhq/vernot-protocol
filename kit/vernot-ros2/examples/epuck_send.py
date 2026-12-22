# SPDX-License-Identifier: Apache-2.0
"""The operator's signed commands, then four attacks. Prints where the robot is after each."""
import json, sys, time
import rclpy
from nav_msgs.msg import Odometry
from rclpy.node import Node
from std_msgs.msg import String
from vernot import Vernot, create_identity
from vernot_ros2 import SignedPublisher
from demo_keys import INTRUDER, OPERATOR

rclpy.init()
node = Node("operator_console")
pos = {}
node.create_subscription(Odometry, "/odom", lambda m: pos.update(x=m.pose.pose.position.x, y=m.pose.pose.position.y), 10)
raw = node.create_publisher(String, "/signed_cmd", 10)
pub = lambda who: SignedPublisher(node, "/signed_cmd", Vernot(who, []))
cmd = lambda lin, ang, s: json.dumps({"linear": lin, "angular": ang, "seconds": s})

def wait(s):
    end = time.monotonic() + s
    while time.monotonic() < end: rclpy.spin_once(node, timeout_sec=0.05)

def step(label, fn, s):
    before = dict(pos); fn(); wait(s)
    moved = ((pos.get("x", 0) - before.get("x", 0)) ** 2 + (pos.get("y", 0) - before.get("y", 0)) ** 2) ** 0.5
    print(f"{time.time():.1f} {label:<42} moved {moved * 100:5.1f} cm", flush=True)

op, intruder, stranger = pub(OPERATOR), pub(INTRUDER), pub(create_identity())
wait(3)  # let discovery finish before the first command
sent = {}
step("operator: forward (signed)", lambda: sent.update(env=op.publish("task_request", cmd(0.1, 0.0, 3))), 4)
step("replay of that command", lambda: raw.publish(String(data=json.dumps(sent["env"]))), 4)
step("intruder key: spin (not allowed)", lambda: intruder.publish("task_request", cmd(0.0, 3.0, 3)), 4)
step("unknown key: forward", lambda: stranger.publish("task_request", cmd(0.1, 0.0, 3)), 4)
def altered():
    from vernot import BROADCAST, fresh_id
    from vernot_ros2.topic import _now_iso
    e = Vernot(OPERATOR, []).sign({"id": fresh_id(), "type": "task_request", "content": cmd(0.1, 0.0, 3), "confidence": None,
                                   "metadata": {}, "timestamp": _now_iso()}, BROADCAST)
    w = bytearray(e["wire"].encode()); i = len(w) // 2; w[i] = ord("A") if w[i] != ord("A") else ord("B")
    raw.publish(String(data=json.dumps({**e, "wire": w.decode()})))
step("altered in transit", altered, 4)
step("operator: turn left (signed)", lambda: op.publish("task_request", cmd(0.05, 1.5, 3)), 4)
