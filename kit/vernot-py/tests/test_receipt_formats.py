# Receipts read hybrid (NQ4, BQE5) and higher level (NQ5, NQ6) wires: format, key ids and the
# signer's signature, checked as a third party (spec 10.4).
import pytest

from vernot import Vernot, create_identity, new_message, public_record
from vernot.receipts import inspect_wire, signer_algorithm_for, third_party_signature_check
from vernot.verify import from_envelope


@pytest.mark.parametrize("kw,fmt", [({"hybrid": True}, "NQ4"), ({"alg": "ML-DSA-65"}, "NQ5"), ({"alg": "ML-DSA-87"}, "NQ6")])
def test_inspects_and_checks_signed_wires(kw, fmt):
    me, them = create_identity(**kw), create_identity()
    wire = from_envelope(Vernot(me, [public_record(them)]).sign(new_message("task_request", "dock 7"), them.key_id))
    f = inspect_wire(wire)
    assert (f.format, f.signer_key_id, f.recipient_key_id) == (fmt, me.key_id, them.key_id)
    assert signer_algorithm_for(f.format_name) == me.alg
    assert third_party_signature_check(wire, f, me.public_key) is None
    bad = bytearray(wire)
    bad[10] ^= 1
    assert third_party_signature_check(bytes(bad), f, me.public_key) == "bad_signature"
    assert third_party_signature_check(wire, f, them.public_key) == "key_mismatch"
