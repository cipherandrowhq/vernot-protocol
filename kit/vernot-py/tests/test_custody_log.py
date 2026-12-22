"""Checked custody proofs in the public log (spec 12.2.1): the same answer as TypeScript on every shared case."""
import json
from pathlib import Path

import pytest

from vernot.custody_log import CUSTODY_LOG_REASONS, check_custody_in_feed, check_custody_log, custody_log_hash
from vernot.receipts import _ms
from vernot.registry_feed import RevocationFeedClient
from vernot.verify import from_b64url

DOC = json.loads((Path(__file__).resolve().parents[3] / "test-vectors" / "vernot-custody-log.json").read_text("utf-8"))
PK, ORIGIN, NOW = from_b64url(DOC["log"]["public_key"]), DOC["log"]["origin"], _ms(DOC["now"])
name = lambda c: c["name"]  # noqa: E731


@pytest.mark.parametrize("h", DOC["hashes"], ids=lambda h: h["key_id"][:8])
def test_hash(h):
    assert custody_log_hash(h["key_id"], h["custody"]) == h["custody_sha256"]


@pytest.mark.parametrize("case", DOC["cases"], ids=name)
def test_case(case):
    got = check_custody_log(case["key_id"], case["custody"], case["proof"], PK, ORIGIN, NOW)
    assert got.to_json() == case["result"]
    assert got.ok or got.reason in CUSTODY_LOG_REASONS


@pytest.mark.parametrize("feed", DOC["feeds"], ids=name)
def test_feed(feed):
    c = RevocationFeedClient(PK, ORIGIN, max_checkpoint_age_ms=86_400_000, now=lambda: NOW)
    for page in feed["pages"]:
        assert c.apply(page) == (True, "")
    assert c.revoked == feed["revoked"] and c.custody == feed["logged"]
    got = check_custody_in_feed(feed["key_id"], feed["custody"], c.custody, c.last_synced_at)
    assert (got.to_json() if got else None) == feed["result"]


@pytest.mark.parametrize("junk", [0, "x", [], {}, {"index": True, "entry": "", "proof": [], "checkpoint": ""},
                                  {"index": 0, "entry": "\ud800", "proof": [], "checkpoint": "x"}, {"index": 0, "entry": "", "proof": [1], "checkpoint": "x"}])
def test_junk_never_raises(junk):
    c = DOC["cases"][0]
    assert not check_custody_log(c["key_id"], c["custody"], junk, PK, ORIGIN, NOW).ok
    assert not check_custody_log(c["key_id"], junk, c["proof"], PK, ORIGIN, NOW).ok
