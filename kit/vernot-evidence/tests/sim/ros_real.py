# SPDX-License-Identifier: Apache-2.0
"""The ROS 2 adapter on a real ROS 2 (not run by pytest). Source ROS first, then for each middleware:

    RMW_IMPLEMENTATION=rmw_fastrtps_cpp   python tests/sim/ros_real.py
    RMW_IMPLEMENTATION=rmw_cyclonedds_cpp python tests/sim/ros_real.py

One rule is checked in every case: a recording is only "complete" when every message sent is in it."""
import os
import sys
import tempfile
import threading
import time

import rclpy
from rclpy.executors import SingleThreadedExecutor
from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy, qos_profile_sensor_data
from std_msgs.msg import ByteMultiArray, String

from vernot import Vernot, create_identity, public_record
from vernot_evidence import EvidenceRecorder, verify_evidence
from vernot_evidence.ros2 import attach

FAST = "fastrtps" in rclpy.get_rmw_implementation_identifier()
LATCHED = QoSProfile(depth=1, durability=DurabilityPolicy.TRANSIENT_LOCAL, reliability=ReliabilityPolicy.RELIABLE)
bad = []


class Case:
    def __init__(self, name, topic, *, qos=None, make=None, start=lambda c: None):
        self.name, self.topic, self.sent = name, topic, 0
        self.robot, self.node = rclpy.create_node("robot"), rclpy.create_node("recorder")
        self.pubs = [self.robot.create_publisher(String, topic, make)] if make is not None else []
        start(self)
        me = create_identity()
        self.path, self.peers = os.path.join(tempfile.mkdtemp(), "r.jsonl"), [public_record(me, "r1", "o")]
        self.rec = EvidenceRecorder(Vernot(me, [], format="binary"), self.path, "r1")
        self.subs = attach(self.node, self.rec, [(topic, String)], wait_s=1.0, **({"qos": qos} if qos is not None else {}))
        self.x = SingleThreadedExecutor()
        self.x.add_node(self.node)

    def pub(self, n, who=0, every=0.0):
        for _ in range(n):
            self.pubs[who].publish(String(data="x"))
            self.sent += 1
            time.sleep(every)

    def spin(self, s=0.4):
        end = time.monotonic() + s
        while time.monotonic() < end:
            self.x.spin_once(timeout_sec=0.02)

    def done(self, fast, other=None):
        """fast / other: the status wanted on Fast DDS and on a middleware with no sequence numbers."""
        self.rec.close()
        rep = verify_evidence(self.path, self.peers)
        got = sum(1 for _ in rep.samples)
        want = fast if FAST else other or "incomplete"
        ok = rep.intact and rep.status in ((want,) if want else ("complete", "started_late", "incomplete")) and not (rep.status == "complete" and got != self.sent)
        print(f"{'ok ' if ok else 'BAD'} {self.name}: sent {self.sent}, recorded {got}, lost {rep.lost}, {rep.status} {rep.loss_unknown or ''} {rep.problems or ''}")
        if not ok:
            bad.append(self.name)
        self.x.shutdown()
        self.node.destroy_node()
        self.robot.destroy_node()
        return rep


def main():
    rclpy.init()
    c = Case("steady", "/a", make=10)
    for _ in range(10):
        c.pub(5)
        c.spin(0.05)
    c.done("complete")

    c = Case("burst of 300 into a queue of 10, then stop after 24", "/b", make=1000, qos=10)
    c.pub(14)
    c.spin(0.2)
    c.pub(286)
    time.sleep(0.3)
    c.done("incomplete")

    c = Case("burst of 300 before the first spin", "/c", make=1000, qos=10)
    c.pub(300)
    time.sleep(0.3)
    c.spin()
    c.done("incomplete")

    c = Case("best-effort sensor, default QoS", "/d", make=qos_profile_sensor_data)
    c.pub(50, every=0.002)
    c.spin()
    c.done("complete")

    c = Case("best-effort sensor, reliable QoS asked for", "/e", make=qos_profile_sensor_data, qos=10)
    c.pub(50, every=0.002)
    c.spin()
    c.done("incomplete")

    def latch(c):
        c.pub(3)
        c.sent = 1  # a latched topic of depth 1 holds the newest only
    c = Case("latched before attach", "/f", make=LATCHED, start=latch)
    c.spin()
    c.done("complete")

    c = Case("mistyped topic", "/g_typo")
    c.spin()
    c.done("incomplete")

    c = Case("two publishers", "/h", make=10, start=lambda c: c.pubs.append(c.robot.create_publisher(String, "/h", 10)))
    for _ in range(5):
        c.pub(1, 0)
        c.pub(1, 1)
        c.spin(0.05)
    c.done("incomplete")

    c = Case("publisher restarts", "/i", make=10)
    c.pub(5)
    c.spin()
    c.robot.destroy_publisher(c.pubs[0])
    time.sleep(0.3)
    c.pubs = [c.robot.create_publisher(String, "/i", 10)]
    c.pub(8, every=0.01)
    c.spin()
    c.done("incomplete")

    c = Case("publisher starts after the recorder", "/j")
    c.pubs = [c.robot.create_publisher(String, "/j", 10)]
    c.pub(20, every=0.02)
    c.spin()
    c.done(None)  # whether its first messages arrive depends on how fast it is found

    # A publisher that has been running for a while: joined in the middle. The first messages could have been lost.
    stop = threading.Event()

    def running(c):
        def loop():
            while not stop.is_set():
                c.pubs[0].publish(String(data="x"))
                time.sleep(0.01)
        threading.Thread(target=loop, daemon=True).start()
        time.sleep(0.5)
    c = Case("joined a running publisher", "/k", make=10, start=running)
    c.spin(1.0)
    stop.set()
    time.sleep(0.1)
    c.spin(0.2)
    c.rec.close()
    c.sent = sum(1 for _ in verify_evidence(c.path, c.peers).samples)
    c.done("started_late")

    me = create_identity()
    path = os.path.join(tempfile.mkdtemp(), "big.jsonl")
    a, b = rclpy.create_node("cam"), rclpy.create_node("rec_big")
    p = a.create_publisher(ByteMultiArray, "/image", qos_profile_sensor_data)
    rec = EvidenceRecorder(Vernot(me, [], format="binary"), path, "r1")
    attach(b, rec, [("/image", ByteMultiArray)])
    msg = ByteMultiArray(data=[b"\0"] * (1 << 20))
    for _ in range(30):
        p.publish(msg)
        rclpy.spin_once(b, timeout_sec=0.01)
    rec.close()
    rep = verify_evidence(path, [public_record(me, "r1", "o")])
    ok = rep.status in ("incomplete", "started_late") or len(rep.samples) == 30
    print(f"{'ok ' if ok else 'BAD'} large images: sent 30, recorded {len(rep.samples)}, lost {rep.lost}, {rep.status} {rep.loss_unknown or ''}")
    if not ok:
        bad.append("large images")
    rclpy.shutdown()
    print("all ok" if not bad else f"failed: {bad}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
