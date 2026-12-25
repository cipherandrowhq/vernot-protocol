# SPDX-License-Identifier: Apache-2.0
"""vernot.instructor through real Instructor clients and the real OpenAI SDK, against a local scripted endpoint."""
import asyncio

import pytest

instructor = pytest.importorskip("instructor")
from openai import AsyncOpenAI, OpenAI
from pydantic import BaseModel

from vernot import Trail, Vernot
from vernot.instructor import vernot_instructor

from _fake_openai import fake_openai
from _framework_helpers import ME, PEERS, assert_ok, by_kind, failing_stamper, json_v


class Quote(BaseModel):
    lane: str
    dollars: int


GOOD = ("Quote", {"lane": "CHI-DAL", "dollars": 900})
ASK = {"model": "scripted", "messages": [{"role": "user", "content": "Quote Chicago to Dallas"}]}


def client(url, trail, cls=OpenAI):
    return vernot_instructor(instructor.from_openai(cls(base_url=url, api_key="k", max_retries=0)), trail)


def test_create_signs_the_request_and_the_validated_answer():
    trail = Trail(json_v())
    with fake_openai(GOOD, GOOD) as (url, _):
        c = client(url, trail)
        assert c.create(response_model=Quote, **ASK).dollars == 900
        q, raw = c.chat.completions.create_with_completion(response_model=Quote, **ASK)
        assert q.lane == "CHI-DAL" and raw.choices
    assert_ok(trail.records)
    k = by_kind(trail.records)
    a = k["tool_call"][0]["arguments"]
    assert (k["tool_call"][0]["name"], a["model"], a["response_model"]) == ("instructor.create", "scripted", "Quote")
    assert a["messages"][0]["content"] == "Quote Chicago to Dallas" and a["response_schema"]["required"] == ["lane", "dollars"]
    assert [r["output"] for r in k["tool_result"]] == [{"lane": "CHI-DAL", "dollars": 900}] * 2


def test_a_retry_is_one_record_and_a_final_failure_is_an_error():
    trail, bad = Trail(json_v()), ("Quote", {"lane": "CHI-DAL", "dollars": "lots"})
    with fake_openai(bad, GOOD, bad) as (url, seen):
        c = client(url, trail)
        assert c.create(response_model=Quote, max_retries=1, **ASK).dollars == 900
        with pytest.raises(Exception):
            c.create(response_model=Quote, max_retries=0, **ASK)
        assert len(seen) == 3
    assert_ok(trail.records)
    assert [r["isError"] for r in by_kind(trail.records)["tool_result"]] == [False, True]


def test_async_client():
    trail = Trail(json_v())
    with fake_openai(GOOD) as (url, _):
        assert asyncio.run(client(url, trail, AsyncOpenAI).create(response_model=Quote, **ASK)).dollars == 900
    assert_ok(trail.records)
    assert by_kind(trail.records)["tool_result"][0]["output"]["dollars"] == 900


def test_streams_are_signed_when_they_end():
    trail = Trail(json_v())
    many = ("IterableQuote", {"tasks": [GOOD[1], {"lane": "NYC-BOS", "dollars": 1}]})
    with fake_openai(GOOD, many, GOOD) as (url, _):
        c = client(url, trail)
        assert list(c.create_partial(response_model=Quote, **ASK))[-1].dollars == 900
        assert [q.lane for q in c.create_iterable(response_model=Quote, **ASK)] == ["CHI-DAL", "NYC-BOS"]

        async def partial():
            return [q async for q in client(url, trail, AsyncOpenAI).create_partial(response_model=Quote, **ASK)]
        assert asyncio.run(partial())[-1].dollars == 900
    assert_ok(trail.records)
    out = [r["output"] for r in by_kind(trail.records)["tool_result"]]
    assert out == [GOOD[1], many[1]["tasks"], GOOD[1]]


def test_a_stream_you_stop_reading_is_marked():
    trail = Trail(json_v())
    with fake_openai(("IterableQuote", {"tasks": [GOOD[1], GOOD[1]]})) as (url, _):
        g = client(url, trail).create_iterable(response_model=Quote, **ASK)
        next(iter(g))
        g.close()
    r = by_kind(trail.records)["tool_result"][0]
    assert r["isError"] and r["output"] == {"error": "stream closed before the end", "received": [GOOD[1]]}


def test_required_stamping_blocks_the_model_call():
    with fake_openai(GOOD) as (url, seen):
        c = client(url, Trail(Vernot(ME, PEERS), stamper=failing_stamper(), stamp="required"))
        with pytest.raises(Exception, match="stamp_failed"):
            c.create(response_model=Quote, **ASK)
        assert seen == []


