# SPDX-License-Identifier: Apache-2.0
"""Human approvals (spec 12.10): signed, hashes only, linked into trails."""
import copy
import json
import time

import pytest

from vernot import Vernot, create_identity, public_record
from vernot.approval import action_target, approval_hash, check_approval_quorum, note_hash, sign_approval, verify_approval
from vernot.delegation import issue_grant
from vernot.message import VernotError
from vernot.trail import Trail, verify_trail
from vernot.verify import StaticKeyResolver

AGENT = create_identity(seed=bytes([1]) * 32)
JANE = create_identity(seed=bytes([2]) * 32)
APP = create_identity(seed=bytes([3]) * 32)
MALLORY = create_identity(seed=bytes([4]) * 32)
PEERS = [public_record(x) for x in (AGENT, JANE, APP, MALLORY)]
RES = StaticKeyResolver(PEERS)
POLICY = {"approvers": [JANE.key_id], "require": ["transfer_funds"]}


def run(decision="approved", ttl_ms=None, approver=JANE):
    t = Trail(Vernot(AGENT, PEERS))
    call = t.call("c1", "transfer_funds", {"to": "acct_9", "amount": 900})
    a = sign_approval(approver, AGENT.key_id, "mcp:tool:transfer_funds", call["wire_sha256"], decision, trail=t.trail_id,
                      ttl_ms=ttl_ms, method="passkey", reason="Vendor confirmed by phone", principal="mailto:jane@acme.example")
    rec = t.approval("c1", a)
    return t, a, rec


def test_signs_hashes_only_and_verifies():
    target = action_target("mcp:tool:transfer_funds", {"to": "acct_9", "amount": 900})
    a = sign_approval(JANE, AGENT.key_id, "mcp:tool:transfer_funds", target, reason="Vendor confirmed by phone")
    assert "Vendor" not in json.dumps(a) and a["reason_sha256"] == note_hash("Vendor confirmed by phone")
    r = verify_approval(a, RES, [JANE.key_id], expect={"target": target, "decision": "approved"})
    assert r["ok"] and r["root_key_id"] == JANE.key_id


def test_refusals():
    target = action_target("mcp:tool:x", {})
    a = sign_approval(JANE, AGENT.key_id, "mcp:tool:x", target, ttl_ms=60_000)
    assert verify_approval(a, RES, [MALLORY.key_id])["reason"] == "approval_untrusted"
    assert verify_approval({**a, "action": "mcp:tool:y"}, RES, [JANE.key_id])["reason"] == "approval_signature"
    assert verify_approval(a, RES, [JANE.key_id], expect={"target": "0" * 64}) == {"ok": False, "reason": "approval_mismatch", "detail": "target"}
    assert verify_approval(a, RES, [JANE.key_id], at=int(time.time() * 1000) + 120_000)["reason"] == "approval_expired"
    assert verify_approval({**a, "extra": 1}, RES, [JANE.key_id])["reason"] == "approval_invalid"
    fake = sign_approval(MALLORY, AGENT.key_id, "mcp:tool:x", target)
    assert verify_approval({**fake, "approver": JANE.key_id}, RES, [JANE.key_id])["reason"] == "approval_signature"


def test_delegated_approver_needs_approve_scope():
    target = action_target("mcp:tool:transfer_funds", {})
    ok = sign_approval(APP, AGENT.key_id, "mcp:tool:transfer_funds", target,
                       chain=[issue_grant(JANE, APP.key_id, ["approve:mcp:tool:*"], principal="mailto:jane@acme.example")])
    r = verify_approval(ok, RES, [JANE.key_id])
    assert r["ok"] and r["root_key_id"] == JANE.key_id and r["principal"] == "mailto:jane@acme.example"
    act = sign_approval(APP, AGENT.key_id, "mcp:tool:transfer_funds", target, chain=[issue_grant(JANE, APP.key_id, ["mcp:tool:*"])])
    assert verify_approval(act, RES, [JANE.key_id])["reason"] == "approval_untrusted"
    bare = sign_approval(APP, AGENT.key_id, "mcp:tool:transfer_funds", target)
    assert verify_approval(bare, RES, [JANE.key_id])["reason"] == "approval_untrusted"


def test_trail_with_approval_verifies():
    t, a, rec = run()
    t.result("c1", {"ok": True})
    t.seal()
    assert rec["kind"] == "approval_granted" and rec["approval"] == a
    rep = verify_trail(t.records, PEERS, require_sealed=True, approvals=POLICY)
    assert rep.ok, rep.problems
    assert rep.approvals == [{"call": rep.approvals[0]["call"], "decision": "approved", "approver": JANE.key_id,
                              "principal": "mailto:jane@acme.example", "verified": True}]
    assert rep.approvals[0]["call"].startswith("call_")


