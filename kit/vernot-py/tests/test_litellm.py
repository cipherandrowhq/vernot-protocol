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


@pytest.fixture
def model_server():
    """An OpenAI compatible server on this machine, so LiteLLM runs its real path."""
    import json
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class H(BaseHTTPRequestHandler):
        def do_POST(self):
            self.rfile.read(int(self.headers["content-length"]))
            bad = self.path.startswith("/bad")
            body = json.dumps({"error": {"message": "no"}} if bad else {
                "id": "x", "object": "chat.completion", "created": 1, "model": "m",
                "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "hello"}}],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}).encode()
            self.send_response(400 if bad else 200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass
    s = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{s.server_port}"
    s.shutdown()


def _call(base):
    return {"model": "openai/m", "messages": [{"role": "user", "content": "hi"}], "api_key": "x", "api_base": base, "max_retries": 0}


def test_a_block_has_every_record_when_it_ends_and_leaves_no_logger_behind(model_server):
    from vernot import Trail
    other = lambda *a, **k: None  # noqa: E731
    litellm.success_callback.append(other)
    try:
        for _ in range(3):  # a program that lives on: a new trail for each run
            trail = Trail(json_v())
            with VernotLogger(trail=trail) as log:
                litellm.completion(**_call(model_server))
                with pytest.raises(Exception):
                    litellm.completion(**_call(model_server + "/bad"))
            assert [r["kind"] for r in trail.records] == ["tool_call", "tool_result"] * 2
            assert_ok(trail.records)
            assert log not in litellm.callbacks and log not in litellm.success_callback and log not in litellm._async_success_callback
        assert other in litellm.success_callback and _LOGGER in litellm.callbacks
    finally:
        litellm.success_callback.remove(other)


async def test_an_async_block_has_every_record_when_it_ends(model_server):
    from vernot import Trail
    for _ in range(3):
        trail = Trail(json_v())
        async with VernotLogger(trail=trail):
            await litellm.acompletion(**_call(model_server))
            async for _part in await litellm.acompletion(**{**_call(model_server), "mock_response": "hello"}, stream=True):
                pass
        assert [r["kind"] for r in trail.records] == ["tool_call", "tool_result"] * 2
        assert_ok(trail.records)


async def test_an_async_block_signs_a_failed_call_too(model_server):
    from vernot import Trail
    trail = Trail(json_v())
    async with VernotLogger(trail=trail):
        with pytest.raises(Exception):
            await litellm.acompletion(**_call(model_server + "/bad"))
    assert [r["kind"] for r in trail.records] == ["tool_call", "tool_result"]


def test_a_logger_already_registered_stays_after_its_block_and_signs_once(model_server, logger):
    for _ in range(2):
        with logger:
            litellm.completion(**_call(model_server))
    assert [r["kind"] for r in logger.trail.records] == ["tool_call", "tool_result"] * 2
    assert _LOGGER in litellm.callbacks


def test_a_call_that_never_ended_is_said(logger, caplog, monkeypatch):
    import types
    import vernot.litellm as m
    ticks = iter(range(0, 1000, 3))
    monkeypatch.setattr(m, "time", types.SimpleNamespace(monotonic=lambda: next(ticks), sleep=lambda _s: None))
    with logger:
        logger.log_pre_api_call("m", [], {"litellm_call_id": "stuck"})
    assert "1 model call(s)" in caplog.text and not logger._open


def _anywhere(log):
    return any(log in getattr(litellm, n) for n in VernotLogger._LISTS)


def test_a_logger_entered_twice_is_gone_after_the_last_exit(model_server):
    from vernot import Trail
    log = VernotLogger(trail=Trail(json_v()))
    with log:
        with log:
            litellm.completion(**_call(model_server))
        assert _anywhere(log)
    assert not _anywhere(log)
    litellm.completion(**_call(model_server))
    assert [r["kind"] for r in log.trail.records] == ["tool_call", "tool_result"]


def test_a_block_does_not_silence_the_registered_logger(model_server, logger, monkeypatch):
    from vernot import Trail
    for n in VernotLogger._LISTS:  # as in a process that has made no call yet
        monkeypatch.setattr(litellm, n, [logger] if n == "callbacks" else [])
    with VernotLogger(trail=Trail(json_v())) as log:
        litellm.completion(**_call(model_server))
    assert len(log.trail.records) == len(logger.trail.records) == 2
