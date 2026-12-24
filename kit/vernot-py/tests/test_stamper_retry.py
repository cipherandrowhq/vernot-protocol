# SPDX-License-Identifier: Apache-2.0
"""A stamp queued during an outage gets its receipt without the caller doing anything (no start(), no flush())."""
import json
import os
import time

import pytest

from vernot import Stamper
from vernot.stamp import JsonFileStampStore, QueuedStamp


def W(n):
    return bytes([0x11, n, n + 1, n + 2])


def until(ok, s=2.0):
    end = time.time() + s
    while not ok() and time.time() < end:
        time.sleep(0.005)


class Api:
    def __init__(self, status=200):
        self.status, self.calls = status, 0

    def __call__(self, url, headers, body, timeout):
        self.calls += 1
        ok = self.status == 200
        return self.status, json.dumps({"stamped": True, "receipt": {"n": self.calls}} if ok else {"error": "x"}).encode()


def make(api, **kw):
    kw = {"base_delay_s": 0.01, "max_delay_s": 0.04, **kw}
    return Stamper("https://api.test", "k", post=api, blind=False, **kw)


def test_the_default_mode_sends_a_queued_stamp_again_when_the_service_is_back():
    api, got = Api(503), []
    st = make(api, on_receipt=lambda i, r: got.append(i))
    out = st.stamp(W(1))
    assert out.status == "pending"
    api.status = 200
    until(lambda: st.stats()["pending"] == 0)
    assert got == [out.id]
    assert st.stats() == {"stamped": 1, "dropped": 0, "pending": 0}
    st.close()


def test_close_ends_the_retries():
    api = Api(429)
    st = make(api)
    st.stamp(W(1))
    until(lambda: api.calls >= 4)
    assert api.calls >= 4
    st.close(timeout_s=0.05)
    n = api.calls
    time.sleep(0.12)
    assert api.calls == n
    assert st.stats()["pending"] == 1


def test_a_receipt_whose_on_receipt_raises_is_delivered_again_and_the_others_are_sent_once():
    api, got, fail = Api(503), [], [True]

    def on_receipt(i, r):
        if fail:
            fail.clear()
            raise RuntimeError("disk full")
        got.append(i)

    st = make(api, base_delay_s=60, max_delay_s=60, on_receipt=on_receipt)
    for i in range(1, 6):
        st.stamp(W(i))
    api.status, api.calls = 200, 0
    assert st.flush(force=True) == 1
    assert api.calls == 5
    assert st.pending()[0].last_error == "on_receipt: disk full"
    assert st.flush(force=True) == 0
    assert api.calls == 6 and len(set(got)) == 5
    assert st.stats()["stamped"] == 5
    st.close()


def test_on_rejected_that_raises_does_not_stop_the_run():
    def boom(*_):
        raise RuntimeError("boom")

    api = Api(503)
    st = make(api, base_delay_s=60, max_delay_s=60, on_rejected=boom)
    for i in range(1, 4):
        st.stamp(W(i))
    api.status = 422
    assert st.flush(force=True) == 0
    assert st.stats() == {"stamped": 0, "dropped": 3, "pending": 0}
    st.close()


def test_the_json_store_keeps_the_old_queue_when_a_write_fails_part_way(tmp_path):
    path = str(tmp_path / "q.json")
    store = JsonFileStampStore(path)
    first = QueuedStamp("a", "AA==", 1.0, 1, 2.0, "x")
    store.save([first])
    with pytest.raises(TypeError):
        store.save([first, QueuedStamp("b", object(), 1.0, 1, 2.0, "x")])  # fails after the first item is written
    assert store.load() == [first]
    assert os.listdir(tmp_path) == ["q.json"]


def test_a_rate_limit_answer_says_why_and_when_to_retry():
    said = "Over 600 requests a minute for this API key. Retry in 12 s."
    st = make(lambda *a: (429, json.dumps({"error": "rate_limited", "message": said}).encode()), base_delay_s=60, max_delay_s=60)
    assert st.stamp(W(1)).reason == f"http 429: {said}"
    st.close(timeout_s=0.01)