def test_required_tool_without_approval_or_after_denial():
    t = Trail(Vernot(AGENT, PEERS))
    t.call("c1", "transfer_funds", {"amount": 900})
    t.result("c1", "sent")
    assert verify_trail(t.records, PEERS, approvals=POLICY).problems == ["record 1: the tool ran without a verified human approval"]
    assert verify_trail(t.records, PEERS, approvals={"approvers": [JANE.key_id], "require": lambda n: n == "read_file"}).ok
    t2, _, _ = run("denied")
    t2.result("c1", "sent anyway")
    assert verify_trail(t2.records, PEERS).problems == ["record 2: the tool ran after a person denied it"]


def test_untrusted_expired_and_swapped_in_trail():
    t, _, _ = run(approver=MALLORY)
    t.result("c1", "sent")
    rep = verify_trail(t.records, PEERS, approvals=POLICY)
    assert not rep.ok and rep.problems[0].startswith("record 1: approval approval_untrusted")
    t3, _, _ = run(ttl_ms=1)
    time.sleep(0.005)
    t3.result("c1", "sent")
    assert verify_trail(t3.records, PEERS, approvals=POLICY).problems == ["record 2: the tool ran after its approval expired"]
    t4, _, _ = run()
    _, other, _ = run("denied")
    swapped = copy.deepcopy(t4.records)
    swapped[1]["approval"] = other
    assert verify_trail(swapped, PEERS).problems == ["record 1: approval does not match the hash the record signs"]
    assert approval_hash(other) != approval_hash(t4.records[1]["approval"])


def test_trail_approval_refuses_wrong_call_agent_or_trail():
    t = Trail(Vernot(AGENT, PEERS))
    c1 = t.call("c1", "transfer_funds", {"amount": 1})
    t.call("c2", "transfer_funds", {"amount": 2})
    for_c1 = sign_approval(JANE, AGENT.key_id, "mcp:tool:transfer_funds", c1["wire_sha256"])
    with pytest.raises(VernotError, match="approval_mismatch"):
        t.approval("c2", for_c1)
    with pytest.raises(VernotError, match="another agent"):
        t.approval("c1", sign_approval(JANE, MALLORY.key_id, "mcp:tool:transfer_funds", c1["wire_sha256"]))
    with pytest.raises(VernotError, match="another trail"):
        t.approval("c1", sign_approval(JANE, AGENT.key_id, "mcp:tool:transfer_funds", c1["wire_sha256"], trail="trail_x"))
    with pytest.raises(VernotError, match="approval_no_call"):
        t.approval("nope", for_c1)
    t.approval("c1", for_c1)
    assert verify_trail(t.records, PEERS, approvals={"approvers": [JANE.key_id]}).ok


def test_quorum_counts_people_and_fails_closed():
    act, target = "mcp:tool:transfer_funds", action_target("mcp:tool:transfer_funds", {"amount": 900})
    want = {"agent": AGENT.key_id, "action": act, "target": target}
    say = lambda who, decision="approved", t=target: sign_approval(who, AGENT.key_id, act, t, decision)  # noqa: E731
    rule = {"n": 2, "of": [JANE.key_id, APP.key_id]}
    jane, app = say(JANE), say(APP)
    assert check_approval_quorum([jane, app], rule, RES, expect=want) == {"ok": True, "approvers": sorted([JANE.key_id, APP.key_id])}
    short = {"ok": False, "reason": "quorum_not_met", "have": 1, "need": 2}
    assert check_approval_quorum([jane, say(JANE), say(MALLORY), say(APP, t="0" * 64), None], rule, RES, expect=want) == short
    r = check_approval_quorum([jane, app, say(JANE, "denied")], rule, RES, expect=want)
    assert r["reason"] == "quorum_denied" and r["denied_by"] == JANE.key_id
    assert check_approval_quorum([jane] * 65, rule, RES, expect=want)["reason"] == "quorum_too_many_records"
    assert check_approval_quorum([jane, app], rule, RES, expect={"agent": AGENT.key_id})["reason"] == "quorum_target_missing"
    for bad in (None, {}, {"n": 3, "of": rule["of"]}, {"n": True, "of": rule["of"]}, {"n": 1, "of": [JANE.key_id] * 2}):
        assert check_approval_quorum([jane, app], bad, RES, expect=want)["reason"] == "quorum_rule_invalid"
    # Two keys holding a grant from Jane are Jane, once.
    chain = [issue_grant(JANE, k.key_id, ["approve:mcp:tool:*"], ttl_ms=600_000) for k in (APP, MALLORY)]
    both = [sign_approval(k, AGENT.key_id, act, target, chain=[g], ttl_ms=60_000) for k, g in zip((APP, MALLORY), chain)]
    assert check_approval_quorum(both, {"n": 2, "of": [JANE.key_id, AGENT.key_id]}, RES, expect=want) == short
