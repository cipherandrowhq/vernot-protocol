# SPDX-License-Identifier: Apache-2.0
"""VernotPipecat on real Pipecat: registered through LLMService.register_function, called with real FunctionCallParams."""
from unittest.mock import MagicMock

import pytest

pytest.importorskip("pipecat")
from pipecat.services.llm_service import FunctionCallParams, LLMService

from vernot import Trail, Vernot
from vernot.pipecat import VernotPipecat

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v


def make_llm():
    class Llm(LLMService):
        pass
    return Llm()


def params(name, args, cb, call_id="call_1"):
    return FunctionCallParams(function_name=name, tool_call_id=call_id, arguments=args, llm=MagicMock(),
                              pipeline_worker=MagicMock(), context=MagicMock(), result_callback=cb)


async def test_calls_and_results_are_signed_and_registered_with_real_llm_service():
    vp = VernotPipecat(json_v(), redactable=False)
    llm = make_llm()
    got = []

    async def lookup_balance(p):
        await p.result_callback({"balance": 120})

    async def cb(r, *a, **kw):
        got.append(r)

    vp.register(llm, {"lookup_balance": lookup_balance})
    entry = llm._functions["lookup_balance"]
    await entry.handler(params("lookup_balance", {"acct": "A1"}, cb, "c9"))
    vp.close()
    assert got == [{"balance": 120}]
    assert_ok(vp.trail.records)
    k = by_kind(vp.trail.records)
    assert k["tool_call"][0]["arguments"] == {"acct": "A1"} and k["tool_result"][0]["output"] == {"balance": 120}
    assert vp.trail.records[-1]["kind"] != "tool_call"


async def test_handler_error_is_signed_and_model_is_told():
    vp = VernotPipecat(json_v())
    got = []

    async def boom(p):
        raise RuntimeError("db down")

    async def cb(r, *a, **kw):
        got.append(r)

    await vp.wrap("boom", boom)(params("boom", {}, cb))
    vp.close()
    assert "db down" in got[0]["error"]
    res = by_kind(vp.trail.records)["tool_result"][0]
    assert res["isError"] is True
    assert_ok(vp.trail.records)


async def test_before_call_stops_the_handler_after_signing_the_call():
    ran = []

    def deny(name, args):
        raise PermissionError("held")

    vp = VernotPipecat(json_v(), before_call=deny)

    async def h(p):
        ran.append(1)
        await p.result_callback("x")

    got = []

    async def cb(r, *a, **kw):
        got.append(r)

    await vp.wrap("pay", h)(params("pay", {"n": 1}, cb))
    vp.close()
    assert not ran and "held" in got[0]["error"]
    k = by_kind(vp.trail.records)
    assert len(k["tool_call"]) == 1 and len(k["tool_result"]) == 1


async def test_required_stamp_fails_closed():
    trail = Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required")
    vp = VernotPipecat(trail=trail)
    ran = []

    async def h(p):
        ran.append(1)

    got = []

    async def cb(r, *a, **kw):
        got.append(r)

    await vp.wrap("pay", h)(params("pay", {}, cb))
    assert not ran and "did not run" in got[0]["error"]


async def test_intermediate_updates_are_not_signed_as_the_result():
    from pipecat.frames.frames import FunctionCallResultProperties
    vp = VernotPipecat(json_v(), redactable=False)

    async def h(p):
        await p.result_callback("working", properties=FunctionCallResultProperties(is_final=False))
        await p.result_callback("done")

    async def cb(r, *a, **kw):
        pass

    await vp.wrap("slow", h)(params("slow", {}, cb))
    vp.close()
    assert [r["output"] for r in by_kind(vp.trail.records)["tool_result"]] == ["done"]
