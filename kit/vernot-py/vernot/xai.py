# SPDX-License-Identifier: Apache-2.0
"""VERNOT for Grok on the xAI API, with no agent framework: model calls and the tools your code runs for Grok are
signed into a Trail (hash-chained, optionally stamped by VERNOT Cloud).

    trail = Trail(v, redactable=True)
    grok = with_vernot_grok(OpenAI(base_url=XAI_BASE_URL, api_key=os.environ["XAI_API_KEY"]), trail)
    res = grok.chat.completions.create(model="grok-4", messages=messages, tools=tools)
    messages += [res.choices[0].message, *run_grok_tool_calls(trail, res, {"lookup": lookup})]

`with_vernot_grok` wraps `chat.completions.create` and `responses.create` of an OpenAI compatible client (`OpenAI` or
`AsyncOpenAI` from the openai package pointed at xAI): each request is signed as a call named `llm:<model>` before it
is sent and the reply (including the tool calls Grok asks for) as its result; streamed replies once the stream ends.
`run_grok_tool_calls` (`arun_grok_tool_calls` for async handlers) signs each tool call before your function runs and
its result after, with the call id Grok gave (vernot.grok_call_id), and returns the messages to send back.

Grok Voice (the realtime WebSocket): `VernotGrokVoice(trail, handlers)`; give each server event to `handle(event)` (or
`ahandle`) and send what it returns. It signs tool calls only: not audio, not transcripts. Not run against the live
Voice API.

This signs and stamps. It holds or blocks nothing: `before_call(name, args)` runs after the call is signed and before
your function, and what it raises stops the function (the error is signed as the result and sent to Grok). With
stamp="required" a request is not sent, and a tool does not run, unless its record was stamped. Nothing here imports
openai, and xAI has not reviewed or endorsed this.
"""
from __future__ import annotations

import asyncio
import functools
import inspect
import itertools
import json
from typing import Any, Callable, Optional, Union

from .tool_refused import ToolRefusedError
from .trail import Trail

__all__ = ["XAI_BASE_URL", "GROK_CALL_ID_META_KEY", "with_vernot_grok", "grok_tool_calls", "run_grok_tool_calls",
           "arun_grok_tool_calls", "VernotGrokVoice"]

XAI_BASE_URL = "https://api.x.ai/v1"
GROK_CALL_ID_META_KEY = "vernot.grok_call_id"

_ids = itertools.count(1)
BeforeCall = Callable[[str, Any], Any]


def _dump(x: Any) -> Any:
    if hasattr(x, "model_dump"):
        return x.model_dump(exclude_none=True)
    if isinstance(x, list):
        return [_dump(i) for i in x]
    if isinstance(x, dict):
        return {k: _dump(v) for k, v in x.items()}
    return x


def _get(x: Any, key: str, default: Any = None) -> Any:
    return x.get(key, default) if isinstance(x, dict) else getattr(x, key, default)


def _err(e: BaseException) -> str:
    return f"{type(e).__name__}: {e}"


def _fatal(e: BaseException) -> bool:
    return getattr(e, "code", None) == "stamp_failed" or str(e).startswith("trail_sealed")


def _chat_reply(res: Any) -> Any:
    return [_get(c, "message") for c in (_get(res, "choices") or [])]


def _responses_reply(res: Any) -> Any:
    return _get(res, "output") or []


def _chat_from_chunks(chunks: list[Any]) -> list[dict[str, Any]]:
    by: dict[int, dict[str, Any]] = {}
    for ch in chunks:
        for c in _get(ch, "choices") or []:
            idx = _get(c, "index", 0) or 0
            m = by.setdefault(idx, {"role": "assistant", "content": "", "calls": {}})
            d = _get(c, "delta")
            if d is None:
                continue
            if _get(d, "role"):
                m["role"] = _get(d, "role")
            if isinstance(_get(d, "content"), str):
                m["content"] += _get(d, "content")
            for t in _get(d, "tool_calls") or []:
                cur = m["calls"].setdefault(_get(t, "index", 0) or 0, {"id": "", "type": "function", "function": {"name": "", "arguments": ""}})
                if _get(t, "id"):
                    cur["id"] = _get(t, "id")
                fn = _get(t, "function")
                if fn is not None:
                    cur["function"]["name"] += _get(fn, "name") or ""
                    cur["function"]["arguments"] += _get(fn, "arguments") or ""
    out = []
    for _, m in sorted(by.items()):
        msg: dict[str, Any] = {"role": m["role"], "content": m["content"] or None}
        if m["calls"]:
            msg["tool_calls"] = [c for _, c in sorted(m["calls"].items())]
        out.append(msg)
    return out


