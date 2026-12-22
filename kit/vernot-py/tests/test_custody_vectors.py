"""The custody challenge of spec 12.2.1, rebuilt from the JCS text: a device client can be written in Python."""
import hashlib
import json
from pathlib import Path

import pytest

from vernot.jcs import jcs

DOC = json.loads((Path(__file__).resolve().parents[3] / "test-vectors" / "vernot-custody.json").read_text("utf-8"))


@pytest.mark.parametrize("case", DOC["challenges"], ids=lambda c: c["name"])
def test_challenge(case):
    b = case["binding"]
    named = b if b["class"] == "bound" else {k: v for k, v in b.items() if k != "key_id"}
    assert hashlib.sha256(f"vernot-custody-v1\n{jcs(named)}".encode()).hexdigest() == case["challenge_hex"]
