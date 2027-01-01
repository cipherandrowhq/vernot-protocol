# SPDX-License-Identifier: Apache-2.0
"""A Python camera or lock can be the witness an agreement asks for; the agreement itself runs in TypeScript."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from vernot import Vernot, create_identity
from vernot.agreement_witness import witness_step

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/agreement-witness-interop.ts"
TSX = ROOT / "node_modules/.bin/tsx"
STEP = {"job": "a" * 64, "start": "b" * 64, "step": "drop"}
SAYS = 'Lid opened, 3 kg added. "Café" 🚪'
needs_ts = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")


def run(named, make):
    """Runs an agreement that names ``named`` as its witness and hands in what ``make(to, step)`` returns."""
    p = subprocess.Popen([str(TSX), str(SCRIPT), named.key_id], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        line = p.stdout.readline()
        assert line, p.stderr.read()
        ask = json.loads(line)
        out, err = p.communicate(json.dumps(make(ask.pop("to"), ask)) + "\n", timeout=60)
        assert out, err
        return json.loads(out)
    finally:
        p.kill()


@needs_ts
@pytest.mark.parametrize("hybrid", [False, True])
def test_an_agreement_takes_a_python_witness(hybrid):
    lock = create_identity(hybrid)
    got = run(lock, lambda to, step: witness_step(Vernot(lock, []), to, step, SAYS))
    assert got["ok"] and got["refused"] == []
    assert [(w["what"], w["key_id"], w["says"]) for w in got["seen"]] == [("witness", lock.key_id, SAYS)]


@needs_ts
def test_it_refuses_another_key_and_another_try():
    lock, other = create_identity(), create_identity()
    assert "witness Door lock 4B" in run(lock, lambda to, step: witness_step(Vernot(other, []), to, step, "ok"))["why"]
    assert "witness Door lock 4B" in run(lock, lambda to, step: witness_step(Vernot(lock, []), to, {**step, "start": "c" * 64}, "ok"))["why"]


@pytest.mark.parametrize("to,step,says", [("d" * 64, STEP, ""), ("d" * 64, STEP, "x" * 1001), ("d" * 64, {**STEP, "job": "agr_1"}, "ok"),
                                          ("d" * 64, {"job": "a" * 64, "step": "drop"}, "ok"), ("acme.com", STEP, "ok")])
def test_it_refuses_what_an_agreement_could_not_use(to, step, says):
    with pytest.raises(ValueError):
        witness_step(Vernot(create_identity(), []), to, step, says)
