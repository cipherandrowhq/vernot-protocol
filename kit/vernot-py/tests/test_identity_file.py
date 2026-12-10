# SPDX-License-Identifier: Apache-2.0
"""load_or_create_identity: made once, then the same key every time."""
import json
import os
import stat

import pytest

from vernot import load_or_create_identity


@pytest.mark.parametrize("hybrid", [False, True])
def test_made_once_then_loaded(tmp_path, hybrid):
    p = tmp_path / "keys" / "identity.json"
    a = load_or_create_identity(p, hybrid=hybrid)
    b = load_or_create_identity(p)
    assert a == b and a.alg == ("MLDSA44-Ed25519" if hybrid else "ML-DSA-44")
    assert stat.S_IMODE(os.stat(p).st_mode) == 0o600
    assert json.loads(p.read_text())["key_id"] == a.key_id


def test_default_path_follows_vernot_home(tmp_path, monkeypatch):
    monkeypatch.setenv("VERNOT_HOME", str(tmp_path))
    a = load_or_create_identity()
    assert (tmp_path / "identity.json").exists() and load_or_create_identity() == a


def test_a_bad_file_is_refused(tmp_path):
    p = tmp_path / "identity.json"
    p.write_text(json.dumps({"vernot_identity": 1, "alg": "ML-DSA-44", "key_id": "00" * 32, "seed": "11" * 32}))
    with pytest.raises(ValueError, match="key_id"):
        load_or_create_identity(p)
    p.write_text("{}")
    with pytest.raises(ValueError):
        load_or_create_identity(p)


@pytest.mark.parametrize("hybrid", [False, True])
def test_one_file_for_python_and_typescript(tmp_path, hybrid):
    from test_trail_interop import TSX, tsx
    if not TSX.exists():
        pytest.skip("needs the TypeScript checkout (npm ci)")
    p = tmp_path / "identity.json"
    ts = tsx("identity", str(p), "hybrid" if hybrid else "plain")  # TypeScript makes it
    assert ts["mode"] == 0o600
    py = load_or_create_identity(p)  # Python loads the same key
    assert (py.key_id, py.alg) == (ts["key_id"], ts["alg"])
    q = tmp_path / "py.json"
    made = load_or_create_identity(q, hybrid=hybrid)  # and the other way round
    assert tsx("identity", str(q))["key_id"] == made.key_id


@pytest.mark.parametrize("alg", ["ML-DSA-65", "ML-DSA-87"])
def test_higher_level_keys_round_trip(tmp_path, alg):
    from vernot import Vernot
    p = tmp_path / "identity.json"
    a = load_or_create_identity(p, alg=alg)
    b = load_or_create_identity(p)
    assert a == b and a.alg == alg and len(bytes.fromhex(json.loads(p.read_text())["seed"])) == 32
    from test_trail_interop import TSX, tsx
    if not TSX.exists():
        pytest.skip("needs the TypeScript checkout (npm ci)")
    assert tsx("identity", str(p)) == {"key_id": a.key_id, "alg": alg, "mode": 0o600}
    q = tmp_path / "ts.json"
    ts = tsx("identity", str(q), alg)
    assert ts["alg"] == alg and load_or_create_identity(q).key_id == ts["key_id"]
