# Runs against the ROS 2 kit (kit/vernot-ros2, not in this repo yet) with a stand-in for the ROS 2 graph:
# PYTHONPATH=kit/vernot-ros2:kit/vernot-py python3 ros2-signed.py
import json
from vernot import Vernot, create_identity, public_record
from vernot_ros2 import SignedPublisher, VerifiedSubscription
from loopback import Bus, Msg  # delivers each publish to the topic's subscribers, like a ROS 2 graph

operator, intruder, robot = create_identity(), create_identity(), create_identity()
peers = [public_record(operator, "fleet-operator", "acme"), public_record(intruder, "intruder", "acme")]
bus = Bus()
VerifiedSubscription(bus.node(), "/arm7/cmd", Vernot(robot, peers),
                     callback=lambda msg, r: print("run:", msg["content"], "from", r.agent_id),
                     allow_key_ids=[operator.key_id],               # only the operator commands this arm
                     on_reject=lambda r: print("dropped:", r.reason), msg_type=Msg)
send = lambda who, text: SignedPublisher(bus.node(), "/arm7/cmd", Vernot(who, []), msg_type=Msg).publish("task_request", text)

send(operator, "pause at dock 3")
bus.deliver("/arm7/cmd", bus.sent[-1])                              # the same command replayed
send(intruder, "open the gate")                                     # a known key, not allowed here
send(create_identity(), "open the gate")                            # a key nobody registered
print("bytes on the topic:", len(bus.sent[0]))