class _Tap:
    """A stream (sync or async) that passes items through and signs the reply when it ends, fails or is dropped."""

    def __init__(self, stream: Any, done: Callable[[list[Any], Optional[BaseException]], None]):
        self._s, self._done, self._items, self._fin = stream, done, [], False

    def _finish(self, error: Optional[BaseException]) -> None:
        if not self._fin:
            self._fin = True
            try:
                self._done(self._items, error)
            except Exception:
                pass

    def __iter__(self):
        try:
            for x in self._s:
                self._items.append(x)
                yield x
        except BaseException as e:
            self._finish(e)
            raise
        else:
            self._finish(None)
        finally:
            self._finish(GeneratorExit("stream_abandoned"))

    async def __aiter__(self):
        try:
            async for x in self._s:
                self._items.append(x)
                yield x
        except BaseException as e:
            self._finish(e)
            raise
        else:
            self._finish(None)
        finally:
            self._finish(GeneratorExit("stream_abandoned"))

    def __getattr__(self, name: str) -> Any:
        return getattr(self._s, name)

    def __enter__(self):
        self._s.__enter__()
        return self

    def __exit__(self, *a: Any) -> Any:
        return self._s.__exit__(*a)

    async def __aenter__(self):
        await self._s.__aenter__()
        return self

    async def __aexit__(self, *a: Any) -> Any:
        return await self._s.__aexit__(*a)


def _wrap_create(trail: Trail, orig: Callable[..., Any], build: Callable[[dict], dict], reply: Callable[[Any], Any],
                 from_chunks: Callable[[list[Any]], Any]) -> Callable[..., Any]:
    def request_of(kwargs: dict) -> tuple[str, dict, str]:
        model = str(kwargs.get("model") or "grok")
        return model, build(kwargs), f"grok-llm#{next(_ids)}"

    def done_stream(key: str) -> Callable[[list[Any], Optional[BaseException]], None]:
        def done(items: list[Any], error: Optional[BaseException]) -> None:
            out = from_chunks(items)
            if error is None:
                trail.result(key, out, False)
            else:
                trail.result(key, {"error": _err(error), "partial": out}, True)
        return done

    if inspect.iscoroutinefunction(orig):
        @functools.wraps(orig)
        async def acreate(*args: Any, **kwargs: Any) -> Any:
            model, request, key = request_of(kwargs)
            await trail.acall(key, f"llm:{model}", request)
            try:
                res = await orig(*args, **kwargs)
            except BaseException as e:
                trail.result(key, _err(e), True)
                raise
            if kwargs.get("stream"):
                return _Tap(res, done_stream(key))
            trail.result(key, reply(res), False)
            return res
        return acreate

    @functools.wraps(orig)
    def create(*args: Any, **kwargs: Any) -> Any:
        model, request, key = request_of(kwargs)
        trail.call(key, f"llm:{model}", request)
        try:
            res = orig(*args, **kwargs)
        except BaseException as e:
            trail.result(key, _err(e), True)
            raise
        if kwargs.get("stream"):
            return _Tap(res, done_stream(key))
        trail.result(key, reply(res), False)
        return res
    return create


def _responses_from_events(events: list[Any]) -> Any:
    for e in reversed(events):
        if _get(e, "type") == "response.completed":
            return _responses_reply(_get(e, "response"))
    return {"error": "no_completed_event"}


def with_vernot_grok(client: Any, trail: Trail) -> Any:
    """Wraps `client.chat.completions.create` and `client.responses.create` in place so every request and reply is
    signed into `trail`, and returns the same client."""
    comp = getattr(getattr(client, "chat", None), "completions", None)
    resp = getattr(client, "responses", None)
    if comp is None and resp is None:
        raise TypeError("with_vernot_grok: the client has neither chat.completions.create nor responses.create")
    if comp is not None:
        comp.create = _wrap_create(
            trail, comp.create,
            lambda kw: {"model": kw.get("model"), "messages": _dump(kw.get("messages")),
                        "tools": [(_get(_get(t, "function"), "name") or _get(t, "name") or _get(t, "type")) for t in kw.get("tools") or []]},
            _chat_reply, _chat_from_chunks)
    if resp is not None:
        resp.create = _wrap_create(
            trail, resp.create,
            lambda kw: {"model": kw.get("model"), "input": _dump(kw.get("input")),
                        "tools": [(_get(t, "name") or _get(t, "type")) for t in kw.get("tools") or []]},
            _responses_reply, _responses_from_events)
    return client


