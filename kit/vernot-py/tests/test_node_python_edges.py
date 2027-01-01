# SPDX-License-Identifier: Apache-2.0
"""Cases harness/fuzz/node-python.fuzz.ts found Node and Python deciding differently, pinned on the Python side.

src/vernot/__tests__/nodePythonEdges.spec.ts holds the same cases: change both together. Every object here is
signed by a trusted key, so the check under test is the one that answers.
"""
import json

import pytest

from vernot import create_identity, mldsa44, public_record
from vernot.acceptance import parse_acceptance
from vernot.approval import APPROVAL_CONTEXT, sign_approval, verify_approval
from vernot.delegation import DELEGATION_META_KEY, GRANT_CONTEXT, check_message_delegation, issue_grant, parse_chain, sign_with_context
from vernot.grant_revocation import GRANT_REVOCATION_CONTEXT, GRANT_STATUS_CONTEXT, read_grant_status, revoke_grant, verify_grant_revocation
from vernot.jcs import IJsonError, jcs, parse_ijson
from vernot.registry_feed import REGISTRY_SIG_CONTEXT, _hashes, verify_signed_record
from vernot.receipts import _parse_body
from vernot.verify import StaticKeyResolver, VerifyResult, b64url, verify_nq
from vernot.witness import _body_fields
from vernot.wag import check_wag_caller

T0 = 1796551200000
T = "2026-12-06T10:00:00.000Z"
EMOJI = "\U0001f600"
JANE, BOT = create_identity(), create_identity()
RES = StaticKeyResolver([public_record(JANE, "jane", "acme"), public_record(BOT, "bot", "acme")])
REGISTRY_PK, REGISTRY_SEED = mldsa44.keygen(bytes([9]) * 32)


def now():
    return T0


def nest(n):
    return '{"a":' * n + "1" + "}" * n


def signable(body):
    try:
        return jcs(body).encode()
    except (IJsonError, ValueError, RecursionError):
        return json.dumps(body).encode()


def resign(o, change, context):
    """Puts `change` into a signed object and signs it again, as its own signer could."""
    body = {k: v for k, v in {**o, **change}.items() if k != "sig"}
    return {**body, "sig": b64url(sign_with_context(JANE, signable(body), context))}


def by_registry(body, context):
    return {**body, "signature": b64url(mldsa44.sign(signable(body), REGISTRY_SEED, context))}


GRANT = issue_grant(JANE, BOT.key_id, ["mcp:tool:*"], now=now)
PAY = {"action": "mcp:tool:pay", "args": {"amount": 5}}


def use_grant(change, action=PAY):
    text = json.dumps([resign(GRANT, change, GRANT_CONTEXT)])
    r = check_message_delegation({"metadata": {DELEGATION_META_KEY: text}}, BOT.key_id, action, RES, [JANE.key_id], required=True, at=T0)
    return "ok" if r["ok"] else r["reason"]


def test_grant_lengths_count_utf16():
    assert use_grant({"id": EMOJI * 64}) == "ok"
    for bad in ({"id": EMOJI * 65}, {"principal": EMOJI * 257}, {"scope": ["mcp:tool:*", "mcp:" + EMOJI * 127]}):
        assert use_grant(bad) == "delegation_invalid"


@pytest.mark.parametrize("c", ["\u001c", "\u0085", "\u00a0", "\ufeff"])
def test_grant_names_hold_no_white_space(c):
    assert use_grant({"scope": [f"mcp:tool:a{c}", "*"]}) == "delegation_invalid"
    assert use_grant({}, {"action": f"mcp:tool:a{c}"}) != "ok"


@pytest.mark.parametrize("start,end", [("2026-02-30T00:00:00.000Z", "2026-03-04T00:00:00.000Z"), ("1969-12-31T23:59:59.999Z", "1970-01-02T00:00:00.000Z")])
def test_grant_times_are_real(start, end):
    assert use_grant({"not_before": start, "expires_at": end}) == "delegation_invalid"


def test_grant_that_is_not_ijson_is_refused_without_raising():
    assert use_grant({"id": "\ud800"}) == "delegation_invalid"
    assert use_grant({"caveats": [{"type": "max", "field": "/amount", "value": 2**60}]}) == "delegation_invalid"
    assert use_grant({"caveats": [{"type": "new_rule", "v": json.loads(nest(400))}]}) == "delegation_invalid"


def test_very_deep_chain_text_is_refused_without_raising():
    for t in ("[" * 30_000, "[" * 30_000 + "]" * 30_000, f"[{nest(9000)}]"):
        assert parse_chain(t) is None


def test_a_list_place_thousands_of_digits_long_fails_a_limit():
    action = {"action": "mcp:tool:pay", "args": {"l": [1]}}
    assert use_grant({"caveats": [{"type": "max", "field": "/l/" + "9" * 5000, "value": 5}]}, action) == "delegation_caveat"


