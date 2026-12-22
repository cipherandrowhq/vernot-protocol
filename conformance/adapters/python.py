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
from vernot.receipt_header import parse_receipt_header
from vernot.trail import verify_trail
from vernot.acceptance import check_acceptance
from vernot.approval import check_approval_quorum
from vernot.delegation import MemoryGrantLedger, static_grant_status, verify_delegation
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


def delegation(inp):
    at = _parse_rfc3339(inp["at"])
    res = StaticKeyResolver([key_record(k) for k in inp["keys"]])
    status = static_grant_status([tuple(p) for p in inp["revoked_grants"]]) if "revoked_grants" in inp else None
    ledger = MemoryGrantLedger(lambda: at) if inp.get("ledger") else None
    out = []
    for a in inp["actions"]:
        r = verify_delegation(inp["chain"], inp["signer_key_id"], a, res, inp["trusted_roots"], at=at,
                              grant_status=status, ledger=ledger)
        out.append({"ok": True} if r["ok"] else {"ok": False, "error": r["reason"]})
    return out


def acceptance(inp):
    e = inp.get("expect") or {}
    r = check_acceptance(inp["reply"], inp["original"], signer=e.get("signer"), decision=e.get("decision"))
    return {"ok": True, "decision": r["acceptance"]["decision"]} if r["ok"] else {"ok": False, "error": r["reason"]}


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
    if op == "delegation.verify":
        return delegation(inp)
    if op == "acceptance.check":
        return acceptance(inp)
    if op == "approval_quorum.check":
        return check_approval_quorum(inp["approvals"], inp["rule"], StaticKeyResolver([key_record(k) for k in inp["keys"]]),
                                     expect=inp["expect"], at=_parse_rfc3339(inp["at"]))
    if op == "receipt_header.parse":
        try:
            items = parse_receipt_header(inp["value"])
        except ValueError:
            return {"valid": False}
        return {"valid": True, "items": [{"message_sha256": p.message_sha256, "log_id": p.log_id, "log_index": p.log_index,
                                          **({"blind": True} if p.blind else {})} for p in items]}
    return None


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