def grok_tool_calls(src: Any) -> tuple[list[dict[str, str]], str]:
    """The tool calls in a chat completion, a chat message or a Responses response, and the shape to answer in."""
    choices = _get(src, "choices")
    msg = _get(choices[0], "message") if choices else src
    tcs = _get(msg, "tool_calls")
    if tcs is not None:
        return [{"id": str(_get(c, "id")), "name": str(_get(_get(c, "function"), "name") or ""),
                 "arguments": str(_get(_get(c, "function"), "arguments") or "")}
                for c in tcs if _get(c, "type") in (None, "function")], "chat"
    items = _get(src, "output") or (src if isinstance(src, list) else [])
    return [{"id": str(_get(i, "call_id") or _get(i, "id")), "name": str(_get(i, "name") or ""),
             "arguments": str(_get(i, "arguments") or "")} for i in items if _get(i, "type") == "function_call"], "responses"


def _text(x: Any) -> str:
    return x if isinstance(x, str) else json.dumps(_dump(x), default=str)


def _parse(arguments: str) -> tuple[Any, bool]:
    try:
        return json.loads(arguments or "{}"), False
    except ValueError:
        return {"input": arguments}, True


def _prepare(trail: Trail, calls: list[dict[str, str]]) -> list[tuple[Any, Union[bool, str]]]:
    """Signs each call. For each: its arguments, and True if they are not JSON or the text of a spending limit refusal."""
    out: list[tuple[Any, Union[bool, str]]] = []
    for c in calls:
        args, bad = _parse(c["arguments"])
        try:
            trail.call(c["id"], c["name"], args, {GROK_CALL_ID_META_KEY: c["id"]})
            out.append((args, bad))
        except ToolRefusedError as e:
            out.append((args, str(e)))
    return out


async def _aprepare(trail: Trail, calls: list[dict[str, str]]) -> list[tuple[Any, Union[bool, str]]]:
    """_prepare for async code. Every call is signed first, then each waits to hear whether the agent was stopped."""
    out: list[tuple[Any, Union[bool, str]]] = []
    signed: dict[int, dict[str, Any]] = {}
    for i, c in enumerate(calls):
        args, bad = _parse(c["arguments"])
        try:
            signed[i] = trail.call(c["id"], c["name"], args, {GROK_CALL_ID_META_KEY: c["id"]}, _later=True)
            out.append((args, bad))
        except ToolRefusedError as e:
            out.append((args, str(e)))
    for i, rec in signed.items():
        c = calls[i]
        try:
            await trail._allowed(c["id"], c["name"], rec, {GROK_CALL_ID_META_KEY: c["id"]})
        except ToolRefusedError as e:
            out[i] = (out[i][0], str(e))
    return out


def _finish(trail: Trail, call: dict[str, str], out: Any, is_error: bool) -> None:
    trail.result(call["id"], out, is_error, {GROK_CALL_ID_META_KEY: call["id"]})


def _problem(call: dict[str, str], bad: bool, handlers: dict[str, Callable[..., Any]]) -> Optional[str]:
    if bad:
        return "invalid_arguments: the arguments are not JSON"
    if call["name"] not in handlers:
        return f"unknown_tool: {call['name']}"
    return None


def _answer(shape: str, call: dict[str, str], out: Any) -> dict[str, Any]:
    if shape == "chat":
        return {"role": "tool", "tool_call_id": call["id"], "content": _text(out)}
    return {"type": "function_call_output", "call_id": call["id"], "output": _text(out)}


def _run_one(trail: Trail, call: dict[str, str], args: Any, bad: Union[bool, str], handlers: dict, before: Optional[BeforeCall]) -> Any:
    if isinstance(bad, str):  # refused, and already signed as refused
        return bad
    out, is_error = None, False
    try:
        p = _problem(call, bad, handlers)
        if p:
            raise ValueError(p)
        if before:
            before(call["name"], args)
        if inspect.iscoroutinefunction(handlers[call["name"]]):
            raise TypeError("handler is async: use arun_grok_tool_calls")
        out = handlers[call["name"]](args)
    except Exception as e:
        if _fatal(e):
            raise
        out, is_error = _err(e), True
    _finish(trail, call, out, is_error)
    return out


