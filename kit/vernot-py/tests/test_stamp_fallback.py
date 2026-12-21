# SPDX-License-Identifier: Apache-2.0
"""Stamper with a fallback address: tried only when the first does not answer, sticky for a window."""
import json

from vernot import Stamper

WIRE = bytes(range(1, 9))
OK = (200, json.dumps({"stamped": True, "receipt": {"r": 1}, "stamps_this_month": 1}).encode())


def rig(handlers, **kw):
    calls = []
    clock = {"t": 1000.0}

    def post(url, headers, data, timeout):
        host = url.split("/")[2]
        calls.append(host)
        h = handlers.get(host)
        if h is None:
            raise OSError("unreachable")
        return h()

    s = Stamper("https://a.example", "vn_test", post=post, now=lambda: clock["t"], fallback_url="https://b.example", blind=False, base_delay_s=0.001, **kw)
    return s, calls, clock


def test_primary_answers_fallback_untouched():
    s, calls, _ = rig({"a.example": lambda: OK, "b.example": lambda: OK})
    assert s.stamp(WIRE).status == "stamped"
    assert calls == ["a.example"]


def test_fallback_when_primary_unreachable_and_sticky_then_back():
    s, calls, clock = rig({"b.example": lambda: OK})
    assert s.stamp(WIRE).status == "stamped"
    assert calls == ["a.example", "b.example"]
    calls.clear()
    s.stamp(b"another-wire")
    assert calls == ["b.example"]
    clock["t"] += 61
    calls.clear()
    s.stamp(b"third-wire!")
    assert calls[0] == "a.example"


def test_503_moves_on_but_429_402_and_4xx_do_not():
    s, calls, _ = rig({"a.example": lambda: (503, b"{}"), "b.example": lambda: OK})
    assert s.stamp(WIRE).status == "stamped"
    assert calls == ["a.example", "b.example"]
    for code in (429, 402, 401, 422):
        s, calls, _ = rig({"a.example": lambda c=code: (c, b"{}"), "b.example": lambda: OK})
        s.stamp(WIRE)
        assert calls == ["a.example"], code


def test_both_down_queues_the_stamp():
    s, calls, _ = rig({"a.example": lambda: (503, b"{}"), "b.example": lambda: (503, b"{}")})
    assert s.stamp(WIRE).status == "pending"
    assert len(s.store.load()) == 1


def test_without_fallback_unchanged():
    calls = []

    def post(url, headers, data, timeout):
        calls.append(url)
        return 503, b"{}"

    s = Stamper("https://a.example", "k", post=post, blind=False, base_delay_s=0.001)
    assert s.stamp(WIRE).status == "pending"
    assert calls == ["https://a.example/v1/stamp"]
