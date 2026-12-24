# SPDX-License-Identifier: Apache-2.0
import io
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "vernot-py", "tests"))
from _trail_helpers import FakeStampService  # noqa: E402
from vernot import Stamper, Vernot, create_identity, public_record  # noqa: E402
from vernot_evidence import EvidenceRecorder, read_log, verify_evidence  # noqa: E402


def drive(path, stamper=None, n=30):
    me = create_identity()
    v = Vernot(me, [], format="binary")
    rec = EvidenceRecorder(v, str(path), "car-17", stamper=stamper, checkpoint_every_records=10)
    chunks = {}
    for i in range(n):
        d = f"cam-{i}".encode() * 50
        chunks[("cam", i)] = d
        ref = rec.sample("cam", d, t_ns=1000 + i)
        if i % 5 == 4:
            lid = rec.sample("lidar", b"sweep%d" % i, t_ns=1000 + i)
            rec.decision([ref, lid], model={"name": "planner", "version": "4.2"}, plan=b"plan%d" % i, command=b"steer 0.1", t_ns=1000 + i)
    rec.close()
    return [public_record(me, "car-17", "acme")], chunks


def lines(p):
    return open(p, "rb").read().split(b"\n")[:-1]


def write(p, ls):
    open(p, "wb").write(b"\n".join(ls) + b"\n")


def test_roundtrip_and_data(tmp_path):
    p = tmp_path / "d.jsonl"
    peers, chunks = drive(p)
    r = verify_evidence(str(p), peers, data=lambda s, q: chunks.get((s, q)), salt=str(p) + ".salt")
    assert r.ok, r.problems
    assert r.unsigned_tail == 0 and r.signed_count == r.records and r.checkpoints >= 3
    assert r.data_checked == 30 and r.data_missing == 6


def test_changed_chunk_hash_breaks(tmp_path):
    p = tmp_path / "d.jsonl"
    peers, _ = drive(p)
    ls = lines(p)
    i = next(i for i, l in enumerate(ls) if b'"k":"s"' in l)
    ls[i] = ls[i].replace(b'"size":', b'"size":1')
    write(p, ls)
    assert not verify_evidence(str(p), peers).ok


def test_changed_data_fails(tmp_path):
    p = tmp_path / "d.jsonl"
    peers, chunks = drive(p)
    chunks[("cam", 3)] = b"edited"
    r = verify_evidence(str(p), peers, data=lambda s, q: chunks.get((s, q)), salt=str(p) + ".salt")
    assert any("cam#3 data does not match" in x for x in r.problems)


def test_removed_record_breaks(tmp_path):
    p = tmp_path / "d.jsonl"
    peers, _ = drive(p)
    ls = lines(p)
    del ls[next(i for i, l in enumerate(ls) if b'"k":"d"' in l)]
    write(p, ls)
    r = verify_evidence(str(p), peers)
    assert not r.ok and any("head differs" in x or "names" in x for x in r.problems)


def test_edited_decision_breaks(tmp_path):
    p = tmp_path / "d.jsonl"
    peers, _ = drive(p)
    ls = lines(p)
    i = next(i for i, l in enumerate(ls) if b'"k":"d"' in l)
    ls[i] = ls[i].replace(b'"version":"4.2"', b'"version":"4.1"')
    write(p, ls)
    assert not verify_evidence(str(p), peers).ok


def test_removed_checkpoint_breaks(tmp_path):
    p = tmp_path / "d.jsonl"
    peers, _ = drive(p)
    ls = lines(p)
    cps = [i for i, l in enumerate(ls) if b'"k":"c"' in l]
    del ls[cps[1]]
    write(p, ls)
    r = verify_evidence(str(p), peers)
    assert any("removed or reordered" in x or "does not follow" in x for x in r.problems)


def test_other_key_fails(tmp_path):
    p = tmp_path / "d.jsonl"
    drive(p)
    assert not verify_evidence(str(p), [public_record(create_identity(), "car-17", "acme")]).ok


