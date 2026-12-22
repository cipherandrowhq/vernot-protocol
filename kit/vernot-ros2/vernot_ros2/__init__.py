# SPDX-License-Identifier: Apache-2.0
"""Signed ROS 2 topics with VERNOT.

A publisher signs each message with its ML-DSA-44 key; a subscriber delivers only messages that
verify, from a key it allows on that topic, not seen before and not stale. The signed envelope
rides in a std_msgs/String as JSON, so any ROS 2 graph carries it unchanged.

For commands, events and handoffs, not motor control loops: SROS2 (DDS Security) protects the
transport; this proves who wrote each message, after it leaves the wire.
"""
from .topic import SignedPublisher, VerifiedSubscription, Rejected

__all__ = ["SignedPublisher", "VerifiedSubscription", "Rejected"]
