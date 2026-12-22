# SPDX-License-Identifier: Apache-2.0
"""Grok on the xAI API: the real openai client (sync and async) over a mocked HTTP transport."""
import asyncio
import json

import httpx
import pytest

pytest.importorskip("openai")
from openai import AsyncOpenAI, OpenAI

from vernot import Trail, Vernot
from vernot.xai import (XAI_BASE_URL, VernotGrokVoice, arun_grok_tool_calls, run_grok_tool_calls, with_vernot_grok)

from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v

TOOL_MSG = {"role": "assistant", "content": None, "tool_calls": [
    {"id": "call_1", "type": "function", "function": {"name": "quote", "arguments": '{"lane":"CHI-DAL","miles":1000}'}}]}


def completion(message):
    return {"id": "c", "object": "chat.completion", "created": 1, "model": "grok-4",
            "choices": [{"index": 0, "message": message, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}


def transport(replies, seen):
    def handler(req: httpx.Request) -> httpx.Response:
        seen.append((str(req.url), json.loads(req.content), req.headers.get("authorization")))
        r = replies.pop(0)
        return r if isinstance(r, httpx.Response) else httpx.Response(200, json=r)
    return httpx.MockTransport(handler)


def sync_client(replies, seen):
    return OpenAI(base_url=XAI_BASE_URL, api_key="xai-test", http_client=httpx.Client(transport=transport(replies, seen)))


def quote(a):
    return f"{a['lane']}: ${2.15 * a['miles']:.2f}"


def test_chat_loop_is_signed_and_verifies():
    seen = []
    trail = Trail(json_v(), redactable=False)
    grok = with_vernot_grok(sync_client([completion(TOOL_MSG), completion({"role": "assistant", "content": "done"})], seen), trail)
    r1 = grok.chat.completions.create(model="grok-4", messages=[{"role": "user", "content": "quote"}])
    outs = run_grok_tool_calls(trail, r1, {"quote": quote})
    assert outs == [{"role": "tool", "tool_call_id": "call_1", "content": "CHI-DAL: $2150.00"}]
    r2 = grok.chat.completions.create(model="grok-4", messages=[{"role": "user", "content": "quote"}, *outs])
    assert r2.choices[0].message.content == "done"
    trail.seal()
    assert_ok(trail.records)
    assert [u for u, _, _ in seen] == [f"{XAI_BASE_URL}/chat/completions"] * 2 and seen[0][2] == "Bearer xai-test"
    k = by_kind(trail.records)
    assert [c["name"] for c in k["tool_call"]] == ["llm:grok-4", "quote", "llm:grok-4"]


def test_errors_unknown_bad_args_and_before_call_are_signed():
    trail = Trail(json_v())
    msg = {"tool_calls": [{"id": i, "type": "function", "function": {"name": n, "arguments": a}} for i, n, a in [
        ("a", "boom", "{}"), ("b", "nope", "{}"), ("c", "quote", "not json"), ("d", "quote", '{"lane":"X","miles":1}')]]}

    def boom(_):
        raise RuntimeError("bad")

    def before(name, args):
        if isinstance(args, dict) and args.get("lane") == "X":
            raise RuntimeError("held")

    outs = run_grok_tool_calls(trail, msg, {"boom": boom, "quote": quote}, before_call=before)
    assert [o["content"] for o in outs] == ["RuntimeError: bad", "ValueError: unknown_tool: nope",
                                            "ValueError: invalid_arguments: the arguments are not JSON", "RuntimeError: held"]
    trail.seal()
    assert_ok(trail.records)


def test_failed_request_is_signed_and_raised():
    seen = []
    trail = Trail(json_v())
    grok = with_vernot_grok(sync_client([httpx.Response(401, json={"error": {"message": "no"}})], seen), trail)
    with pytest.raises(Exception):
        grok.chat.completions.create(model="grok-4", messages=[])
    assert [r["kind"] for r in trail.records] == ["tool_call", "tool_result"]


def test_required_stamp_blocks_the_request():
    seen = []
    trail = Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required")
    grok = with_vernot_grok(sync_client([completion({"role": "assistant", "content": "x"})], seen), trail)
    with pytest.raises(Exception):
        grok.chat.completions.create(model="grok-4", messages=[])
    assert seen == []


def sse(events):
    body = "".join(f"data: {json.dumps(e)}\n\n" for e in events) + "data: [DONE]\n\n"
    return httpx.Response(200, content=body.encode(), headers={"content-type": "text/event-stream"})


def chunk(delta, finish=None):
    return {"id": "c", "object": "chat.completion.chunk", "created": 1, "model": "grok-4", "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}


def test_stream_is_passed_through_and_signed_when_it_ends():
    seen = []
    trail = Trail(json_v())
    r = sse([chunk({"role": "assistant", "content": "Hel"}), chunk({"content": "lo"}),
             chunk({"tool_calls": [{"index": 0, "id": "s1", "type": "function", "function": {"name": "quote", "arguments": '{"lane":"A",'}}]}),
             chunk({"tool_calls": [{"index": 0, "function": {"arguments": '"miles":2}'}}]}, "tool_calls")])
    grok = with_vernot_grok(sync_client([r], seen), trail)
    n = sum(1 for _ in grok.chat.completions.create(model="grok-4", messages=[], stream=True))
    assert n == 4
    out = by_kind(trail.records)["tool_result"][0]["output"]
    assert out[0]["content"] == "Hello" and out[0]["tool_calls"][0]["function"]["arguments"] == '{"lane":"A","miles":2}'
    assert_ok(trail.records)


def test_responses_api():
    seen = []
    trail = Trail(json_v())
    body = {"id": "r1", "object": "response", "created_at": 1, "status": "completed", "model": "grok-4", "parallel_tool_calls": True,
            "tool_choice": "auto", "tools": [], "output": [{"type": "function_call", "call_id": "fc1", "name": "quote", "id": "x",
                                                           "arguments": '{"lane":"CHI","miles":10}', "status": "completed"}]}
    grok = with_vernot_grok(sync_client([body], seen), trail)
    r = grok.responses.create(model="grok-4", input="quote")
    outs = run_grok_tool_calls(trail, r, {"quote": quote})
    assert outs == [{"type": "function_call_output", "call_id": "fc1", "output": "CHI: $21.50"}]
    assert seen[0][0] == f"{XAI_BASE_URL}/responses"
    trail.seal()
    assert_ok(trail.records)


async def test_async_client_and_async_handlers():
    seen = []
    trail = Trail(json_v())
    client = AsyncOpenAI(base_url=XAI_BASE_URL, api_key="xai-test", http_client=httpx.AsyncClient(transport=transport([completion(TOOL_MSG)], seen)))
    grok = with_vernot_grok(client, trail)
    r = await grok.chat.completions.create(model="grok-4", messages=[])

    async def aquote(a):
        return quote(a)

    outs = await arun_grok_tool_calls(trail, r, {"quote": aquote})
    assert outs[0]["content"] == "CHI-DAL: $2150.00"
    trail.seal()
    assert_ok(trail.records)


def test_voice_events():
    trail = Trail(json_v())
    voice = VernotGrokVoice(trail, {"lookup": lambda a: {"balance": 120, "id": a["id"]}})
    ev = lambda cid: {"type": "response.function_call_arguments.done", "name": "lookup", "call_id": cid, "arguments": '{"id":"A1"}'}
    assert voice.handle({"type": "session.updated"}) == []
    a, b = voice.handle(ev("v1")), voice.handle(ev("v2"))
    assert voice.handle(ev("v1")) == []
    assert a == [{"type": "conversation.item.create", "item": {"type": "function_call_output", "call_id": "v1", "output": '{"balance": 120, "id": "A1"}'}}]
    assert b[0]["item"]["call_id"] == "v2"
    assert voice.handle({"type": "response.done"}) == [{"type": "response.create"}]
    assert voice.handle({"type": "response.done"}) == []
    trail.seal()
    assert_ok(trail.records)


def test_async_handler_in_sync_runner_is_signed_as_an_error_not_left_unawaited():
    trail = Trail(json_v())

    async def h(_):
        return 1

    msg = {"tool_calls": [{"id": "a", "type": "function", "function": {"name": "h", "arguments": "{}"}}]}
    out = run_grok_tool_calls(trail, msg, {"h": h})
    assert "use arun_grok_tool_calls" in out[0]["content"]


async def test_voice_still_asks_for_the_answer_when_response_done_arrives_while_the_tool_runs():
    trail, finish, sent = Trail(json_v()), asyncio.Event(), []

    async def lookup(_):
        await finish.wait()
        return 120

    voice = VernotGrokVoice(trail, {"lookup": lookup})

    async def on_message(event):
        sent.extend(await voice.ahandle(event))

    call = asyncio.create_task(on_message({"type": "response.function_call_arguments.done", "name": "lookup", "call_id": "v1", "arguments": "{}"}))
    await asyncio.sleep(0.05)
    done = asyncio.create_task(on_message({"type": "response.done"}))
    await asyncio.sleep(0.05)
    assert sent == []
    finish.set()
    await asyncio.gather(call, done)
    assert [e["type"] for e in sent] == ["conversation.item.create", "response.create"]
