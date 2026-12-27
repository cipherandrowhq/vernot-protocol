# SPDX-License-Identifier: Apache-2.0
"""Redactable trails: salted digests are signed, values kept beside, and a redacted copy still verifies."""
import json

from vernot import Vernot, create_identity, public_record
from vernot.trail import SALTED_DIGEST, Trail, redact_trail, value_digest, verify_trail

ME = create_identity(False, bytes([0x31]) * 32)
PEERS = [public_record(ME)]


def make():
    t = Trail(Vernot(ME, PEERS), redactable=True)
    t.call("k", "transfer", {"amount": 2150, "to": "ACME"})
    t.result("k", {"ok": True, "ref": "TX-9"})
    t.handoff("triage", "pay")
    t.output("sent", agent="pay")
    t.seal()
    return t.records


def _leaves(x):
    if isinstance(x, dict):
        for v in x.values():
            yield from _leaves(v)
    elif isinstance(x, list):
        for v in x:
            yield from _leaves(v)
    else:
        yield x


def test_signs_digests_not_values():
    recs = make()
    # Compare leaf values, not substrings: random signatures can contain "2150".
    leaves = list(_leaves(redact_trail(recs)))
    assert "ACME" not in leaves and "TX-9" not in leaves and 2150 not in leaves
    assert all("values" in r and "salts" in r for r in recs if r["kind"] in ("tool_call", "tool_result", "agent_output"))
    assert all("values" not in r for r in recs if r["kind"] in ("handoff", "task_result"))
    assert recs[0]["salts"]["arguments"] != recs[1]["salts"]["output"]


def test_full_and_redacted_copies_verify():
    recs = make()
    assert verify_trail(recs, PEERS, require_sealed=True).ok
    assert verify_trail(redact_trail(recs), PEERS, require_sealed=True).ok


def test_a_changed_value_or_salt_fails():
    recs = make()
    bad = json.loads(json.dumps(recs))
    bad[0]["values"]["arguments"]["amount"] = 9999
    assert "values.arguments digest_mismatch" in verify_trail(bad, PEERS).problems[0]
    bad = json.loads(json.dumps(recs))
    bad[0]["salts"]["arguments"] = "nope"
    assert "values.arguments bad_salt" in verify_trail(bad, PEERS).problems[0]
    bad = json.loads(json.dumps(recs))
    bad[0]["values"]["arguments"]["amount"] = 2**53 + 1
    assert "values.arguments not_ijson" in verify_trail(bad, PEERS).problems[0]
    bad = json.loads(json.dumps(recs))
    bad[2]["values"] = {"from": "x"}
    assert "not signed as a digest" in verify_trail(bad, PEERS).problems[0]


def test_salt_hides_guessable_values():
    a, b = value_digest(10, "0" * 32), value_digest(10, "1" * 32)
    assert a["vernot_digest"] == SALTED_DIGEST and a["sha256"] != b["sha256"]


def test_plain_trails_are_unchanged():
    t = Trail(Vernot(ME, PEERS))
    t.call("k", "quote", {"lane": "CHI-DAL"})
    assert "values" not in t.records[0]
    assert verify_trail(t.records, PEERS).ok


def test_trail_stamps_blind_by_default():
    from vernot.stamp import Stamper
    sent = []

    def post(url, headers, body, timeout):
        if url.endswith("/agent/stopped"):  # no stamp
            return 404, b"{}"
        sent.append(body)
        return 200, json.dumps({"stamped": True, "receipt": {"i": len(sent)}}).encode()

    t = Trail(Vernot(ME, PEERS), stamper=Stamper("https://stamp.test", "k", post=post), stamp="required")
    t.call("k", "transfer", {"to": "ACME"})
    assert sent and all(b[0] == 0xB1 for b in sent) and b"ACME" not in sent[0]