async def _arun_one(trail: Trail, call: dict[str, str], args: Any, bad: Union[bool, str], handlers: dict, before: Optional[BeforeCall]) -> Any:
    if isinstance(bad, str):  # refused, and already signed as refused
        return bad
    out, is_error = None, False
    try:
        p = _problem(call, bad, handlers)
        if p:
            raise ValueError(p)
        if before:
            r = before(call["name"], args)
            if inspect.isawaitable(r):
                await r
        out = handlers[call["name"]](args)
        if inspect.isawaitable(out):
            out = await out
    except Exception as e:
        if _fatal(e):
            raise
        out, is_error = _err(e), True
    _finish(trail, call, out, is_error)
    return out


def run_grok_tool_calls(trail: Trail, src: Any, handlers: dict[str, Callable[[Any], Any]], *,
                        before_call: Optional[BeforeCall] = None) -> list[dict[str, Any]]:
    """Signs and runs the tool calls Grok asked for in `src` (a chat completion or message, or a Responses response)
    with `handlers` (tool name to function of the arguments dict), and returns the messages to send back, in the shape
    of `src`. A handler that raises is signed and sent to Grok as an error text. Calls are signed in order first."""
    calls, shape = grok_tool_calls(src)
    parsed = _prepare(trail, calls)
    return [_answer(shape, c, _run_one(trail, c, a, bad, handlers, before_call)) for c, (a, bad) in zip(calls, parsed)]


async def arun_grok_tool_calls(trail: Trail, src: Any, handlers: dict[str, Callable[[Any], Any]], *,
                               before_call: Optional[BeforeCall] = None) -> list[dict[str, Any]]:
    """run_grok_tool_calls for async code: handlers (and before_call) may be async."""
    calls, shape = grok_tool_calls(src)
    parsed = await _aprepare(trail, calls)
    outs = [await _arun_one(trail, c, a, bad, handlers, before_call) for c, (a, bad) in zip(calls, parsed)]
    return [_answer(shape, c, o) for c, o in zip(calls, outs)]


class VernotGrokVoice:
    """Grok Voice tool calls for the realtime WebSocket (wss://api.x.ai/v1/realtime). You own the socket: give each
    parsed server event to `handle` and send every event it returns. A `response.function_call_arguments.done` event
    is signed and run and answered with a `conversation.item.create` holding the `function_call_output`; the next
    `response.done` is answered with one `response.create`, so parallel calls get all their outputs first."""

    def __init__(self, trail: Trail, handlers: dict[str, Callable[[Any], Any]], *, before_call: Optional[BeforeCall] = None):
        self.trail, self._h, self._before = trail, handlers, before_call
        self._seen: set[str] = set()
        self._pending = 0
        self._running: set[asyncio.Future] = set()

    def _call(self, event: dict) -> Optional[dict[str, str]]:
        c = {"id": str(event.get("call_id")), "name": str(event.get("name") or ""), "arguments": str(event.get("arguments") or "")}
        if c["id"] in self._seen:
            return None
        self._seen.add(c["id"])
        return c

    def _reply(self, c: dict[str, str], out: Any) -> list[dict[str, Any]]:
        self._pending += 1
        return [{"type": "conversation.item.create", "item": {"type": "function_call_output", "call_id": c["id"], "output": _text(out)}}]

    def _done(self) -> list[dict[str, Any]]:
        if self._pending:
            self._pending = 0
            return [{"type": "response.create"}]
        return []

    def handle(self, event: dict) -> list[dict[str, Any]]:
        if event.get("type") == "response.function_call_arguments.done":
            c = self._call(event)
            if c is None:
                return []
            (args, bad), = _prepare(self.trail, [c])
            return self._reply(c, _run_one(self.trail, c, args, bad, self._h, self._before))
        return self._done() if event.get("type") == "response.done" else []

    async def ahandle(self, event: dict) -> list[dict[str, Any]]:
        if event.get("type") == "response.function_call_arguments.done":
            c = self._call(event)
            if c is None:
                return []
            ended = asyncio.get_running_loop().create_future()
            self._running.add(ended)
            try:
                (args, bad), = await _aprepare(self.trail, [c])
                return self._reply(c, await _arun_one(self.trail, c, args, bad, self._h, self._before))
            finally:
                self._running.discard(ended)
                ended.set_result(None)
        if event.get("type") == "response.done" and self._running:
            # Events handled as separate tasks: a tool still runs. Its output has to go out before the answer is asked for,
            # and the short sleep lets the caller send it first.
            await asyncio.wait(set(self._running))
            await asyncio.sleep(0.001)
        return self._done() if event.get("type") == "response.done" else []
