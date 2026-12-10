#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Conformance adapter for the Python kit (kit/vernot-py).

Reads one JSON request per line on stdin ({"id", "op", "input"}) and writes one JSON response per
line ({"id", "result"} or {"id", "unsupported": true}). See conformance/README.md for each op.

    pip install -e kit/vernot-py
    node conformance/run.mjs -- python3 conformance/adapters/python.py
"""
import base64
import json
import sys

from vernot import bqe
from vernot.receipts import verify_checkpoint, verify_consistency, verify_inclusion
from vernot.trail import verify_trail
from vernot.verify import (BQE, KeyRecord, ReplayGuard, StaticKeyResolver, VerifyOptions, _parse_rfc3339,
                           verify_bqe, verify_envelope, verify_nq)


def b64(s):
    return base64.b64decode(s, validate=True)


def key_record(k):
    return KeyRecord.from_json({**k, "registered_at": k.get("registered_at") or "2026-01-01T00:00:00.000Z"})


def verify(inp):
    v = inp["verifier"]
    now_ms = _parse_rfc3339(v["now"])
    now = lambda: now_ms  # noqa: E731
    opts = VerifyOptions(
        resolver=StaticKeyResolver([key_record(k) for k in inp["keys"]]),
        replay_guard=ReplayGuard(window_ms=v["window_ms"], max_skew_ms=v["skew_ms"], now=now),
        recipient_key_ids=list(v["recipient_key_ids"]),
        now=now,
        xwing_keys=[bqe.XWingKey(b64(v["xwing_secret_key_b64"]))] if v.get("xwing_secret_key_b64") else [],
    )
    out = []
    for _ in range(v.get("deliveries", 1)):
        if "wire_b64" in inp:
            wire = b64(inp["wire_b64"])
            r = verify_bqe(wire, opts) if wire[:1] == bytes([BQE]) else verify_nq(wire, opts)
        else:
            r = verify_envelope(inp["envelope"], opts)
        if r.verified:
            fmt = "BQE" if (r.format or "").startswith("BQE") else r.format
            out.append({"verified": True, "format": fmt,
                        "message": {"id": r.msg["id"], "type": r.msg["type"], "content": r.msg["content"]}})
        else:
            out.append({"verified": False, "error": r.reject_reason or "invalid_message"})
    return out


def handle(op, inp):
    if op == "verify":
        return verify(inp)
    if op == "merkle.inclusion":
        return {"valid": verify_inclusion(b64(inp["leaf_hash_b64"]), inp["index"], inp["tree_size"],
                                          [b64(p) for p in inp["proof_b64"]], b64(inp["root_b64"]))}
    if op == "merkle.consistency":
        return {"valid": verify_consistency(inp["first"], inp["second"], b64(inp["first_root_b64"]),
                                            b64(inp["second_root_b64"]), [b64(p) for p in inp["proof_b64"]])}
    if op == "checkpoint.verify":
        cp = verify_checkpoint(inp["note"], b64(inp["log_public_key_b64"]), inp["origin"])
        if cp is None:
            return {"valid": False}
        return {"valid": True, "checkpoint": {"origin": cp.origin, "size": cp.size,
                                              "root_b64": base64.b64encode(cp.root).decode(), "time": cp.time}}
    if op == "trail.verify":
        kw = {"require_sealed": inp.get("require_sealed") is True}
        if "head" in inp:
            kw["head"] = inp["head"]
        rep = verify_trail(inp["records"], [key_record(k) for k in inp["keys"]], **kw)
        return {"ok": rep.ok, "sealed": rep.sealed, "records": rep.records}
    return None  # receipt_header.parse: the Python kit has no header parser yet


def main():
    for line in sys.stdin:
        if not line.strip():
            continue
        req = json.loads(line)
        try:
            result = handle(req["op"], req["input"])
            res = {"id": req["id"], "unsupported": True} if result is None else {"id": req["id"], "result": result}
        except Exception as e:  # report, so the runner shows the case instead of hanging
            res = {"id": req["id"], "error": f"{type(e).__name__}: {e}"}
        sys.stdout.write(json.dumps(res) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
