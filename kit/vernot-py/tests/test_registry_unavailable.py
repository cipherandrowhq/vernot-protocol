# SPDX-License-Identifier: Apache-2.0
"""A resolver that cannot reach its registry gives "unavailable", never key_unknown (spec 11.2, 14)."""
from vernot import Vernot, create_identity, public_record


class Down:
    def resolve(self, key_id):
        raise ConnectionError("partition")


def msg(i="m1"):
    return {"id": i, "type": "agent_message", "content": "x", "confidence": None, "metadata": {},
            "timestamp": "2026-12-06T00:00:00.000Z", "signature": ""}


def test_registry_outage_is_unavailable():
    a, b = create_identity(), create_identity()
    sender = Vernot(identity=a, peers=[public_record(a), public_record(b)])
    receiver = Vernot(identity=b, peers=Down())
    r = receiver.verify(sender.sign(msg(), b.key_id), any_sender=True)
    assert not r.verified
    assert r.reject_reason == "unavailable"


def test_unknown_key_is_still_key_unknown():
    a, b = create_identity(), create_identity()
    sender = Vernot(identity=a, peers=[public_record(a), public_record(b)])
    receiver = Vernot(identity=b, peers=[public_record(b)])
    assert receiver.verify(sender.sign(msg(), b.key_id), any_sender=True).reject_reason == "key_unknown"
