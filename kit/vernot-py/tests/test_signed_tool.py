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


def test_the_tools_own_error_wins_over_a_failed_recording():
    import asyncio

    from _framework_helpers import required_once

    def boom():
        raise KeyError("mine")

    async def slow():
        await asyncio.sleep(9)

    async def cancel():
        t = asyncio.ensure_future(signed_tool(slow, trail=required_once())())
        await asyncio.sleep(0.05)
        t.cancel()
        await asyncio.gather(t, return_exceptions=True)
        return t.cancelled()
    with pytest.raises(KeyError, match="mine"):
        signed_tool(boom, trail=required_once())()
    assert asyncio.run(cancel())


def test_an_error_with_no_text_reaches_the_caller():
    class Odd(Exception):
        def __str__(self):
            raise KeyError("no text")

    def boom():
        raise Odd
    trail = Trail(json_v())
    with pytest.raises(Odd):
        signed_tool(boom, trail=trail)()
    assert_ok(trail.records)