def test_a_raw_stream_is_signed_when_it_ends():
    trail = Trail(json_v())

    class Raw:  # shaped like openai.Stream: an iterator that is not a generator
        closed = False

        def __init__(self):
            self.left = [Quote(lane="A", dollars=1), Quote(lane="B", dollars=2)]

        def __iter__(self):
            return self

        def __next__(self):
            if not self.left:
                raise StopIteration
            return self.left.pop(0)

        def __enter__(self):
            return self

        def __exit__(self, *e):
            self.close()

        def close(self):
            Raw.closed = True

    with fake_openai() as (url, _):
        base = instructor.from_openai(OpenAI(base_url=url, api_key="k"))
        base.create_fn = lambda *a, **kw: Raw()
        with vernot_instructor(base, trail).create(response_model=None, stream=True, **ASK) as s:
            assert len(trail.records) == 1
            assert [q.lane for q in s] == ["A", "B"]
        assert Raw.closed
    assert_ok(trail.records)
    assert by_kind(trail.records)["tool_result"] == [{"output": [{"lane": "A", "dollars": 1}, {"lane": "B", "dollars": 2}], "isError": False}]


class Both:
    """Shaped like LiteLLM's stream: one object that is a sync and an async iterator."""

    def __init__(self):
        self.left, self.closed = [Quote(lane=x, dollars=1) for x in "AB"], False

    def __iter__(self):
        return self

    def __aiter__(self):
        return self

    def __next__(self):
        if not self.left:
            raise StopIteration
        return self.left.pop(0)

    async def __anext__(self):
        try:
            return next(self)
        except StopIteration:
            raise StopAsyncIteration

    def __enter__(self):
        return self

    def __exit__(self, *e):
        self.closed = True

    async def __aenter__(self):
        return self

    async def __aexit__(self, *e):
        self.closed = True

    def close(self):
        self.closed = True


def test_raw_streams_read_part_way_closed_or_async():
    trail, raw = Trail(json_v()), []

    def make(*a, **kw):
        raw.append(Both())
        return raw[-1]

    async def amake(*a, **kw):
        return make()

    async def areads(c):
        s = await c.create(response_model=None, stream=True, **ASK)
        assert [q.lane async for q in s] == ["A", "B"]
        async with await c.create(response_model=None, stream=True, **ASK) as s:
            await s.__anext__()

    base, abase = instructor.from_openai(OpenAI(api_key="k")), instructor.from_openai(AsyncOpenAI(api_key="k"))
    base.create_fn, abase.create_fn = make, amake
    s = vernot_instructor(base, trail).create(response_model=None, stream=True, **ASK)
    next(s)
    s.close()
    assert len(trail.records) == 2 and raw[0].closed
    asyncio.run(areads(vernot_instructor(abase, trail)))
    assert raw[2].closed
    assert_ok(trail.records)
    assert [r["isError"] for r in by_kind(trail.records)["tool_result"]] == [True, False, True]


def test_your_own_error_and_the_connection_survive_a_refused_result_stamp():
    raw = Both()
    base = instructor.from_openai(OpenAI(api_key="k"))
    base.create_fn = lambda *a, **kw: raw
    trail = Trail(json_v())
    with pytest.raises(KeyError):
        with vernot_instructor(base, trail).create(response_model=None, stream=True, **ASK) as s:
            next(s)
            trail.seal()  # so the stream's own record is refused
            raise KeyError("mine")
    assert raw.closed


def test_an_answer_pydantic_cannot_dump_is_returned_and_signed():
    class Odd(BaseModel):
        model_config = {"arbitrary_types_allowed": True}
        x: object

    base, trail = instructor.from_openai(OpenAI(api_key="k")), Trail(json_v())
    base.create_fn = lambda *a, **kw: Odd(x=object())
    assert isinstance(vernot_instructor(base, trail).create(response_model=Odd, **ASK), Odd)
    assert by_kind(trail.records)["tool_result"][0]["output"].startswith("Odd(x=")


def test_a_stopped_agent_sends_no_request_from_async_code():
    from vernot import AgentStoppedError
    from test_trail_stop import Cloud
    c = Cloud(delay=0.05)
    c.stopped = True
    trail = Trail(Vernot(ME, PEERS), stamper=c)
    with fake_openai(GOOD) as (url, seen):
        with pytest.raises(AgentStoppedError):
            asyncio.run(client(url, trail, AsyncOpenAI).create(response_model=Quote, **ASK))
        assert not seen
