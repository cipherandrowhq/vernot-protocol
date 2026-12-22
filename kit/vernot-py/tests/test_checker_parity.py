# SPDX-License-Identifier: Apache-2.0
"""Malformed packages: the same answer as TypeScript on every case in test-vectors/vernot-checker-parity.json, and no crash."""
import base64
import json
from pathlib import Path

import pytest

from vernot import verify_audit_pack, verify_proof_package

DOC = json.loads((Path(__file__).resolve().parents[3] / "test-vectors" / "vernot-checker-parity.json").read_text("utf-8"))


@pytest.mark.parametrize("c", DOC["cases"], ids=lambda c: c["id"])
def test_same_answer(c):
    files = {n: base64.b64decode(DOC["blobs"][k]) for n, k in c["files"].items()}
    v = (verify_audit_pack if c["kind"] == "audit" else verify_proof_package)(files, trust=DOC["trust"][c["trust"]] if c["trust"] else None)
    assert {"ok": v["ok"], "reason": v.get("reason")} == c["expect"]
