# SPDX-License-Identifier: Apache-2.0
"""A 401 for an API key that has worked keeps the stamp; a 401 for a key that never worked is still a refusal."""
import json

from vernot import Stamper
from vernot.stamp import MemoryStampStore


def W(n):
    return bytes([0x11, n % 256, 1, 2])


class Api:
    def __init__(self, status=200):
        self.status, self.calls = status, 0

    def __call__(self, url, headers, body, timeout):
        self.calls += 1
        if self.status == 200:
            return 200, json.dumps({"stamped": True, "receipt": {"n": self.calls}}).encode()
        return self.status, json.dumps({"error": "invalid_api_key" if self.status == 401 else "x"}).encode()


def make(api, **kw):
    told, errors = [], []
    st = Stamper("https://api.test", "k", post=api, blind=False, base_delay_s=60.0,
                 on_key_refused=told.append, on_error=lambda i, r: errors.append(r), **kw)
    return st, told, errors


def test_a_key_that_worked_keeps_its_stamps_and_tells_the_app_once():
    api = Api()
    st, told, errors = make(api)
    assert st.stamp(W(1)).status == "stamped"
    api.status = 401
    for i in (2, 3, 4):
        out = st.stamp(W(i))
        assert (out.status, out.reason) == ("pending", "invalid_api_key")
    calls = api.calls
    assert st.flush(force=True) == 3
    assert api.calls == calls + 1  # one call per flush, not one per stamp
    assert told == ["invalid_api_key"]
    api.status = 200
    assert st.flush(force=True) == 0
    assert st.stats() == {"stamped": 4, "dropped": 0, "pending": 0}
    assert errors == []
    st.close(timeout_s=0)


def test_a_key_that_never_worked_is_refused_at_once():
    st, told, errors = make(Api(401))
    out = st.stamp(W(1))
    assert (out.status, out.http_status) == ("rejected", 401)
    assert told == [] and errors == ["invalid_api_key"]
    bg, _, bg_errors = make(Api(401), mode="background")
    bg.stamp(W(1))
    bg.close(timeout_s=1)
    assert bg_errors == ["invalid_api_key"]


def test_saved_stamps_survive_a_restart_into_a_refused_key():
    store = MemoryStampStore()
    a, _, _ = make(Api(503), store=store)
    a.stamp(W(1))
    b, told, _ = make(Api(401), store=store)
    assert b.flush(force=True) == 1
    assert told == ["invalid_api_key"]
    c, _, _ = make(Api(200), store=store)
    assert c.flush(force=True) == 0


def test_other_refusals_are_still_final():
    api = Api()
    st, _, _ = make(api)
    st.stamp(W(1))
    for code in (400, 402, 403, 422):
        api.status = code
        assert st.stamp(W(code)).status != "pending"
    assert st.stats() == {"stamped": 1, "dropped": 4, "pending": 0}


def test_a_page_from_something_in_between_keeps_the_stamp_once_the_service_has_worked():
    for code in (401, 403, 404, 407):
        good = lambda u, h, b, t: (200, b'{"stamped": true, "receipt": {"n": 1}}')
        page = lambda u, h, b, t, code=code: (code, b"<html>Blocked</html>")
        now = [good]
        st, told, errors = make(lambda *a: now[0](*a))
        st.stamp(W(1))
        now[0] = page
        out = st.stamp(W(2))
        assert (out.status, out.reason) == ("pending", f"http {code}, not an answer from VERNOT")
        assert st.flush(force=True) == 1
        now[0] = good
        assert st.flush(force=True) == 0
        assert st.stats() == {"stamped": 2, "dropped": 0, "pending": 0}
        assert len(told) == 1 and errors == []
        st.close(timeout_s=0)


def test_a_wrong_address_that_never_worked_is_said_at_once():
    st, _, _ = make(lambda u, h, b, t: (404, b"<html>"))
    out = st.stamp(W(1))
    assert (out.status, out.http_status) == ("rejected", 404)