def test_unsigned_tail_is_reported_not_trusted(tmp_path):
    p = tmp_path / "d.jsonl"
    me = create_identity()
    rec = EvidenceRecorder(Vernot(me, [], format="binary"), str(p), "car-1", checkpoint_every_s=1e9, checkpoint_every_records=10**9)
    for i in range(5):
        rec.sample("imu", b"x%d" % i)
    rec.checkpoint()
    for i in range(3):
        rec.sample("imu", b"y%d" % i)
    rec._f.flush()  # a crash here leaves 3 records after the last checkpoint
    r = verify_evidence(str(p), [public_record(me, "car-1", "acme")])
    assert r.ok and r.signed_count == 5 and r.unsigned_tail == 3


def test_decision_input_must_match(tmp_path):
    p = tmp_path / "d.jsonl"
    me = create_identity()
    rec = EvidenceRecorder(Vernot(me, [], format="binary"), str(p), "car-1")
    ref = rec.sample("cam", b"frame")
    rec.decision([dict(ref, sha256="0" * 64)], model={"name": "m"}, command=b"go")
    rec.close()
    r = verify_evidence(str(p), [public_record(me, "car-1", "acme")])
    assert any("hash differs" in x for x in r.problems)


def test_stamps_are_blind_and_sparse(tmp_path):
    p = tmp_path / "d.jsonl"
    svc = FakeStampService()
    st = Stamper("https://stamp.test", "test-key", post=svc)
    drive(p, stamper=st)
    recs, _ = read_log(str(p))
    stamps = [r for r in recs if r["k"] == "t"]
    cps = [r for r in recs if r["k"] == "c"]
    assert 1 <= len(stamps) < len(cps) + 1 and len(svc.wires) == len(stamps)
    assert all(r["stamp"]["status"] == "stamped" for r in stamps)
    assert stamps[-1]["cp"] == len(cps) - 1  # the final checkpoint is stamped
    assert all(len(w) < 3000 for w in svc.wires)  # digest + signature, not the log


def test_mcap_roundtrip_and_tamper(tmp_path):
    from mcap.writer import CompressionType, Writer
    from vernot_evidence.mcap_io import EvidenceMcapWriter, check_mcap
    p, m = tmp_path / "d.jsonl", tmp_path / "d.mcap"
    me = create_identity()
    rec = EvidenceRecorder(Vernot(me, [], format="binary"), str(p), "car-9")
    fh = open(m, "wb")
    w = EvidenceMcapWriter(rec, Writer(fh, compression=CompressionType.NONE))
    w.start()
    ch = w.register_channel("/imu", "raw", 0)
    for i in range(20):
        w.add_message(ch, 1000 + i, b"imu%d" % i, 1000 + i)
    w.finish()
    fh.close()
    rec.close()
    r = verify_evidence(str(p), [public_record(me, "car-9", "acme")])
    assert r.ok and check_mcap(str(m), r, salt=str(p) + ".salt") == []
    raw = bytearray(open(m, "rb").read())
    k = raw.find(b"imu7")
    raw[k:k + 4] = b"imu9"
    open(m, "wb").write(bytes(raw))
    assert any("/imu#7" in x for x in check_mcap(str(m), r, salt=str(p) + ".salt"))


def test_ros2_attach_standin(tmp_path):
    from vernot_evidence.ros2 import attach
    got = {}

    class Node:
        def create_subscription(self, t, topic, cb, qos, raw=False):
            assert raw
            got[topic] = cb
            return object()
    p = tmp_path / "d.jsonl"
    me = create_identity()
    rec = EvidenceRecorder(Vernot(me, [], format="binary"), str(p), "car-2")
    attach(Node(), rec, [("/lidar", object)])
    got["/lidar"](b"sweep0")
    got["/lidar"](b"sweep1")
    rec.close()
    r = verify_evidence(str(p), [public_record(me, "car-2", "acme")], data=lambda s, q: b"sweep%d" % q, salt=str(p) + ".salt")
    assert r.ok and r.data_checked == 2


def test_a_key_that_cannot_work_never_stops_a_recording(tmp_path, monkeypatch, capsys):
    from vernot_evidence._cli import open_recording
    monkeypatch.setenv("VERNOT_API_KEY", "vn_live_SECRET\nX")
    open_recording(str(tmp_path / "log.jsonl"), "robot-1", key=str(tmp_path / "identity.json")).close()
    err = capsys.readouterr().err
    assert "recording without stamps" in err and "SECRET" not in err
