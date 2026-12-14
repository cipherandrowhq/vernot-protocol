# SPDX-License-Identifier: Apache-2.0
"""Witness cosignature checks: Ed25519 (0x04) and ML-DSA-44 (0x06), quorum, and the CLI flags."""
import base64
import hashlib
import time

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from vernot import mldsa44
from vernot.cli import main
from vernot.witness import (
    SIG_COSIG_ED25519, SIG_COSIG_MLDSA44, WitnessError, cosignatures, meets_witness_quorum, note_key_id,
    parse_witness_key, _mldsa_message,
)

ORIGIN = "vernot.test/receipts/v1"
ROOT = hashlib.sha256(b"root").digest()
BODY = f"{ORIGIN}\n5\n{base64.b64encode(ROOT).decode()}\n"
NOTE = BODY + "\n— " + ORIGIN + " " + base64.b64encode(b"\0\0\0\0" + b"x" * 8).decode() + "\n"


def b64(b: bytes) -> str:
    return base64.b64encode(b).decode()


def ed_witness(name: str, seed: int):
    sk = Ed25519PrivateKey.from_private_bytes(bytes([seed]) * 32)
    pk = sk.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    return sk, pk, f"{name}+{note_key_id(name, SIG_COSIG_ED25519, pk).hex()}+{b64(bytes([SIG_COSIG_ED25519]) + pk)}"


def ed_cosign(note: str, name: str, sk, pk, t: int) -> str:
    body = note[: note.index("\n\n") + 1]
    sig = sk.sign(f"cosignature/v1\ntime {t}\n{body}".encode())
    return note + f"— {name} {b64(note_key_id(name, SIG_COSIG_ED25519, pk) + t.to_bytes(8, 'big') + sig)}\n"


def test_ed25519_cosignature_counts_and_quorum():
    sk1, pk1, v1 = ed_witness("w.test/a", 1)
    sk2, pk2, v2 = ed_witness("w.test/b", 2)
    t = int(time.time())
    n1 = ed_cosign(NOTE, "w.test/a", sk1, pk1, t)
    ws = [parse_witness_key(v1), parse_witness_key(v2)]
    assert cosignatures(n1, ws) == [("w.test/a", t)]
    assert meets_witness_quorum(n1, ws, 1, t)
    assert not meets_witness_quorum(n1, ws, 2, t)
    n2 = ed_cosign(n1, "w.test/b", sk2, pk2, t)
    assert meets_witness_quorum(n2, ws, 2, t)


def test_wrong_root_and_future_time_do_not_count():
    sk, pk, v = ed_witness("w.test/a", 1)
    t = int(time.time())
    other = NOTE.replace("\n5\n", "\n6\n", 1)
    signed = ed_cosign(NOTE, "w.test/a", sk, pk, t)
    forged = other[: other.index("\n\n") + 2] + signed[signed.index("\n\n") + 2:]
    w = [parse_witness_key(v)]
    assert not meets_witness_quorum(forged, w, 1, t)
    future = ed_cosign(NOTE, "w.test/a", sk, pk, t + 10_000)
    assert not meets_witness_quorum(future, w, 1, t)


def test_mldsa44_cosignature():
    name = "w.test/pq"
    pk, seed = mldsa44.keygen(bytes([9]) * 32)
    vkey = f"{name}+{note_key_id(name, SIG_COSIG_MLDSA44, pk).hex()}+{b64(bytes([SIG_COSIG_MLDSA44]) + pk)}"
    t = int(time.time())
    sig = mldsa44.sign(_mldsa_message(name, ORIGIN, t, 5, ROOT), seed)
    note = NOTE + f"— {name} {b64(note_key_id(name, SIG_COSIG_MLDSA44, pk) + t.to_bytes(8, 'big') + sig)}\n"
    assert meets_witness_quorum(note, [parse_witness_key(vkey)], 1, t)


def test_bad_keys_and_policy_errors():
    _, pk, v = ed_witness("w.test/a", 1)
    with pytest.raises(WitnessError):
        parse_witness_key("nonsense")
    with pytest.raises(WitnessError):
        parse_witness_key(v.replace("+", "+0", 1)[:0] + v.split("+")[0] + "+00000000+" + v.split("+")[2])
    w = parse_witness_key(v)
    with pytest.raises(ValueError):
        meets_witness_quorum(NOTE, [w], 0)
    with pytest.raises(WitnessError):
        meets_witness_quorum(NOTE, [w, w], 1)


def test_cli_flag_errors():
    out, err = [], []
    _, _, v = ed_witness("w.test/a", 1)
    assert main(["verify", "receipt", "x.json", "--trust", "t.json", "--witness-quorum", "1"], out.append, err.append) == 2
    assert "needs at least one --require-witness" in err[-1]
    assert main(["verify", "receipt", "x.json", "--trust", "t.json", "--require-witness", v, "--witness-quorum", "2"], out.append, err.append) == 2
    assert main(["verify", "receipt", "x.json", "--trust", "t.json", "--require-witness", "bad"], out.append, err.append) == 2
