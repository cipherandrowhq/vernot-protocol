# SPDX-License-Identifier: Apache-2.0
"""Checks an installed vernot wheel: sign, verify, refuse a replay. Run outside the source tree."""
from datetime import datetime, timezone
from importlib.resources import files

import vernot
from vernot import Vernot, create_identity, fresh_id, public_record

assert "site-packages" in vernot.__file__, f"imported from the source tree, not the wheel: {vernot.__file__}"
assert files("vernot").joinpath("codebook.json").is_file(), "codebook.json missing from the wheel"
assert files("vernot").joinpath("py.typed").is_file(), "py.typed missing from the wheel"

for hybrid in (False, True):
    buyer, seller = create_identity(hybrid=hybrid), create_identity(hybrid=hybrid)
    peers = [public_record(buyer), public_record(seller)]
    now = datetime.now(timezone.utc)
    msg = {"id": fresh_id(), "type": "task_request", "content": "Ship 40 units to Dock 7", "confidence": None,
           "metadata": {}, "timestamp": now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z",
           "signature": ""}
    env = Vernot(buyer, peers).sign(msg, seller.key_id)
    rx = Vernot(seller, peers)
    first = rx.verify(env, from_=buyer.key_id)
    assert first.verified and first.key_id == buyer.key_id, first
    again = rx.verify(env, from_=buyer.key_id)
    assert not again.verified, "replay was accepted"

print(f"vernot {vernot.__version__} wheel OK: signed, verified, replay refused (ML-DSA-44 and hybrid)")
