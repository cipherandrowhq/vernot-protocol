# SPDX-License-Identifier: Apache-2.0
"""VernotLogger on real litellm.completion / acompletion calls (mock_response, no network)."""
import pytest

pytest.importorskip("litellm")
import litellm

from vernot.litellm import VernotLogger

from _framework_helpers import assert_ok, by_kind, json_v


_LOGGER = VernotLogger(json_v())
litellm.callbacks = [_LOGGER]  # litellm caches callback objects: register one logger, give it a fresh trail per test


@pytest.fixture
def logger():
    from vernot import Trail
    _LOGGER.trail = Trail(json_v())
    return _LOGGER


async def test_async_completion_is_signed(logger):
    await litellm.acompletion(model="gpt-4o-mini", messages=[{"role": "user", "content": "hi"}], mock_response="hello")
    import asyncio
    for _ in range(100):
        if len(logger.trail.records) >= 2:
            break
        await asyncio.sleep(0.1)
    assert_ok(logger.trail.records)
    k = by_kind(logger.trail.records)
    assert k["tool_call"][0]["arguments"]["messages"][0]["content"] == "hi"
    assert "hello" in str(k["tool_result"][0]["output"])


async def test_failed_call_is_signed_as_an_error(logger):
    with pytest.raises(Exception):
        await litellm.acompletion(model="gpt-4o-mini", messages=[{"role": "user", "content": "a"}], mock_response=Exception("boom"))
    import asyncio
    for _ in range(100):
        if len(logger.trail.records) >= 2:
            break
        await asyncio.sleep(0.1)
    assert [r["kind"] for r in logger.trail.records] == ["tool_call", "tool_result"]
    assert_ok(logger.trail.records)
    assert "boom" in str(by_kind(logger.trail.records)["tool_result"][0]["output"])


def test_sync_hooks_record_directly(logger):
    """litellm runs sync callbacks on a worker thread; call the hooks as it does."""
    kw = {"litellm_call_id": "c1", "model": "m", "messages": [{"role": "user", "content": "a"}]}
    resp = litellm.ModelResponse(choices=[{"message": {"role": "assistant", "content": "b"}}])
    logger.log_success_event(kw, resp, None, None)
    logger.log_failure_event({**kw, "litellm_call_id": "c2", "exception": ValueError("x")}, None, None, None)
    assert [r["kind"] for r in logger.trail.records] == ["tool_call", "tool_result"] * 2
    assert_ok(logger.trail.records)
