# A live result is actionable only when the receiver named the sender it expects (spec 11.4).
from vernot import Vernot, create_identity, new_message, public_record


def test_actionable_needs_the_expected_sender():
    me, them, other = create_identity(), create_identity(), create_identity()
    peers = [public_record(me, "me", "acme"), public_record(them, "them", "acme"), public_record(other, "other", "acme")]
    sender, receiver = Vernot(me, peers), Vernot(them, peers)

    env = sender.sign(new_message("task_request", "ship it"), them.key_id)
    r = receiver.verify(env, from_=me.key_id)
    assert r.verified and r.actionable

    # No sender named: refused, and the replay slot is not used.
    env2 = sender.sign(new_message("task_request", "two"), them.key_id)
    anyone = receiver.verify(env2)
    assert not anyone.verified and anyone.reject_reason == "sender_mismatch"
    assert receiver.verify(env2, from_=me.key_id).actionable

    # Relays that cannot know the sender ahead opt out explicitly: verified, never actionable.
    relay = receiver.verify(sender.sign(new_message("task_request", "relay"), them.key_id), any_sender=True)
    assert relay.verified and not relay.actionable

    wrong = receiver.verify(sender.sign(new_message("task_request", "three"), them.key_id), from_=[other.key_id])
    assert not wrong.verified and wrong.reject_reason == "sender_mismatch"
    # Refused before the replay set: the same message from the right sender still verifies once.
    env4 = sender.sign(new_message("task_request", "four"), them.key_id)
    assert receiver.verify(env4, from_=other.key_id).reject_reason == "sender_mismatch"
    assert receiver.verify(env4, from_=me.key_id).actionable
