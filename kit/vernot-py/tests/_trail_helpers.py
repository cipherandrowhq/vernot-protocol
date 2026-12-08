# SPDX-License-Identifier: Apache-2.0
"""A fake stamp service for the trail tests: answers like POST /api/vernot/stamp."""
import hashlib
import json


class FakeStampService:
    def __init__(self, status=200):
        self.status = status
        self.wires: list[bytes] = []

    def __call__(self, url, headers, body, timeout):
        assert url.endswith("/api/vernot/stamp") and headers["X-API-Key"] == "test-key"
        if self.status != 200:
            return self.status, json.dumps({"stamped": False, "reject_reason": "key_unknown"}).encode()
        self.wires.append(body)
        receipt = {"message_sha256": hashlib.sha256(body).hexdigest(), "log_index": len(self.wires) - 1}
        return 200, json.dumps({"stamped": True, "receipt": receipt, "stamps_this_month": len(self.wires)}).encode()
