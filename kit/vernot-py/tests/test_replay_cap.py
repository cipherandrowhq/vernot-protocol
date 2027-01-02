# SPDX-License-Identifier: Apache-2.0
"""Seen-set bounds (spec 11.2): timed sweep of expired pairs and a per-key cap."""
import pytest

from vernot.verify import ReplayGuard

T0 = 1796551200000
A, B = "a" * 64, "b" * 64


def test_sweeps_expired_pairs():
    t = [T0]
    g = ReplayGuard(window_ms=60_000, max_window_ms=60_000, verifier_skew_ms=0, now=lambda: t[0])
    for i in range(50):
        assert g.check(A, f"m{i}", t[0]) is None
    assert len(g._seen) == 50
    t[0] += 120_000
    assert g.check(A, "later", t[0]) is None
    assert len(g._seen) == 1


def test_per_key_cap():
    t = [T0]
    g = ReplayGuard(window_ms=60_000, max_window_ms=60_000, verifier_skew_ms=0, now=lambda: t[0], per_key_cap=3)
    for i in ("1", "2", "3"):
        assert g.check(A, i, t[0]) is None
    assert g.check(A, "4", t[0]) == "replay"
    assert g.check(B, "1", t[0]) is None
    assert g.check(A, "1", t[0]) == "replay"
    t[0] += 120_000
    assert g.check(A, "4", t[0]) is None


def test_a_window_above_5_minutes_warns_that_it_is_in_memory():
    import warnings
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        ReplayGuard()
    with pytest.warns(RuntimeWarning, match="survive a restart"):
        ReplayGuard(window_ms=300_001)


def test_the_readme_start_guard_refuses_the_first_30_seconds():
    import pathlib
    import re
    text = (pathlib.Path(__file__).parents[1] / "README.md").read_text()
    code = re.search(r"class StartGuard\(ReplayGuard\):\n(?:    .*\n)+", text).group(0)
    ns = {"ReplayGuard": ReplayGuard, "time": type("t", (), {"time": staticmethod(lambda: T0 / 1000)})}
    exec(code, ns)
    clock = [T0]
    g = ns["StartGuard"](now=lambda: clock[0])
    assert g.check(A, "m", T0 - 1) == "stale"
    assert g.check(A, "m", T0 + 29_999) == "stale"  # accepted before the restart, from a fast clock
    clock[0] = T0 + 30_000
    assert g.check(A, "n", T0 + 30_000) is None
    assert g.check(A, "n", T0 + 30_000) == "replay"
