"""No classic-only path: hybrid needs both halves, and an Ed25519-only key signs no format."""
from vernot import composite
from vernot.verify import KeyRecord, key_allows_format

MLDSA44_SIG = 2420


def test_composite_needs_the_ml_dsa_half():
    pk, sk = composite.keygen(bytes([7]) * 64)
    msg = b"pay 4200"
    sig = composite.sign(msg, sk)
    assert composite.verify(sig, msg, pk)
    assert not composite.verify(bytes(MLDSA44_SIG) + sig[MLDSA44_SIG:], msg, pk)
    assert not composite.verify(sig[MLDSA44_SIG:], msg, pk)
    assert not composite.verify(sig[:MLDSA44_SIG] + bytes(len(sig) - MLDSA44_SIG), msg, pk)


def test_ed25519_only_key_signs_no_format():
    rec = KeyRecord(key_id="k", public_key=bytes(32), algorithm="Ed25519")
    for fmt in ("NQ", "NQ2", "NQ3", "NQ4", "NQ5", "NQ6", "BQE2", "BQE3", "BQE4", "BQE5", "SJ1"):
        assert not key_allows_format(rec, fmt)
