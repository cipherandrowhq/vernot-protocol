# SPDX-License-Identifier: Apache-2.0
"""Runs on the robot: turns verified commands on /signed_cmd into /cmd_vel. Everything else is dropped."""
import json, time
import rclpy
from geometry_msgs.msg import TwistStamped
from rclpy.node import Node
from vernot import Vernot
from vernot_ros2 import VerifiedSubscription
from demo_keys import OPERATOR, PEERS, ROBOT


class Guard(Node):
    def __init__(self):
        super().__init__("epuck_guard")
        self.cmd = self.create_publisher(TwistStamped, "/cmd_vel", 10)  # the e-puck diff drive takes TwistStamped
        self.until, self.twist = 0.0, TwistStamped()
        VerifiedSubscription(self, "/signed_cmd", Vernot(ROBOT, PEERS), self.on_cmd,
                             allow_key_ids=[OPERATOR.key_id], on_reject=self.on_reject)
        self.create_timer(0.1, self.tick)

    def on_cmd(self, msg, result):
        c = json.loads(msg["content"])
        self.twist = TwistStamped(); self.twist.twist.linear.x = float(c["linear"]); self.twist.twist.angular.z = float(c["angular"])
        self.until = time.monotonic() + float(c["seconds"])
        self.get_logger().info(f"RUN {c} from {result.agent_id}")

    def on_reject(self, r):
        self.get_logger().warning(f"REFUSED {r.reason}")

    def tick(self):
        t = self.twist if time.monotonic() < self.until else TwistStamped()
        t.header.stamp = self.get_clock().now().to_msg()
        self.cmd.publish(t)


rclpy.init(); rclpy.spin(Guard())
