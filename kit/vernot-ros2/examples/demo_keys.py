# SPDX-License-Identifier: Apache-2.0
"""Demo only: fixed seeds so the two processes share keys. Real keys stay in each robot's and operator's own store."""
from vernot import create_identity, public_record

OPERATOR = create_identity(seed=bytes([1]) * 32)
INTRUDER = create_identity(seed=bytes([2]) * 32)   # a registered key, but not allowed to drive this robot
ROBOT = create_identity(seed=bytes([3]) * 32)
PEERS = [public_record(OPERATOR, "fleet-operator", "acme"), public_record(INTRUDER, "intruder", "acme")]
