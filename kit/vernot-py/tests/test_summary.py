"""Readable summaries: signed for one receipt, checked with the same rules as the TypeScript side."""
import base64
import json

import pytest

from vernot import JsonFileStampStore, Stamper, Vernot, create_identity, public_record
from vernot.summary import SUMMARY_KEY, SUMMARY_MAX, clean_summary, stamp_digest
from vernot.trail import Trail, from_envelope
from vernot.verify import sj_signing_input  # noqa: F401  (the bytes the signature covers)

LINE = "Paid Northside Supply $120 for invoice 1042"


def says(step):
    if step["kind"] == "tool_result":
        a = step["arguments"]
        return f"Paid {a['to']} ${a['amount']} for invoice 1042"


def opened(h):
    return json.loads(base64.urlsafe_b64decode(h + "=" * (-len(h) % 4)))


def run(summary, blind=True, stamp="required", answers=(), **kw):
    me, seen, left = create_identity(), [], list(answers)

    def post(url, headers, body, timeout):
        if url.endswith("/agent/stopped"):  # no stamp
            return 404, b"{}"
        seen.append(headers.get("Vernot-Summary"))
        return left.pop(0) if left else 200, b'{"stamped": true, "receipt": {}}'
    s = Stamper("https://api.test", "k", post=post, blind=blind, base_delay_s=0.001, **kw)
    t = Trail(Vernot(me, [public_record(me)]), stamper=s, stamp=stamp, summary=summary)
    t.call("1", "pay", {"to": "Northside Supply", "amount": 120})
    t.result("1", {"ok": True})
    t.close()
    s.close(5)
    return me, t, seen


@pytest.mark.parametrize("blind", [True, False])
def test_the_line_names_exactly_its_receipt(blind):
    me, t, seen = run(says, blind)
    assert seen[0] is None
    env = opened(seen[1])
    assert env["message"]["content"] == LINE and env["key_id"] == me.key_id
    assert env["message"]["metadata"][SUMMARY_KEY] == {"v": 1, "message_sha256": stamp_digest(from_envelope(t.records[1]["envelope"]), blind, me.public_key)}


def test_nothing_without_it_and_a_mistake_never_stops_the_record():
    for f in (None, lambda s: 1 / 0, lambda s: 5):
        _, t, seen = run(f)
        assert len(t.records) == 2 and seen == [None, None]


def test_kept_in_the_queue(tmp_path):
    _, _, seen = run(says, stamp="best_effort", answers=[503, 503], store=JsonFileStampStore(str(tmp_path / "q.json")))
    assert [opened(x)["message"]["content"] for x in seen if x][-1] == LINE


def test_one_line_of_plain_text():
    assert clean_summary(" Paid\n\t Ana \u202e x\ud800\ufeff ") == "Paid Ana x"
    assert clean_summary(" \n ") is None and clean_summary(5) is None
    assert len(clean_summary("x" * 300)) == SUMMARY_MAX
