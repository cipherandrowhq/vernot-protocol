# SPDX-License-Identifier: Apache-2.0
"""Trail.seal() catches records cut from the end; receipts keep a stamped trail valid after key expiry."""
import copy
import dataclasses
import json
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

import pytest

from vernot import Vernot, create_identity, public_record
from vernot.message import VernotError
from vernot.receipts import TrustedLog
from vernot.trail import Trail, verify_trail
from vernot.verify import KeyRecord, StaticKeyResolver

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "kit/vernot-py/scripts/trail-interop.ts"
TSX = ROOT / "node_modules/.bin/tsx"
needs_ts = pytest.mark.skipif(not TSX.exists() or shutil.which("node") is None, reason="needs the TypeScript checkout (npm ci)")

ME = create_identity(seed=bytes([7]) * 32)
PEERS = [public_record(ME)]


def five(t):
    t.call("k1", "transfer", {"amount": 10})
    t.result("k1", "ok")
    t.call("k2", "transfer", {"amount": 999_999})
    t.result("k2", "ok")
    t.output("done")


def iso(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{int(ms) % 1000:03d}Z"


def tsx(*args):
    r = subprocess.run([str(TSX), str(SCRIPT), *args], cwd=ROOT, capture_output=True, text=True, timeout=180)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_unsealed_cut_verifies_but_require_sealed_refuses():
    t = Trail(Vernot(ME, PEERS))
    five(t)
    cut = verify_trail(t.records[:2], PEERS)
    assert cut.ok and not cut.sealed and cut.records == 2
    strict = verify_trail(t.records[:2], PEERS, require_sealed=True)
    assert not strict.ok and "not sealed" in " ".join(strict.problems)


def test_sealed_trail_catches_every_cut_and_refuses_more():
    t = Trail(Vernot(ME, PEERS))
    five(t)
    end = t.seal()
    assert end["kind"] == "task_result" and end["seq"] == 5
    full = verify_trail(t.records, PEERS, require_sealed=True)
    assert full.ok and full.sealed and full.records == 6 and full.head == end["wire_sha256"], full.problems
    for n in range(6):
        assert not verify_trail(t.records[:n], PEERS, require_sealed=True).ok, n
    with pytest.raises(VernotError) as e:
        t.output("more")
    assert e.value.code == "trail_sealed"


def test_record_after_the_closing_record_is_refused():
    a = Trail(Vernot(ME, PEERS), trail_id="trail_same")
    a.call("k", "x", {})
    a.seal()
    b = Trail(Vernot(ME, PEERS), trail_id="trail_same")
    b._seq, b._prev = 2, a.records[1]["wire_sha256"]
    extra = b.output("smuggled")
    r = verify_trail(a.records + [extra], PEERS)
    assert not r.ok and "after the trail's closing record" in " ".join(r.problems)


def test_head_must_match():
    t = Trail(Vernot(ME, PEERS))
    five(t)
    head = verify_trail(t.records, PEERS).head
    assert verify_trail(t.records, PEERS, head=head).ok
    assert not verify_trail(t.records[:4], PEERS, head=head).ok


@needs_ts
def test_sealed_trails_cross_check_both_ways(tmp_path):
    for c in tsx("sealed"):
        rec = KeyRecord(c["key_id"], bytes.fromhex(c["public_key"]), c["alg"], "", "", "2026-01-01T00:00:00.000Z", None, None)
        rep = verify_trail(c["records"], [rec], require_sealed=True)
        assert rep.ok and rep.sealed and rep.records == 3, (c["hybrid"], c["format"], rep.problems)
        assert not verify_trail(c["records"][:2], [rec], require_sealed=True).ok
    out = []
    for hybrid in (False, True):
        me = create_identity(hybrid, bytes([0x24]) * (64 if hybrid else 32))
        t = Trail(Vernot(me, []))
        t.call("k", "quote", {"lane": "CHI→DAL"})
        t.result("k", "ok")
        t.seal()
        base = {"key_id": me.key_id, "public_key": me.public_key.hex(), "alg": me.alg}
        out.append({**base, "records": t.records, "require_sealed": True})
        out.append({**base, "records": t.records[:2], "require_sealed": True})
    f = tmp_path / "py-sealed.json"
    f.write_text(json.dumps(out))
    res = tsx("verify", str(f))
    assert [r["ok"] for r in res] == [True, False, True, False], res
    assert res[0]["sealed"] and res[2]["sealed"]


@needs_ts
def test_typescript_stamped_trail_verifies_after_key_expiry():
    c = tsx("stamped")
    now = time.time() * 1000
    live = KeyRecord(c["key_id"], bytes.fromhex(c["public_key"]), c["alg"], "agent", "owner", iso(now - 2 * 3600_000), None, None)
    expired = dataclasses.replace(live, expires_at=iso(now - 1))
    attester = KeyRecord(c["attester"]["key_id"], bytes.fromhex(c["attester"]["public_key"]), "ML-DSA-44", "attester", "log", iso(0), None, None)
    resolver = StaticKeyResolver([attester])
    logs = [TrustedLog(bytes.fromhex(c["log"]["public_key"]), c["log"]["origin"])]
    recs = c["records"]

    assert verify_trail(recs, [live], require_sealed=True).ok
    plain = verify_trail(recs, [expired])
    assert not plain.ok and "expired" in plain.problems[0]
    good = verify_trail(recs, [expired], require_sealed=True, receipt_resolver=resolver, receipt_logs=logs)
    assert good.problems == [] and good.ok and good.sealed and good.stamped == 4

    swapped = copy.deepcopy(recs)
    swapped[1]["stamp"] = swapped[0]["stamp"]
    bad = verify_trail(swapped, [live], receipt_resolver=resolver, receipt_logs=logs)
    assert not bad.ok and bad.problems[0].startswith("record 1: receipt")
    # A wrong log key: no receipt holds.
    other = [TrustedLog(bytes(len(logs[0].public_key)), logs[0].origin)]
    assert not verify_trail(recs, [expired], receipt_resolver=resolver, receipt_logs=other).ok
