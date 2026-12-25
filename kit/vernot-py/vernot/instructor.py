# SPDX-License-Identifier: Apache-2.0
"""One-line VERNOT for Instructor: every structured answer is signed with the request that produced it.

    from vernot.instructor import vernot_instructor
    client = vernot_instructor(instructor.from_provider("openai/gpt-6-luna"), trail)
    user = client.create(response_model=User, messages=[...])

Each create (create_partial, create_iterable and create_with_completion too) is one signed call, with the model,
the messages and the response model's name and JSON schema, and one signed result: the validated object your code
gets, or the error once Instructor's retries run out. Retries inside one create are not recorded one by one. A streamed
answer is recorded when the stream ends; stop reading early and only what you read is recorded, marked as an error.
A stream you never start reading leaves a call with no result.

With stamp="required" a request that could not be stamped raises before the model is called. This wraps the
client and does not use Instructor's hooks, because Instructor turns a hook's error into a warning and carries on.
"""
from __future__ import annotations

import copy
import functools
import inspect
from typing import Any

from .tools import record_result
from .trail import Trail, error_text, safe_text

__all__ = ["vernot_instructor"]


def _request(client: Any, args: tuple, kw: dict[str, Any]) -> dict[str, Any]:
    model = kw.get("response_model", args[0] if args else None)
    out: dict[str, Any] = {"messages": kw.get("messages", kw.get("input"))}
    if kw.get("model") or client.kwargs.get("model"):
        out["model"] = str(kw.get("model") or client.kwargs["model"])
    if model is not None:
        out["response_model"] = getattr(model, "__name__", str(model))
        schema = getattr(model, "model_json_schema", None)
        if callable(schema):
            try:
                out["response_schema"] = schema()
            except Exception:  # a type pydantic cannot describe: the name is still signed
                pass
    return out


def _plain(x: Any) -> Any:
    if isinstance(x, (list, tuple)):
        return [_plain(i) for i in x]
    try:
        return x.model_dump(mode="json") if hasattr(x, "model_dump") else x
    except Exception:  # a field with no JSON form: its text is signed
        return safe_text(x)


def _stream_end(trail: Trail, key: Any, partial: bool, items: list, err: str = "") -> None:
    body = _plain(items[-1:] if partial else items)
    if err:
        record_result(trail, key, {"error": err, "received": body}, is_error=True)
    else:
        record_result(trail, key, body[0] if partial and body else body)


class _Raw:
    """A provider's own stream (response_model=None), passed through and signed when it ends or is closed."""

    def __init__(self, raw: Any, signed: Any):
        self._raw, self._signed = raw, signed

    def __getattr__(self, name: str) -> Any:
        return getattr(self._raw, name)


class _RawSync(_Raw):
    def __iter__(self) -> Any:
        return self._signed

    def __next__(self) -> Any:
        return next(self._signed)

    def close(self) -> None:
        try:
            self._signed.close()
        finally:
            self._raw.close()

    def __enter__(self) -> Any:
        self._raw.__enter__()
        return self

    def __exit__(self, kind: Any, err: Any, tb: Any) -> Any:
        try:
            self._signed.close()
        except Exception:
            if err is None:  # else your own error is the one to see
                raise
        finally:
            self._raw.__exit__(kind, err, tb)


class _RawAsync(_Raw):
    def __aiter__(self) -> Any:
        return self._signed

    async def __anext__(self) -> Any:
        return await self._signed.__anext__()

    async def close(self) -> None:
        try:
            await self._signed.aclose()
        finally:
            await self._raw.close()

    async def __aenter__(self) -> Any:
        await self._raw.__aenter__()
        return self

    async def __aexit__(self, kind: Any, err: Any, tb: Any) -> Any:
        try:
            await self._signed.aclose()
        except Exception:
            if err is None:
                raise
        finally:
            await self._raw.__aexit__(kind, err, tb)


def vernot_instructor(client: Any, trail: Trail, name: str = "instructor.create") -> Any:
    """A copy of an Instructor or AsyncInstructor client that records every request and answer in `trail`."""
    inner = client.create_fn
    out = copy.copy(client)
    is_async = inspect.iscoroutinefunction(inner) or type(client).__name__.startswith("Async")

    def is_partial(kw: dict[str, Any]) -> bool:
        return "Partial" in getattr(kw.get("response_model"), "__name__", "")

    def sync_stream(key: Any, partial: bool, it: Any) -> Any:
        items: list = []
        err = "stream closed before the end"
        try:
            for x in it:
                items[:] = [x] if partial else [*items, x]
                yield x
            err = ""
        except Exception as e:
            err = error_text(e)
            raise
        finally:
            _stream_end(trail, key, partial, items, err)

    async def async_stream(key: Any, partial: bool, it: Any) -> Any:
        items: list = []
        err = "stream closed before the end"
        try:
            async for x in it:
                items[:] = [x] if partial else [*items, x]
                yield x
            err = ""
        except Exception as e:
            err = error_text(e)
            raise
        finally:
            _stream_end(trail, key, partial, items, err)

    def done(key: Any, kw: dict[str, Any], res: Any) -> Any:
        if inspect.isasyncgen(res):
            return async_stream(key, is_partial(kw), res)
        if inspect.isgenerator(res):
            return sync_stream(key, is_partial(kw), res)
        if is_async and hasattr(res, "__anext__"):  # LiteLLM's stream is both kinds, so the client decides
            return _RawAsync(res, async_stream(key, False, res))
        if not is_async and hasattr(res, "__next__"):
            return _RawSync(res, sync_stream(key, False, res))
        record_result(trail, key, _plain(res))
        return res

    def failed(key: Any, e: BaseException) -> None:
        record_result(trail, key, error_text(e), is_error=True)

    if is_async:
        @functools.wraps(inner)
        async def create(*args: Any, **kw: Any) -> Any:
            key = object()
            await trail.acall(key, name, _request(client, args, kw))
            try:
                res = await inner(*args, **kw)
            except BaseException as e:
                failed(key, e)
                raise
            return done(key, kw, res)
    else:
        @functools.wraps(inner)
        def create(*args: Any, **kw: Any) -> Any:
            key = object()
            trail.call(key, name, _request(client, args, kw))
            try:
                res = inner(*args, **kw)
            except BaseException as e:
                failed(key, e)
                raise
            return done(key, kw, res)

    out.create_fn = create
    return out