def test_a_number_too_large_for_a_double_fails_a_limit():
    big = {"action": "mcp:tool:pay", "args": {"amount": int("1" * 400)}}
    assert use_grant({"caveats": [{"type": "max", "field": "/amount", "value": 100}]}, big) == "delegation_caveat"
    assert use_grant({"caveats": [{"type": "in", "field": "/amount", "values": [5]}]}, big) == "delegation_caveat"


def test_approvals_follow_the_same_rules():
    a = sign_approval(JANE, BOT.key_id, "mcp:tool:pay", "0" * 64, now=now)

    def check(change):
        r = verify_approval(resign(a, change, APPROVAL_CONTEXT), RES, [JANE.key_id], at=T0)
        return "ok" if r["ok"] else r["reason"]
    assert check({"id": EMOJI * 64}) == "ok"
    for bad in ({"id": EMOJI * 65}, {"id": "\ud800"}, {"action": "mcp:tool:a\u0085"}, {"action": "mcp:tool:a\ufeff"},
                {"signed_at": "2026-02-30T00:00:00.000Z"}, {"principal": EMOJI * 257}):
        assert check(bad) == "approval_invalid", bad


def test_grant_revocations():
    r = revoke_grant(JANE, GRANT, now=now)

    def check(change):
        return verify_grant_revocation(resign(r, change, GRANT_REVOCATION_CONTEXT), RES)["ok"]
    assert check({}) and check({"grant_id": EMOJI * 64})
    for bad in ({"signed_at": "2026-02-30T00:00:00.000Z"}, {"grant_id": EMOJI * 65}, {"grant_id": "\ud800"}):
        assert not check(bad), bad


def test_grant_status_answers():
    def read(s, issued_at=T):
        body = {"status": {"issuer": JANE.key_id, "grant_id": GRANT["id"], "revoked": False, **s}, "issued_at": issued_at}
        return read_grant_status(by_registry(body, GRANT_STATUS_CONTEXT), REGISTRY_PK, JANE.key_id, GRANT["id"], T0)
    assert read({}) == "active"
    assert read({"revoked": True, "revoked_at": "2026-02-30T00:00:00.000Z"}) == "unavailable"
    assert read({}, "2026-11-31T10:00:00.000Z") == "unavailable"


def test_signed_acceptance():
    def text(**o):
        return jcs({"v": 1, "wire_sha256": "0" * 64, "signer": "1" * 64, "message_id": "m", "decision": "accepted", **o})
    assert parse_acceptance(text(message_id=EMOJI * 64)) is not None
    assert parse_acceptance(text(message_id=EMOJI * 65)) is None
    assert parse_acceptance(text().replace('"m"', '"\\ud800"')) is None
    assert parse_acceptance(nest(30_000)) is None


def test_signed_key_records():
    record = {"key_id": JANE.key_id, "public_key": b64url(JANE.public_key), "algorithm": "ML-DSA-44", "agent_id": "jane", "owner": "acme",
              "registered_at": T, "expires_at": None, "revoked_at": None}

    def check(change, issued_at=T):
        return verify_signed_record(by_registry({"record": {**record, **change}, "issued_at": issued_at}, REGISTRY_SIG_CONTEXT), REGISTRY_PK, JANE.key_id, T0)
    assert check({}).key_id == JANE.key_id
    assert check({"codebook_version": 1.0}) is not None
    for pk in (5, None, "", "not base64url!"):
        assert check({"public_key": pk}) is None
    assert check({}, "2026-12-06T10:00:00Z") is None


def test_feed_proofs_are_lists_of_hashes():
    assert _hashes(["00" * 32]) == [bytes(32)]
    for bad in (None, ["zz"], ["0"], [None], ["AA" * 32]):
        assert _hashes(bad) is None


def test_a_checkpoint_size_thousands_of_digits_long_is_refused_without_raising():
    body = f"log.test\n{'9' * 5000}\n{'A' * 43}=\nvernot-time {T}\n"
    assert _parse_body(body) is None
    assert _body_fields(body) is None


def test_json_nesting_limit():
    assert parse_ijson(nest(256))
    with pytest.raises(IJsonError):
        parse_ijson(nest(257))


def test_wires_too_short_to_read():
    assert verify_nq(b"", RES).reject_reason == "unknown_version"
    assert verify_nq(b"\x11" + bytes(3 + 32 + 2420), RES).reject_reason == "truncated"


def test_token_expiry_too_large_for_a_double():
    r = VerifyResult(True, "NQ2", key_id=BOT.key_id)
    claims = {"iss": "i", "sub": "s", "exp": 10**400}
    assert check_wag_caller(r, claims, access_token="t", bindings={"i": {"s": [BOT.key_id]}}).reason == "token_expired"
