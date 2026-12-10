# SPDX-License-Identifier: Apache-2.0
"""signed_tool: any Python tool function, sync or async, recorded before it runs."""
import inspect

import pytest

from vernot import Trail, Vernot
from vernot.tools import signed_tool

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v


def test_sync_call_and_result_are_signed():
    trail = Trail(json_v())

    @signed_tool(trail=trail)
    def quote(lane: str, miles: float = 1.0) -> str:
        """Price a lane."""
        return f"{lane}: ${2.15 * miles:.2f}"

    assert quote("CHI-DAL", miles=100) == "CHI-DAL: $215.00"
    assert quote.__name__ == "quote" and quote.__doc__ == "Price a lane."
    assert list(inspect.signature(quote).parameters) == ["lane", "miles"]  # frameworks read this for the schema
    assert_ok(trail.records)
    k = by_kind(trail.records)
    assert k["tool_call"] == [{"name": "quote", "arguments": {"lane": "CHI-DAL", "miles": 100}}]
    assert k["tool_result"] == [{"output": "CHI-DAL: $215.00", "isError": False}]


async def test_async_and_errors():
    trail = Trail(json_v())

    @signed_tool(trail=trail, name="rates.lookup")
    async def lookup(**kw):
        raise ValueError("no rate")

    with pytest.raises(ValueError):
        await lookup(lane="X")
    assert_ok(trail.records)
    k = by_kind(trail.records)
    assert k["tool_call"][0] == {"name": "rates.lookup", "arguments": {"lane": "X"}}
    assert k["tool_result"][0]["isError"] is True and "no rate" in k["tool_result"][0]["output"]


def test_required_stamping_stops_the_tool():
    ran = []
    trail = Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required")

    @signed_tool(trail=trail)
    def act(x: int) -> int:
        ran.append(x)
        return x

    with pytest.raises(Exception, match="stamp_failed"):
        act(1)
    assert ran == []
