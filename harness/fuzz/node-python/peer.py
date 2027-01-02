# SPDX-License-Identifier: Apache-2.0
"""The Python side of harness/fuzz/node-python.fuzz.ts: one JSON request per line in, one answer per line out.

Uses the conformance adapter for its ops and adds the ones only the fuzzer needs. peer.ts is the same for Node.
"""
import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
sys.path[:0] = [os.path.join(ROOT, "kit", "vernot-py"), os.path.join(ROOT, "conformance", "adapters")]

import python as conformance  # noqa: E402  (conformance/adapters/python.py)
from vernot.approval import verify_approval  # noqa: E402
from vernot.delegation import MemoryGrantLedger, check_message_delegation, static_grant_status  # noqa: E402
from vernot.grant_revocation import read_grant_status, registry_grant_status, verify_grant_revocation  # noqa: E402
from vernot.jcs import IJsonError, jcs, parse_ijson  # noqa: E402
from vernot.registry_feed import RevocationFeedClient, verify_signed_record  # noqa: E402
from vernot.verify import KeyRecord, ReplayGuard, StaticKeyResolver  # noqa: E402

b64 = conformance.b64


def keys(inp):
    recs = []
    for k in inp["keys"]:
        r = conformance.key_record(k)
        r.owner = k.get("owner", "")
        recs.append(r)
    return StaticKeyResolver(recs)


def handle(op, inp):
    if op == "json.canonical":
        try:
            return {"ok": True, "jcs": jcs(parse_ijson(inp["text"]))}
        except IJsonError:
            return {"ok": False}
    if op == "sj.text":
        try:
            env = parse_ijson(inp["text"])
        except IJsonError:
            return [{"verified": False, "error": "invalid_message"}]
        return conformance.verify({**inp, "envelope": env})
    if op == "delegation.message":
        at = inp["at_ms"]
        ledger = MemoryGrantLedger(lambda: at) if inp["ledger"] else None
        status = static_grant_status([tuple(p) for p in inp["revoked"]]) if inp["revoked"] is not None else "off"
        out = []
        for action in json.loads(inp["actions_text"]):
            r = check_message_delegation({"metadata": {"vernot.delegation_chain": inp["chain_text"]}}, inp["signer"], action,
                                         keys(inp), inp["roots"], required=True, at=at, grant_status=status, ledger=ledger)
            out.append({"ok": True, "expires_at": r["expires_at"]} if r["ok"] else {"ok": False, "error": r["reason"]})
        return out
    if op == "replay.run":
        clock = [0]
        g = ReplayGuard(window_ms=inp["window_ms"], max_skew_ms=inp["skew_ms"], max_window_ms=inp["max_window_ms"], now=lambda: clock[0])
        out = []
        for s in inp["steps"]:
            clock[0] = s["now"]
            out.append(g.check("k", s["id"], s["ts"]) or "ok")
        return out
    if op == "grant_status.read":
        return read_grant_status(json.loads(inp["answer_text"]), b64(inp["registry_pk_b64"]), inp["issuer"], inp["grant_id"], inp["now_ms"], inp["max_age_ms"])
    if op == "grant_status.run":
        clock, answer = [0], [None]

        def fetch(_url):
            if answer[0] is None:
                raise OSError("registry unreachable")
            return answer[0]
        check = registry_grant_status("https://registry.test", b64(inp["registry_pk_b64"]), fetch=fetch, now=lambda: clock[0], cache_ms=inp["cache_ms"])
        out = []
        for s in inp["steps"]:
            clock[0], answer[0] = s["now"], s["answer"]
            out.append(check(inp["issuer"], inp["grant_id"], s["fresh"]))
        return out
    if op == "grant_revocation.verify":
        r = verify_grant_revocation(json.loads(inp["text"]), keys(inp))
        return {"ok": True} if r["ok"] else {"ok": False, "reason": r["reason"]}
    if op == "approval.verify":
        r = verify_approval(json.loads(inp["text"]), keys(inp), inp["approvers"], at=inp["at_ms"])
        return {"ok": True, "decision": r["decision"], "principal": r.get("principal"), "method": r.get("method"), "expires_at": r.get("expires_at")} \
            if r["ok"] else {"ok": False, "reason": r["reason"]}
    if op == "signed_record.verify":
        r = verify_signed_record(json.loads(inp["text"]), b64(inp["registry_pk_b64"]), inp["key_id"], inp["now_ms"])
        if r is None:
            return {"ok": False}
        assert isinstance(r, KeyRecord)
        return {"ok": True, "key_id": r.key_id, "algorithm": r.algorithm, "expires_at": r.expires_at, "revoked_at": r.revoked_at,
                "compromised_since": r.compromised_since, "formats": r.formats}
    if op == "feed.run":
        clock = [0]
        c = RevocationFeedClient(b64(inp["log_pk_b64"]), inp["origin"], max_checkpoint_age_ms=inp["max_age_ms"], now=lambda: clock[0])
        out = []
        for s in inp["steps"]:
            clock[0] = s["now"]
            ok, why = c.apply(s["feed"])
            out.append({"ok": ok, **({} if ok else {"reason": why}), "size": c.size, "revoked": c.revoked.copy(), "compromised": c.compromised.copy()})
        return out
    return conformance.handle(op, inp)


for line in sys.stdin:
    req = json.loads(line)
    try:
        ans = {"result": handle(req["op"], req["input"])}
    except Exception as e:
        ans = {"threw": f"{type(e).__name__}: {e}"[:200]}
    sys.stdout.write(json.dumps(ans) + "\n")
    sys.stdout.flush()
