# SPDX-License-Identifier: Apache-2.0
"""Runs without ROS: a fake node stands in for rclpy and loops a topic back to its subscribers."""
import json

from vernot import BROADCAST, Vernot, create_identity, public_record
from vernot_ros2 import SignedPublisher, VerifiedSubscription


class Msg:
    def __init__(self):
        self.data = ""


class Bus:
    def __init__(self):
        self.subs, self.sent = {}, []

    def node(self):
        bus = self

        class Node:
            def create_publisher(self, _t, topic, _q):
                class P:
                    def publish(_, m):
                        bus.sent.append(m.data)
                        bus.deliver(topic, m.data)
                return P()

            def create_subscription(self, _t, topic, cb, _q):
                bus.subs.setdefault(topic, []).append(cb)
                return object()

            def get_logger(self):
                class L:
                    def warning(_, s): pass
                return L()
        return Node()

    def deliver(self, topic, data):
        m = Msg(); m.data = data
        for cb in self.subs.get(topic, []):
            cb(m)


def fleet():
    operator, outsider, robot = create_identity(), create_identity(), create_identity()
    peers = [public_record(operator, "fleet-operator", "acme"), public_record(outsider, "intruder", "acme")]
    bus, got, rejected = Bus(), [], []
    VerifiedSubscription(bus.node(), "/arm7/cmd", Vernot(robot, peers), lambda m, r: got.append((m["content"], r.agent_id)),
                         allow_key_ids=[operator.key_id], on_reject=rejected.append, msg_type=Msg)
    pub = lambda who: SignedPublisher(bus.node(), "/arm7/cmd", Vernot(who, []), msg_type=Msg)
    return bus, got, rejected, pub, operator, outsider


def test_operator_command_is_delivered():
    bus, got, rejected, pub, operator, _ = fleet()
    pub(operator).publish("task_request", "pause at dock 3")
    assert got == [("pause at dock 3", "fleet-operator")] and rejected == []


def test_spoofed_altered_replayed_and_wrong_sender_are_refused():
    bus, got, rejected, pub, operator, outsider = fleet()
    env = pub(operator).publish("task_request", "pause at dock 3")
    bus.deliver("/arm7/cmd", bus.sent[-1])                                    # replay
    altered = json.loads(bus.sent[-1]); altered["wire"] = altered["wire"][:-8] + ("A" * 8 if altered["wire"][-8:] != "A" * 8 else "B" * 8)
    bus.deliver("/arm7/cmd", json.dumps(altered))                             # altered on the wire
    pub(outsider).publish("task_request", "open the gate")                    # valid key, not allowed on this topic
    stranger = create_identity()
    pub(stranger).publish("task_request", "open the gate")                    # unknown key
    bus.deliver("/arm7/cmd", "not json")
    assert got == [("pause at dock 3", "fleet-operator")]
    reasons = [r.reason for r in rejected]
    assert reasons[0] == "replay"
    assert reasons[1] in ("bad_signature", "bad_envelope")
    assert reasons[2:] == ["sender_not_allowed", "key_unknown", "bad_envelope"]
    assert env["key_id"] == operator.key_id


def test_trail_records_accepted_and_rejected():
    from vernot import Trail, verify_trail
    bus = Bus()
    operator, robot_id = create_identity(), create_identity()
    robot = Vernot(robot_id, [public_record(operator, "fleet-operator", "acme")])
    trail = Trail(robot)
    got = []
    VerifiedSubscription(bus.node(), "/arm/cmd", robot, lambda m, r: got.append(m["content"]), trail=trail, msg_type=Msg)
    SignedPublisher(bus.node(), "/arm/cmd", Vernot(operator, []), msg_type=Msg).publish("task_request", "pause")
    bus.deliver("/arm/cmd", bus.sent[-1])  # replay
    assert got == ["pause"]
    kinds = [r["kind"] for r in trail.records]
    assert kinds.count("tool_call") == 2 and kinds.count("tool_result") == 2
    trail.seal()
    assert verify_trail(trail.records, Vernot(operator, [public_record(robot_id, "arm7", "acme")]).resolver, require_sealed=True).ok
