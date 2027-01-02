"""A receipt that comes after an outage, also in the next run, is kept beside the trail and read back with it."""
import json

from vernot.sdk import Vernot, create_identity
from vernot.stamp import JsonFileStampStore, Stamper
from vernot.trail import Trail, load_trail

ME = create_identity()


def _stamper(tmp_path, monkeypatch, up, **kw):
    def post(self, path, headers, body, *a, **k):
        if not up[0]:
            raise OSError("no network")
        return 200, json.dumps({"stamped": True, "receipt": {"id": "r", "n": len(body)}}).encode()
    monkeypatch.setattr(Stamper, "_post_api", post)
    return Stamper("https://cloud.example", "vn_test_abcdefgh", signer_public_key=ME.public_key, store=JsonFileStampStore(str(tmp_path / "queue.json")), **kw)


def test_the_next_run_keeps_the_receipts_of_the_last_one(tmp_path, monkeypatch):
    up, path = [False], str(tmp_path / "trails" / "one.jsonl")
    (tmp_path / "trails").mkdir()
    s = _stamper(tmp_path, monkeypatch, up)
    t = Trail(Vernot(ME, []), path=path, stamper=s, stop_check=False)
    t.call("a", "pay", {"amount": 5})
    t.result("a", "paid")
    t.flush()
    s.close(0.1)
    assert [r["stamp"]["status"] for r in load_trail(path)] == ["pending", "pending"]

    up[0] = True
    again = _stamper(tmp_path, monkeypatch, up)
    again.flush(force=True)  # before the new trail is there
    Trail(Vernot(ME, []), path=str(tmp_path / "trails" / "two.jsonl"), stamper=again, stop_check=False)
    again.close(5)
    recs = load_trail(path)
    assert [r["stamp"]["status"] for r in recs] == ["stamped", "stamped"]
    assert recs[0]["stamp"]["receipt"]["id"] == "r" and "stamp_id" not in recs[0]["stamp"]["receipt"]
    lines = (tmp_path / "trails" / "late-receipts.ndjson").read_text().splitlines()
    assert len(lines) == 2
    (tmp_path / "trails" / "late-receipts.ndjson").write_text("\n".join([*lines, '{"stamp_', "[]", "{}"]))
    assert [r["stamp"]["status"] for r in load_trail(path)] == ["stamped", "stamped"]


def test_a_receipt_that_came_in_time_is_not_kept_twice(tmp_path, monkeypatch):
    for mode in ("inline", "background"):
        s = _stamper(tmp_path, monkeypatch, [True], mode=mode)
        t = Trail(Vernot(ME, []), path=str(tmp_path / f"{mode}.jsonl"), stamper=s, stop_check=False)
        t.call("a", "pay", {"amount": 5})
        t.flush()
        s.close(5)
        assert load_trail(str(tmp_path / f"{mode}.jsonl"))[0]["stamp"]["status"] == "stamped"
    assert not (tmp_path / "late-receipts.ndjson").exists()
