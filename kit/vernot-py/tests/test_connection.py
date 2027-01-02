"""connect(): one line puts an agent under its owner's rules. Run against a small stand in for VERNOT Cloud."""
import asyncio
import dataclasses
import datetime as dt
import decimal
import enum
import inspect
import json
import os
import re
import subprocess
import sys
import threading
import time
import types
from typing import NamedTuple, Optional

import pytest

from vernot import NotDoneError, connect, connection
from vernot.sdk import create_identity
from vernot.summary import stamp_digest
from vernot.verify import from_envelope
from vernot.ask_wire import agent_secret, fingerprint, open_box, parse_secret, place_of, plain, read_amount, seal, seal_keys, unplain, words_of

API_KEY, SEED = "vn_test_" + "k" * 43, bytes([7]) * 32
KEY = agent_secret("guest-desk", API_KEY, SEED)
VERCEL = {"VERCEL": "1", "VERCEL_ENV": "production", "VERCEL_PROJECT_PRODUCTION_URL": "inn.vercel.app"}


@pytest.fixture(autouse=True)
def top(monkeypatch):
    """Tools in these tests are made as at the top of a file. `serving` is for a program that answers visitors."""
    monkeypatch.setattr(connection, "_loading", True)


@pytest.fixture
def serving(monkeypatch):
    monkeypatch.setattr(connection, "_loading", False)


class Cloud:
    """The answers of the real desk (src/vernot/portal/askDesk.ts), for one agent."""

    def __init__(self):
        self.rules, self.calls, self.sum, self.times, self.sent, self.receipts = {}, {}, {}, {}, [], 0
        self.down = self.stopped = self.lines = False
        self.lose = lambda b: False
        self.status = 0
        self.lock = threading.Lock()

    def post(self, url, headers, body, timeout):
        if self.down:
            raise OSError("no route")
        if not url.endswith("/api/vernot/agent/calls"):
            self.receipts += 1
            return 503, b"{}"
        if self.status:
            return self.status, b'{"message":"Unauthorized"}'
        assert headers["Authorization"] == f"Bearer {API_KEY}"
        b = json.loads(body)
        with self.lock:
            self.sent.append(b)
            a = json.dumps({"lines": self.lines, **self.answer(b)}).encode()
            if self.lose(b):
                raise OSError("the answer got lost")
            return 200, a

    def answer(self, b):
        op, cid = b["op"], b.get("id")
        if op == "hello":
            return {}
        if op == "ready":
            return {"calls": [{"id": c["id"], "tool": c["tool"], "box": c.get("box", "")} for c in self.calls.values() if c["state"] == "yes"], "waiting": [c["id"] for c in self.calls.values() if c["state"] == "waiting"]}
        if op == "done":
            self.calls.setdefault(cid, {"id": cid}).update(ok=b["ok"], line=b.get("line"), state="ran" if b["ok"] else "failed")
            return {}
        if op == "look":
            c = self.calls[cid]
            if self.stopped:
                return {"answer": {"do": "no", "why": "stopped"}}
            if c["state"] == "yes" and b.get("amount", c.get("amount")) != c.get("amount"):
                c["state"] = "no"
                return {"answer": {"do": "no", "why": "changed"}}
            if c["state"] == "yes" or c.get("took") == b["take"] and c["state"] == "taken":
                c.update(state="taken", took=b["take"], told=b.get("heard", False))
                return {"answer": {"do": "go"}, "by": "ann@inn.example"}
            return {"answer": {"waiting": {"do": "wait", "id": cid, "until": c.get("until")}, "no": {"do": "no", "why": "said_no"}}.get(c["state"], {"do": "done", "state": c["state"], "at": 1798297200000})}
        r, tool, n = self.rules.get(b["tool"]), b["tool"], b.get("amount")
        out = {"id": cid, "ruled": r is not None, "ready": sum(c.get("state") == "yes" for c in self.calls.values())}
        if self.stopped:
            return {**out, "answer": {"do": "no", "why": "stopped"}}
        r = r or {}
        for c in self.calls.values():  # the very same call
            if c.get("fp") == b["fp"] and c.get("tool") == tool and c.get("amount") == n:
                if c["state"] == "waiting":
                    return {**out, "answer": {"do": "wait", "id": c["id"], "until": c["until"]}}
                if c["state"] == "yes":
                    c.update(state="taken", took=cid, told=True)
                    return {**out, "id": c["id"], "by": "ann@inn.example", "answer": {"do": "go"}}
                if c["state"] == "taken" or c["state"] == "ran" and not c.get("told"):
                    c["told"] = c["state"] == "ran"
                    return {**out, "answer": {"do": "done", "state": c["state"], "at": 1798297200000}}
        if r.get("day") is not None and self.sum.get(tool, 0) + n > r["day"]:
            return {**out, "answer": {"do": "no", "why": "over_day"}}
        if r.get("ask") is not None and (n is None or n > r["ask"]):
            if "words" not in b:
                return {**out, "answer": {"do": "words"}}
            until = int(time.time() * 1000) + 86_400_000
            self.calls[cid] = {**b, "state": "waiting", "until": until}
            return {**out, "answer": {"do": "wait", "id": cid, "until": until}}
        self.sum[tool] = self.sum.get(tool, 0) + (n or 0)
        self.calls[cid] = {"id": cid, "tool": tool, "state": "go"}
        return {**out, "answer": {"do": "go"}}

    def say(self, yes):
        c = next(c for c in self.calls.values() if c.get("state") == "waiting")
        c["state"] = "yes" if yes else "no"
        return c


def agent(c, env=VERCEL, **o):
    """One fresh process of the agent."""
    done = []
    v = connect(env={"VERNOT_KEY": KEY, **env}, post=c.post, **{"receipts": False, **o})

    @v.tool(amount="amount", says=lambda booking, amount, **_: f"Refund {amount} dollars on {booking}")
    def refund_guest(booking: str, amount: float) -> dict:
        """Refunds a guest."""
        done.append((booking, amount))
        return {"refunded": amount}

    @v.tool(reads=True)
    def find_booking(id: str) -> str:
        return f"room 4 for {id}"
    return v, refund_guest, find_booking, done


def test_says_what_an_amount_is_counted_in():
    c = Cloud()
    v = connect(env={"VERNOT_KEY": KEY, **VERCEL}, post=c.post, receipts=False)
    v.tool(lambda amount: amount, name="refund", amount="amount", unit=" dollars ")
    v.check()
    assert c.sent[0]["tools"] == [{"name": "refund", "amount": True, "unit": "dollars"}]
    # Who it is for, by the argument that names them, or a function for one deeper in.
    v.tool(lambda customer_id: customer_id, name="mail", per="customer_id")(customer_id=" ann ")
    v.tool(lambda order: 1, name="credit", per={"shop": lambda order: order["shop"]})(order={"shop": 7})
    v.call("payout", {"shop": "north"}, lambda: 1, per="shop")
    named = {s["tool"]: s for s in c.sent if s["op"] == "call"}
    assert [named[t]["per"] for t in ("mail", "credit", "payout")] == ["ann", "7", "north"] and named["payout"]["by"] == "shop"
    assert {t["name"]: t.get("per") for t in named["credit"]["tools"]} == {"refund": None, "mail": "customer", "credit": "shop"}
    c.sent.clear()
    v.call("pay", {"amount": 3}, lambda: 1, amount="amount", unit="a unit that is far too long")
    assert [s for s in c.sent if s["op"] == "call"][0]["unit"] == "a unit that is far t"


def test_a_waiting_call_is_not_called_not_done_in_its_receipt(monkeypatch):
    lines = []
    monkeypatch.setattr("vernot.trail.sign_summary", lambda _i, line, *_a: lines.append(line))
    c = Cloud()
    c.lines, c.rules = True, {"refund_guest": {"ask": 50, "day": 100}}
    v, refund, _, _ = agent(c, receipts=True, save=lambda _r: None)
    assert refund("PB-2", 80).startswith("NOT DONE YET")
    assert refund("PB-3", 101).startswith("NOT DONE. ")
    assert "Waits for a yes: Refund 80 dollars on PB-2" in lines and "Not done: Refund 101 dollars on PB-3" in lines


def test_a_receipt_says_asked_for_or_done_and_never_both(monkeypatch):
    lines = []
    monkeypatch.setattr("vernot.trail.sign_summary", lambda _i, line, *_a: lines.append(line))
    c = Cloud()
    c.lines, c.rules = True, {"refund_guest": {"ask": 50, "day": 100}}
    v, refund, _, _ = agent(c, receipts=True, save=lambda _r: None)
    refund("PB-1", 1)
    refund("PB-2", 80)
    v.flush()
    assert "Done: Refund 1 dollars on PB-1" in lines and "Asked for: Refund 80 dollars on PB-2" in lines and "Done: Refund 80 dollars on PB-2" not in lines


def test_the_log_says_that_a_call_waits_or_was_refused_once_a_minute(capsys):
    c = Cloud()
    c.rules = {"refund_guest": {"ask": 50, "day": 100}}
    _, refund, _, _ = agent(c)
    refund("PB-2", 80)
    refund("PB-3", 101)
    refund("PB-4", 102)
    err = capsys.readouterr().err
    assert err.count("VERNOT: refund_guest waits for your yes") == 1 and err.count("VERNOT: refund_guest was not done: it would go over today's limit.") == 1 and "PB-" not in err


def test_tells_cloud_that_its_calls_wait_for_stop(monkeypatch):
    names = []

    def post(_url, headers, _body, _timeout):
        names.append(headers.get("User-Agent", ""))
        return 400, b"{}"
    monkeypatch.setattr("vernot.stamp._default_post", post)
    v, refund, _, _ = agent(Cloud(), receipts=True, save=lambda _r: None)
    refund("PB-1", 1)
    v.flush()
    assert names and all(n.endswith(" stop") for n in names), names


def test_says_whether_a_call_by_its_name_only_reads_and_leaves_a_listed_tool_as_it_is():
    c = Cloud()
    v, _, _, _ = agent(c)
    v.call("find_booking", {"id": "2"}, lambda: 1)
    v.call("account", {}, lambda: 1, reads=True)
    v.call("account", {"n": 2}, lambda: 1)
    v.flush()
    assert [b.get("reads") for b in c.sent if b["op"] == "call"] == [None, True, False]


def test_works_at_once_and_says_nothing_of_the_call():
    c = Cloud()
    v, refund, _, done = agent(c)
    assert refund("PB-1", amount=20) == {"refunded": 20}
    v.flush()
    assert c.sent[0]["tools"] == [{"name": "refund_guest", "amount": True}, {"name": "find_booking", "amount": False, "reads": True}]
    assert c.sent[0]["amount"] == 20 and c.sent[0]["place"] == "Vercel" and c.sent[-1]["op"] == "done"
    assert "PB-1" not in json.dumps(c.sent)
    # A framework still sees the tool's own name, arguments and description.
    assert refund.__name__ == "refund_guest" and refund.__doc__ == "Refunds a guest." and list(inspect.signature(refund).parameters) == ["booking", "amount"]


def test_tells_cloud_which_two_receipts_belong_to_a_call():
    recs: list = []
    c = Cloud()
    v, refund, _, _ = agent(c, receipts=True, save=recs.append)
    pk = create_identity(seed=SEED).public_key

    def digests():
        return [stamp_digest(from_envelope(r["envelope"]), True, pk) for r in sorted(recs, key=lambda r: r["seq"])]
    refund("PB-1", 1)
    v.flush()
    d = next(b for b in c.sent if b["op"] == "done")
    assert d["ok"] is True and d["receipts"] == digests() and len(set(d["receipts"])) == 2 and all(re.fullmatch("[0-9a-f]{64}", x) for x in d["receipts"])
    c.rules["refund_guest"] = {"day": 0}
    recs.clear()
    c.sent.clear()
    assert refund("PB-2", 2).startswith("NOT DONE")
    v.flush()
    cid = next(b["id"] for b in c.sent if b["op"] == "call")
    assert [(b["id"], b["ok"], b["receipts"]) for b in c.sent if b["op"] == "done"] == [(cid, False, digests())]
    # Someone waits for the answer and it is a no: those receipts belong to that call too.
    c = Cloud()
    c.rules["refund_guest"] = {"ask": 50}
    v, refund, _, _ = agent(c, wait=10, receipts=True, save=recs.append)
    recs.clear()
    threading.Timer(0.3, lambda: c.say(False)).start()
    assert "said no" in refund("PB-3", 130)
    v.flush()
    cid = next(b["id"] for b in c.sent if b["op"] == "call")
    assert [(b["id"], b["ok"], b["receipts"]) for b in c.sent if b["op"] == "done"] == [(cid, False, digests())]
    c = Cloud()
    v, refund, _, _ = agent(c)
    refund("PB-1", 1)
    v.flush()
    assert "receipts" not in next(b for b in c.sent if b["op"] == "done")


def test_one_days_limit_over_fresh_processes():
    c = Cloud()
    c.rules["refund_guest"] = {"day": 300}
    got = [agent(c)[1](f"PB-{i}", 100) for i in range(4)]
    assert got[:3] == [{"refunded": 100}] * 3 and got[3].startswith("NOT DONE. This would go over today's limit.")


def test_asks_then_the_next_process_runs_it_once():
    c = Cloud()
    c.rules["refund_guest"] = {"ask": 50}
    told = []
    v, refund, _, done = agent(c, wake="/api/vernot")
    assert refund("PB-7", 120).startswith("NOT DONE YET.") and done == []
    call = c.sent[-1]
    assert call["wake"] == "https://inn.vercel.app/api/vernot"
    assert call["words"] == {"title": "Refund 120 dollars on PB-7", "fields": [{"name": "booking", "value": "PB-7"}, {"name": "amount", "value": "120"}], "more": 0}
    assert "PB-7" not in call["box"]
    c.say(True)
    v2, _, _, done2 = agent(c, after=lambda x: told.append((x.tool, x.args, x.by, x.result)))
    assert v2.wake() == {"ran": 1} and v2.wake() == {"ran": 0} and v.wake() == {"ran": 0}
    assert done2 == [("PB-7", 120)] and done == []
    assert told == [("refund_guest", {"booking": "PB-7", "amount": 120}, "ann@inn.example", {"refunded": 120})]


def test_an_approved_call_runs_on_any_next_visit():
    c = Cloud()
    c.rules["refund_guest"] = {"ask": 50}
    agent(c)[1]("PB-7", 120)
    c.say(True)
    _, _, find, done = agent(c)
    assert find("PB-1") == "room 4 for PB-1" and done == [("PB-7", 120)]


def test_waits_for_the_answer_when_told_to():
    c = Cloud()
    c.rules["refund_guest"] = {"ask": 50}
    _, refund, _, done = agent(c, wait=10)
    threading.Timer(0.3, lambda: c.say(True)).start()
    assert refund("PB-7", 120) == {"refunded": 120}
    threading.Timer(0.3, lambda: c.say(False)).start()
    assert refund("PB-8", 130).startswith("NOT DONE. A person looked at this and said no.") and len(done) == 1


def test_a_program_that_stays_up_finds_the_yes_itself():
    c = Cloud()
    c.rules["refund_guest"] = {"ask": 50}
    _, refund, _, done = agent(c, env={"RENDER": "1"})
    refund("PB-7", 120)
    c.say(True)
    end = time.time() + 8
    while not done and time.time() < end:
        time.sleep(0.05)
    assert done == [("PB-7", 120)]


def test_a_stop_refuses_reading_too():
    c = Cloud()
    c.stopped = True
    _, refund, find, done = agent(c)
    assert refund("PB-1", 5).startswith("NOT DONE. This agent was stopped") and find("x").startswith("NOT DONE. This agent was stopped") and done == []


def test_async_tools_and_what_a_framework_passes():
    c = Cloud()
    c.rules["pay"] = {"ask": 50}
    paid = []

    class RunContext:  # as Pydantic AI and others pass it
        pass

    def make():
        v = connect(env={"VERNOT_KEY": KEY, **VERCEL}, post=c.post, receipts=False)

        @v.tool(amount="amount")
        async def pay(ctx: RunContext, to: str, amount: decimal.Decimal, on: dt.date = dt.date(2026, 12, 26)):
            await asyncio.sleep(0)
            paid.append((to, amount, on))
            return "paid"
        return v, pay
    assert asyncio.run(make()[1](RunContext(), "Bo", decimal.Decimal("9.50"))) == "paid"
    assert asyncio.run(make()[1](RunContext(), "Bo", decimal.Decimal("950"))).startswith("NOT DONE YET.")
    assert [f["name"] for f in c.sent[-1]["words"]["fields"]] == ["to", "amount", "on"]


def test_an_approved_async_call_runs_without_the_context_it_never_needed():
    c = Cloud()
    c.rules["pay"] = {"ask": 50}
    paid = []

    def make():
        v = connect(env={"VERNOT_KEY": KEY, **VERCEL}, post=c.post, receipts=False)

        @v.tool(amount="amount")
        async def pay(to: str, amount: decimal.Decimal, on: dt.date = dt.date(2026, 12, 26)):
            paid.append((to, amount, on))
        return v, pay
    asyncio.run(make()[1]("Bo", decimal.Decimal("950")))
    c.say(True)
    v = make()[0]

    async def inside_a_loop():  # as in an async web route
        return v.wake()
    assert asyncio.run(inside_a_loop()) == {"ran": 1}
    assert paid == [("Bo", decimal.Decimal("950"), dt.date(2026, 12, 26))]


def test_approved_calls_keep_their_loop_their_object_and_their_context():
    c = Cloud()
    c.rules["pay"] = c.rules["send"] = {"ask": 0}
    seen = []

    def make():
        v = connect(env={"VERNOT_KEY": KEY, **VERCEL}, post=c.post, receipts=False)

        @v.tool
        async def pay(ctx: "RunContext", to):  # noqa: F821
            seen.append((to, ctx, asyncio.get_running_loop()))

        class Mail:
            @v.tool
            def send(self, to):
                seen.append((to, self))
        return v, pay, Mail()

    async def main():
        v, pay, mail = make()
        ctx = object()
        await pay(ctx, "Bo")
        c.say(True)
        assert await v.awake() == {"ran": 1} and seen == [("Bo", ctx, asyncio.get_running_loop())]
        mail.send("Al")
        c.say(True)
        assert c.sent[-1]["words"]["fields"] == [{"name": "to", "value": "Al"}] and "box" not in c.sent[-1]
        assert make()[0].wake() == {"ran": 0}  # another process has no such object
        assert v.wake() == {"ran": 1} and seen[-1] == ("Al", mail)
        await pay(ctx, "Cy")
        c.say(True)
        assert make()[0].wake() == {"ran": 1} and seen[-1][:2] == ("Cy", None)
    asyncio.run(main())


def _v(c, env=VERCEL, **o):
    return connect(env={"VERNOT_KEY": KEY, **env}, post=c.post, receipts=False, **o)


def _asks(tool="refund_guest", **rule):
    c = Cloud()
    c.rules[tool] = rule or {"ask": 0}
    return c


WARM = {"RENDER": "1"}


def test_one_visitors_yes_never_runs_for_another(capsys):
    c, done = _asks(), []

    def visitor(v, user, **o):
        def refund_guest(amount):
            done.append((user, amount))
        return v.tool(refund_guest, amount="amount", **o)
    v = _v(c, WARM)
    visitor(v, "zoe")
    visitor(v, "alice")(80)
    bob = visitor(v, "bob")
    c.say(True)
    assert v.run_approved() == 1 and done == [("alice", 80)] and bob(80).startswith("NOT DONE YET")
    assert "who=" in capsys.readouterr().err and {"name": "refund_guest", "amount": True, "many": True} in next(b["tools"] for b in reversed(c.sent) if "tools" in b)
    assert "box" not in [b for b in c.sent if "words" in b][-1]
    # Named: a person sees whose it is, and it runs for them in any program.
    c, done = _asks(), []
    visitor(_v(c), "alice", who="alice")(80)
    held = [b for b in c.sent if "words" in b][-1]
    assert held["words"]["fields"][0] == {"name": "for", "value": "alice"} and held["who"] is True and "alice" not in json.dumps([b for b in c.sent if "words" not in b])
    c.say(True)
    other = _v(c)
    assert visitor(other, "bob", who="bob")(80).startswith("NOT DONE YET") and done == []
    visitor(other, "alice", who="alice")
    assert other.run_approved() == 1 and done == [("alice", 80)]


def test_two_objects_with_the_same_method_stay_apart():
    c, done = _asks("refund"), []
    v = _v(c, WARM)

    class Shop:
        def __init__(self, n):
            self.n = n

        @v.tool(amount="amount")
        def refund(self, amount):
            done.append((self.n, amount))
    a, b = Shop("a"), Shop("b")
    a.refund(5)
    c.say(True)
    assert b.refund(5).startswith("NOT DONE YET")
    v.run_approved()
    assert done == [("a", 5)]


def test_an_argument_that_is_no_data_is_shown_and_never_joins_two_calls():
    c, done = _asks("deploy"), []

    class Config:
        def __init__(self, replicas):
            self.replicas = replicas

    def make():
        v = _v(c)

        @v.tool
        def deploy(app, config):
            done.append((app, config.replicas))
        return v, deploy
    make()[1]("web", Config(3))
    assert c.sent[-1]["words"]["fields"] == [{"name": "app", "value": "web"}, {"name": "config", "value": '{\n "replicas": 3\n}'}] and "box" not in c.sent[-1]
    c.say(True)
    assert make()[1]("web", Config(0)).startswith("NOT DONE YET") and done == []
    # A framework's own config still goes unseen.
    v = _v(c)
    seen = []
    pay = v.tool(lambda to, config: seen.append(to), name="deploy")
    pay("bo", {"callbacks": object(), "configurable": {"thread_id": "1"}, "metadata": {}})
    asked = [b for b in c.sent if "words" in b][-1]
    assert [f["name"] for f in asked["words"]["fields"]] == ["to"] and "box" in asked


def test_runs_with_what_the_person_read_and_only_at_that_amount():
    c, got = _asks("buy"), []
    v = _v(c, WARM)
    buy, items = v.tool(lambda items: got.append(list(items)), name="buy"), ["pen"]
    buy(items)
    items.append("laptop")
    c.say(True)
    v.run_approved()
    assert got == [["pen"]]
    price = [80]

    def make():
        v = _v(c)
        return v, v.tool(lambda: got.append(price[0]), name="buy", amount=lambda: price[0])
    make()[1]()
    c.say(True)
    price[0] = 8000
    assert make()[0].run_approved() == 0 and len(got) == 1


def test_a_customer_who_asks_again_hears_that_it_was_done():
    c = _asks()
    agent(c)[1]("PB-1", 80)
    c.say(True)
    v, refund, find, done = agent(c)
    find("PB-1")
    assert done == [("PB-1", 80)]
    v.flush()
    assert re.match(r"DONE ALREADY\. A person said yes to this same call, and it ran at 2026-12-26 15:00 UTC\. .*Say that it is done\.", refund("PB-1", 80)) and len(done) == 1
    assert refund("PB-1", 80).startswith("NOT DONE YET")


def test_a_lost_answer_never_says_done_and_the_call_still_runs_once():
    c, n = _asks(), [0]

    def lose(op, times):
        def f(b):
            n[0] += b["op"] == op
            return b["op"] == op and n[0] <= times
        n[0] = 0
        c.lose = f
    agent(c)[1]("PB-1", 80)
    c.say(True)
    lose("look", 1)
    v, _, _, done = agent(c)
    assert v.run_approved() == 1 and len(done) == 1
    c.lose = lambda b: False
    agent(c)[1]("PB-2", 80)
    c.say(True)
    lose("look", 2)
    v, _, _, done = agent(c)
    assert v.run_approved() == 0 and v.run_approved() == 1 and len(done) == 1


def test_call_runs_after_the_yes_or_when_it_is_made_again():
    c, ran = _asks("pay"), []
    v = _v(c, WARM)
    with pytest.raises(NotDoneError, match="make the same call again") as e:
        v.call("pay", {"amount": 9}, lambda: ran.append("first"), amount="amount")
    assert e.value.code == "waiting" and "box" not in c.sent[-1]
    c.say(True)
    assert v.run_approved() == 1 and ran == ["first"]
    v.flush()
    with pytest.raises(NotDoneError) as e:
        v.call("pay", {"amount": 9}, lambda: ran.append("x"), amount="amount")
    assert e.value.code == "already_done" and ran == ["first"]
    with pytest.raises(NotDoneError):
        _v(c).call("pay", {"amount": 10}, lambda: 0, amount="amount")
    c.say(True)
    assert _v(c).call("pay", {"amount": 10}, lambda: "second", amount="amount") == "second"


def test_a_stop_also_ends_what_a_tool_may_do_while_cloud_is_down(capsys):
    c = Cloud()
    _, refund, _, done = agent(c)
    refund("PB-1", 5)
    c.stopped = True
    refund("PB-1", 6)
    c.down = True
    capsys.readouterr()
    assert "could not be checked" in refund("PB-1", 7) and len(done) == 1
    assert "refund_guest was not run, because its rules could not be checked" in capsys.readouterr().err


def test_a_tool_that_streams_still_streams():
    c, seen = Cloud(), []

    def make(env=VERCEL):
        v = _v(c, env)

        @v.tool
        def count(to):
            for i in range(1, to + 1):
                seen.append(i)
                yield i

        @v.tool
        async def acount(to):
            for i in range(1, to + 1):
                seen.append(i)
                yield i
        return v, count, acount
    v, count, acount = make()
    it = count(3)
    assert inspect.isgenerator(it) and next(it) == 1 and not any(b["op"] == "done" for b in c.sent) and list(it) == [2, 3]
    v.flush()
    assert c.sent[-1]["op"] == "done" and c.sent[-1]["ok"] is True

    async def main(f):
        return [x async for x in f(2)]
    assert asyncio.run(main(acount)) == [1, 2]
    c.rules["count"] = c.rules["acount"] = {"ask": 0}
    for i, name in ((1, "count"), (2, "acount")):
        got = list(make()[1](2)) if i == 1 else asyncio.run(main(make()[2]))
        assert len(got) == 1 and got[0].startswith("NOT DONE YET")
        c.say(True)
        seen.clear()
        assert make()[0].run_approved() == 1 and seen == [1, 2]


def test_a_line_or_an_amount_may_take_only_what_it_needs_and_says_when_it_fails(capsys):
    c = _asks("pay")
    v = _v(c)
    v.tool(lambda cents, to, note="": 0, name="pay", amount=lambda cents: cents / 100, says=lambda to: f"Pay {to}")(cents=1250, to="Bo")
    assert c.sent[-1]["amount"] == 12.5 and c.sent[-1]["words"]["title"] == "Pay Bo"
    v = _v(c)
    v.tool(lambda cents, to: 0, name="pay", amount=lambda a: a["cents"] / 100, says=lambda a: f"Pay {a['to']}")(cents=1350, to="Al")
    assert c.sent[-1]["amount"] == 13.5 and c.sent[-1]["words"]["title"] == "Pay Al"
    v = _v(c)
    v.tool(lambda cents, to: 0, name="pay", amount="amount", says=lambda x, y: "no")(1, "Cy")
    err = capsys.readouterr().err
    assert 'pay has no argument called "amount"' in err and '"says" of pay failed' in err


def test_small_things_that_must_not_break_it(monkeypatch, tmp_path):
    c = Cloud()
    v, refund, _, _ = agent(c, env={}, place="Acme: production")
    c.down = True
    assert not v.check()["ok"] and ":" not in v.place.label
    c.down = False
    refund("PB-1", 5)
    assert [t["name"] for t in c.sent[0]["tools"]] == ["refund_guest", "find_booking"]
    # The key in a .env file that nobody loaded, on a computer only.
    monkeypatch.chdir(tmp_path)
    (tmp_path / ".env").write_text(f'A=1\nVERNOT_KEY="{KEY}"\n')
    assert connect(env={}, post=c.post).check()["ok"] and not connect(env=VERCEL, post=c.post).check()["ok"]
    assert connect(env=VERCEL, post=c.post).wake()["problem"].startswith("VERNOT_KEY is not set here")


def test_a_failing_tool_still_raises_and_call_raises_a_refusal():
    c = Cloud()
    v = connect(env={"VERNOT_KEY": KEY, **VERCEL}, post=c.post, receipts=False)

    @v.tool
    def send(to: str):
        raise ValueError("no such inbox")
    with pytest.raises(ValueError, match="no such inbox"):
        send("bo")
    v.flush()
    assert c.sent[-1]["op"] == "done" and c.sent[-1]["ok"] is False
    c.rules["pay"] = {"day": 10}
    assert v.call("pay", {"amount": 9}, lambda: "ok", amount="amount") == "ok"
    with pytest.raises(NotDoneError) as e:
        v.call("pay", {"amount": 9}, lambda: "ok", amount="amount")
    assert e.value.code == "over_day"


def test_a_missing_or_broken_key_is_said_in_plain_words(capsys):
    c = Cloud()
    v = connect(env=VERCEL, post=c.post)
    ran = []
    pay, look = v.tool(lambda to: ran.append(to), name="pay"), v.tool(lambda: "seen", name="look", reads=True)
    assert pay("bo").startswith("NOT DONE. This agent is not fully set up yet") and pay("bo") and ran == [] and look() == "seen"
    assert v.check()["problem"] == "VERNOT_KEY is not set here. Set it in Vercel's settings. Don't have it any more? Open Agents in the VERNOT Cloud dashboard and press New key beside this agent."
    err = capsys.readouterr().err
    assert err.count("VERNOT_KEY is not set here") == 1 and "tools that act do not run" in err
    assert "holds an API key, and that is only a part of it" in connect("vn_test_half", env=VERCEL, post=c.post).check()["problem"]
    assert "not a whole key" in connect("guest-desk.half", env=VERCEL, post=c.post).check()["problem"] and c.sent == []


def test_cloud_down():
    c = Cloud()
    v, refund, find, done = agent(c)
    assert refund("PB-1", 5) == {"refunded": 5}  # Cloud said that it has no rule
    v.flush()
    c.down = True
    assert refund("PB-2", 5) == {"refunded": 5} and find("x") == "room 4 for x"
    _, refund2, find2, done2 = agent(c)
    assert refund2("PB-3", 5).startswith("NOT DONE. The rules for this could not be checked") and find2("x") == "room 4 for x" and done2 == []


def test_block_if_unsure_never_runs_on_what_cloud_said_earlier():
    c = Cloud()

    def made(kw, all_=False):
        return connect(env={"VERNOT_KEY": KEY, **VERCEL}, post=c.post, receipts=False, block_if_unsure=all_).tool(lambda: "paid", name="pay", **kw)
    tools = [made({}), made({"block_if_unsure": True}), made({}, True), made({"reads": True}, True), made({"block_if_unsure": False}, True)]
    assert [t() for t in tools] == ["paid"] * 5
    c.down = True
    assert ["paid" if (x := t()) == "paid" else x[:42] for t in tools] == ["paid", *["NOT DONE. The rules for this could not be c"[:42]] * 3, "paid"]
    v = connect(env={"VERNOT_KEY": KEY, **VERCEL}, post=c.post, receipts=False)
    c.down = False
    assert v.call("pay", {}, lambda: "paid", block_if_unsure=True) == "paid"
    c.down = True
    assert v.call("pay", {}, lambda: "paid") == "paid"
    with pytest.raises(NotDoneError):
        v.call("pay", {}, lambda: "paid", block_if_unsure=True)


def test_a_refused_key_runs_nothing(capsys):
    c = Cloud()
    c.status = 401
    _, refund, _, done = agent(c)
    assert refund("PB-1", 5).startswith("NOT DONE. This agent is not fully set up yet") and done == []
    err = capsys.readouterr().err
    assert "Check VERNOT_KEY" in err and "k" * 20 not in err


def test_needs_no_disk_and_keeps_the_agent_quick(monkeypatch, tmp_path):
    c = Cloud()
    monkeypatch.setattr("builtins.open", lambda *a, **k: (_ for _ in ()).throw(PermissionError(13, "read only")))
    monkeypatch.setattr("os.makedirs", lambda *a, **k: (_ for _ in ()).throw(PermissionError(13, "read only")))
    monkeypatch.setenv("HOME", "/nonexistent")
    v, refund, _, _ = agent(c, env={}, receipts=True)
    start = time.monotonic()
    assert refund("PB-1", 5) == {"refunded": 5} and time.monotonic() - start < 3


def test_signs_each_call_into_a_file_or_where_it_is_told(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    c, kept = Cloud(), []
    c.rules["refund_guest"] = {"day": 10}
    v, refund, _, _ = agent(c, receipts=True, save=kept.append)
    refund("PB-1", 5), refund("PB-2", 50)
    v.flush()
    assert [r["kind"] for r in kept] == ["tool_call", "tool_result"] * 2 and not (tmp_path / "trails").exists()
    v, refund, _, _ = agent(c, env={}, receipts=True)
    refund("PB-3", 1)
    v.flush()
    f, = (tmp_path / "trails").glob("guest-desk-*.jsonl")
    assert len(f.read_text().splitlines()) == 2


def test_signs_who_asked_and_which_approval_a_call_waits_for():
    c, kept = Cloud(), []
    c.rules["refund_guest"] = {"ask": 40}

    def has(r, *words):
        return all(w.encode() in from_envelope(r["envelope"]) for w in words)
    v, refund, _, _ = agent(c, receipts=True, save=kept.append, asked_by=lambda: "ruth@inn.example")
    refund("PB-1", 80), v.flush()
    cid = _held(c)[0]["id"]
    assert has(kept[0], "approval_asked", cid, "ruth@inn.example")
    c.say(True)
    kept.clear()
    v, refund, _, done = agent(c, receipts=True, save=kept.append)
    assert v.run_approved() == 1 and done == [("PB-1", 80)]
    refund("PB-2", 1), v.flush()
    late = [r for r in kept if r["trail"] == f"approved_{cid}"]
    assert [r["kind"] for r in late] == ["tool_call", "tool_result"] and has(late[0], "approved_by", "ann@inn.example", "ruth@inn.example")
    assert len(kept) == 4 and "ruth" not in json.dumps(c.sent) and not v._late


def test_sends_the_readable_line_only_when_the_owner_keeps_those():
    c = Cloud()
    v, refund, _, _ = agent(c)
    refund("PB-1", 5), v.flush()
    assert "line" not in c.sent[-1]
    c.lines = True
    refund("PB-2", 6), v.flush()
    assert c.sent[-1]["line"] == "Refund 6 dollars on PB-2"


def test_reads_the_secret_however_it_was_pasted():
    for t in (KEY, f"VERNOT_KEY={KEY}", f'VERNOT_KEY = "{KEY}"', f" '{KEY}'\n"):
        s = parse_secret(t)
        assert s and (s.name, s.api_key, s.seed) == ("guest-desk", API_KEY, SEED)
    assert parse_secret(f"{API_KEY}.{KEY.split('.')[-1]}").name is None
    assert parse_secret(API_KEY) is None and parse_secret(KEY[:-3]) is None and API_KEY not in repr(parse_secret(KEY))


def test_reads_an_amount_and_nothing_that_could_mean_two_things():
    assert [read_amount(x) for x in (40, "40.00", "$1,200.50", decimal.Decimal("9.5"))] == [40, 40, 1200.5, 9.5]
    assert [read_amount(x) for x in ("€1.200", "1.200")] == [None, None] and [read_amount(x) for x in ("0.125", "12.5")] == [0.125, 12.5]
    assert [read_amount(x) for x in ("1.200,50", "12,5", "40 EUR", -1, float("nan"), None, True, "", [4], 1e12)] == [None] * 10


def test_knows_where_it_runs():
    assert place_of({"VERCEL": "1", "VERCEL_ENV": "preview", "VERCEL_URL": "x.vercel.app"}).url == "https://x.vercel.app"
    assert place_of({"REPL_ID": "1", "REPLIT_DEPLOYMENT": "1", "REPLIT_DOMAINS": "a.replit.app,b"}) .label == "Replit"
    assert place_of({}, "Lovable").label == ("Lovable" if sys.platform == "linux" else place_of({}).label) and place_of({"REPL_ID": "1", "REPLIT_DEPLOYMENT": "1"}, "Mine").label == "Replit"
    assert not place_of({}).hosted and not place_of({"VERCEL": "1", "VERCEL_ENV": "development"}).hosted


def test_plain_arguments_and_words():
    a = {"n": decimal.Decimal("1.10"), "d": dt.date(2026, 1, 2), "t": (1, None), "deep": {"x": 1.5}}
    assert unplain(json.loads(json.dumps(plain(a)))) == {**a, "t": [1, None]}
    assert plain({"db": object()}) is None
    w = words_of({"order": {"to": "Bo", "card_number": "4242", "more": {"api_key": "x", "a": 1}}}, None)
    assert [f["name"] for f in w["fields"]] == ["to", "card_number", "more"] and "4242" not in str(w) and '"api_key": "(hidden)"' in w["fields"][2]["value"]
    long = words_of({"body": "x" * 5000, **{f"k{i}": "y" * 1000 for i in range(60)}}, None)
    assert long["fields"][0]["cut"] and len(json.dumps(long)) < 12_000 and long["more"] > 0


def test_the_same_formats_as_the_typescript_package():
    k = seal_keys(SEED)
    args = {"booking": "PB-1", "amount": 40}
    # Made by src/vernot/askWire.ts, checked there too (connect.spec.ts).
    assert fingerprint(k.mac, "refund_guest", args, "id") == VECTOR["fp"] and fingerprint(k.mac, "refund_guest", args, "id", "ann") == VECTOR["fp_who"]
    assert open_box(k.box, "call-1", "refund_guest", VECTOR["box"]) == (args, "ann")
    with pytest.raises(Exception):
        open_box(k.box, "call-2", "refund_guest", VECTOR["box"])
    assert open_box(k.box, "a", "b", seal(k.box, "a", "b", {"x": 1})) == ({"x": 1}, None)


# ─── review round 2 ───────────────────────────────────────────────────────

def _held(c):
    return [b for b in c.sent if "words" in b]


def _until(ok, seconds=9):
    end = time.time() + seconds
    while not ok() and time.time() < end:
        time.sleep(0.02)
    assert ok()


def _fake(monkeypatch, module, **classes):
    """A framework as its own package holds it."""
    m = types.ModuleType(module)
    for n, c in classes.items():
        c.__module__ = module
        setattr(m, n, c)
    monkeypatch.setitem(sys.modules, module, m)


def test_a_tool_made_while_serving_a_visitor_is_theirs_alone(serving, capsys):
    def visitor(v, user, done):
        def refund_guest(amount):
            done.append((user, amount))
        return v.tool(refund_guest, amount="amount")
    c, done = _asks(), []
    one, two = _v(c), _v(c)
    alice = visitor(one, "alice", done)
    alice(80), alice(80)
    assert len([x for x in c.calls.values() if x["state"] == "waiting"]) == 1 and "box" not in _held(c)[-1]
    c.say(True)
    assert visitor(two, "bob", done)(80).startswith("NOT DONE YET") and two.run_approved() == 0 and one.run_approved() == 1 and done == [("alice", 80)]
    assert "refund_guest is made while a visitor is served" in capsys.readouterr().err and next(b["tools"] for b in c.sent if "tools" in b)[0]["many"] is True
    # A laptop makes tools again on each save, which says nothing about visitors.
    c = _asks()
    v = _v(c, {"CODESPACES": "1"})
    visitor(v, "a", done), visitor(v, "b", done)(1)
    assert "many" not in next(b["tools"] for b in c.sent if "tools" in b)[0]


def test_knows_a_file_that_is_being_loaded_from_a_visitor_that_is_served(tmp_path):
    (tmp_path / "tools.py").write_text("from vernot import connect\nv = connect(env={'VERCEL': '1'})\n@v.tool\ndef top(): pass\ndef make(n): v.tool(lambda: 0, name=n)\nmake('helper')\n")
    (tmp_path / "later.py").write_text("from tools import v\nv.tool(lambda: 0, name='second_file')\n")
    (tmp_path / "main.py").write_text("import asyncio, json, threading, importlib\nfrom tools import v, make\ndef setup(): make('main_helper')\nsetup()\n"
                                      "async def handler():\n    make('in_handler')\n    importlib.import_module('later')\nasyncio.run(handler())\nt = threading.Thread(target=make, args=('in_thread',)); t.start(); t.join()\nprint(json.dumps(sorted(v._many)))\n")
    out = subprocess.run([sys.executable, "main.py"], cwd=tmp_path, capture_output=True, text=True, env={**os.environ, "PYTHONPATH": os.getcwd()})
    assert json.loads(out.stdout) == ["in_handler", "in_thread"], out.stderr


def test_who_is_signed_in_by_a_framework_keeps_people_apart(monkeypatch, capsys):
    @dataclasses.dataclass
    class Deps:
        user: str

    class RunContext:  # Pydantic AI
        def __init__(self, user):
            self.deps = Deps(user)

    class RunContextWrapper:  # OpenAI Agents
        def __init__(self, user):
            self.context = {"user": user}

    class Context:  # MCP: outside a request its values can't be read
        def __init__(self, user):
            self.session_id = user

        @property
        def client_id(self):
            raise ValueError("no request")
    _fake(monkeypatch, "pydantic_ai", RunContext=RunContext)
    _fake(monkeypatch, "agents", RunContextWrapper=RunContextWrapper)
    _fake(monkeypatch, "mcp", Context=Context, ClientSession=type("ClientSession", (), {}))
    for make in (RunContext, RunContextWrapper, Context, lambda u: {"configurable": {"user_id": u, "thread_id": time.time()}}):
        c, done = _asks("pay"), []
        v = _v(c)
        config = v.tool(lambda config, amount: done.append(amount), name="pay")
        for user in ("alice", "alice", "bob"):
            assert config(make(user), 5).startswith("NOT DONE YET")
        waits = [x for x in c.calls.values() if x["state"] == "waiting"]
        assert len(waits) == 2 and all("box" not in x and x["who"] is True for x in waits) and "alice" not in json.dumps(c.sent)
        c.say(True)
        assert _v(c).run_approved() == 0 and v.run_approved() == 1 and done == [5]
    assert "pay can see who is signed in" in capsys.readouterr().err
    # A thread's number means nothing, and a name given by `who` shows on the card.
    c = _asks("pay")
    pay = _v(c).tool(lambda config, amount: 0, name="pay")
    pay({"configurable": {"thread_id": "1"}}, 5), pay({"configurable": {"thread_id": "2"}}, 5)
    assert len(_held(c)) == 1 and "box" in _held(c)[0]
    c = _asks("pay")
    _v(c).tool(lambda ctx, amount: 0, name="pay", who=lambda ctx: ctx.deps.user)(RunContext("ann"), 5)
    assert _held(c)[0]["words"]["fields"][0] == {"name": "for", "value": "ann"} and _held(c)[0]["who"] is True


def test_who_can_be_read_from_the_arguments_in_any_program():
    c, done = _asks("pay"), []

    def make(who):
        v = _v(c)
        return v, v.tool(lambda user, amount: done.append((user, amount)), name="pay", who=who)
    make(lambda user: user)[1]("ann", 5)
    c.say(True)
    assert make("zoe")[0].run_approved() == 0 and make(None)[0].run_approved() == 0 and make(lambda user: user)[0].run_approved() == 1 and done == [("ann", 5)]


def test_code_of_your_own_with_a_framework_s_name_is_no_framework(monkeypatch):
    class Context:
        def __init__(self, order):
            self.order = order
    for module in ("agents", "mcp", "google.shop"):
        monkeypatch.setitem(sys.modules, module, types.ModuleType(module))
        Context.__module__ = module
        c = _asks("pay")
        pay = _v(c).tool(lambda context: 0, name="pay")
        pay(Context("A-1")), pay(Context("A-2"))
        assert [h["words"]["fields"] for h in _held(c)] == [[{"name": "context", "value": '{\n "order": "A-1"\n}'}], [{"name": "context", "value": '{\n "order": "A-2"\n}'}]]


def test_reading_stops_with_a_bad_key_a_stop_and_a_never():
    c = Cloud()
    find = agent(c)[2]
    c.status = 403
    assert find("x").startswith("NOT DONE")
    c = Cloud()
    find = agent(c)[2]
    c.stopped = True
    find("x")
    c.down = True
    assert find("x").startswith("NOT DONE")
    c.down = c.stopped = False
    assert find("x") == "room 4 for x"
    c.down = True
    assert find("x") == "room 4 for x"


def test_a_yes_whose_answer_got_lost_while_waiting_still_runs_once():
    c = _asks()
    v, refund, _, done = agent(c, env={}, wait=1)
    threading.Timer(0.2, lambda: (c.say(True), setattr(c, "lose", lambda b: b["op"] == "look"))).start()
    assert refund("PB-1", 80).startswith("NOT DONE YET") and done == []
    c.lose = lambda b: False
    assert v.run_approved() == 1 and v.run_approved() == 0 and done == [("PB-1", 80)]


def test_a_call_whose_answer_got_lost_twice_is_the_same_call_when_it_is_made_again():
    c = _asks()
    agent(c)[1]("PB-1", 80)
    c.say(True)
    _, refund, _, done = agent(c)
    c.lose = lambda b: b["op"] == "call"
    assert "could not be checked" in refund("PB-1", 80)
    n = len(c.sent)
    c.lose = lambda b: False
    refund("PB-1", 80)
    assert c.sent[n]["id"] == c.sent[n - 1]["id"]


def test_a_look_at_what_is_ready_never_drops_a_call_that_began_waiting_since():
    c, gate, seen = _asks(), threading.Event(), threading.Event()
    v, refund, _, done = agent(c, env={})
    inner = v._post_fn

    def slow(url, headers, body, timeout):
        out = inner(url, headers, body, timeout)
        if json.loads(body)["op"] == "ready" and not seen.is_set():
            seen.set(), gate.wait(5)
        return out
    v._post_fn = slow
    poll = threading.Thread(target=v.run_approved)
    poll.start(), seen.wait(5)
    with pytest.raises(NotDoneError):
        v.call("refund_guest", {"x": 1}, lambda: done.append("mine"))
    gate.set(), poll.join()
    c.say(True)
    assert v.run_approved() == 1 and done == ["mine"]


def test_an_async_call_that_was_left_while_it_waited_still_runs_after_the_yes():
    for late in (False, True):  # the yes comes after the agent left, or its answer is on the way as it leaves
        c, done = _asks("pay"), []
        v = _v(c, {}, wait=3)

        @v.tool
        async def pay(to):
            done.append(to)

        async def main():
            if late:
                inner = v._post_fn

                def slow(url, headers, body, timeout):
                    out = inner(url, headers, body, timeout)
                    if json.loads(body)["op"] == "look":
                        time.sleep(0.4)
                    return out
                v._post_fn = slow
            t = asyncio.create_task(pay("Bo"))
            while not any(x["state"] == "waiting" for x in c.calls.values()):
                await asyncio.sleep(0.01)
            if late:
                c.say(True)
                while not any(b["op"] == "look" for b in c.sent):
                    await asyncio.sleep(0.01)
            t.cancel()
            with pytest.raises(asyncio.CancelledError):
                await t
            if not late:
                c.say(True)
            end = time.time() + 12
            # Not only until it ran: asyncio.run cancels whatever is still going, and its report comes a moment later.
            while not (done and [x["state"] for x in c.calls.values()] == ["ran"]) and time.time() < end:
                await asyncio.sleep(0.05)
        asyncio.run(main())
        v.run_approved(), v.flush()
        assert done == ["Bo"] and [x["state"] for x in c.calls.values()] == ["ran"]


def test_the_end_of_the_program_waits_for_an_approved_call(tmp_path):
    (tmp_path / "run.py").write_text(f"""
import sys, time
sys.path.insert(0, {os.path.dirname(__file__)!r})
from test_connection import Cloud, KEY
from vernot import connect
c = Cloud(); c.rules["pay"] = {{"ask": 0}}
v = connect(env={{"VERNOT_KEY": KEY}}, post=c.post, receipts=False)
started = []
def pay():
    started.append(1); time.sleep(1.5); print("paid", flush=True)
v.tool(pay)(); c.say(True)
while not started: time.sleep(0.02)
print("leaving", flush=True)
""")
    out = subprocess.run([sys.executable, "run.py"], cwd=tmp_path, capture_output=True, text=True, env={**os.environ, "PYTHONPATH": os.getcwd()}, timeout=30)
    assert out.stdout.split() == ["leaving", "paid"], out.stderr


def test_waking_in_an_async_route_never_waits_for_a_call_that_needs_that_loop(capsys):
    c, ran = _asks("pay"), []
    v = _v(c, WARM)

    @v.tool
    async def pay(to):
        ran.append(to)
        await asyncio.sleep(0.3)

    async def main():
        await pay("Bo")
        c.say(True)
        other = asyncio.create_task(v.awake())
        while not ran:
            await asyncio.sleep(0.01)
        assert v.wake() == {"ran": 0} and await other == {"ran": 1}
    asyncio.run(asyncio.wait_for(main(), 10))
    assert "await vernot.awake()" in capsys.readouterr().err


def test_an_approved_tool_that_ends_the_program_or_uses_another_tool_stops_nothing():
    c, ran = _asks("pay"), []
    c.rules["leave"] = {"ask": 0}
    v = _v(c)
    note = v.tool(lambda: ran.append("note"), name="note")
    pay = v.tool(lambda n: (note(), ran.append(n)), name="pay")
    v.tool(lambda: sys.exit(3), name="leave")()
    pay(1), pay(2)
    for _ in range(3):
        c.say(True)
    start = time.monotonic()
    assert v.run_approved() == 3 and sorted(map(str, ran)) == ["1", "2", "note", "note"] and time.monotonic() - start < 3
    v.flush()
    assert sorted(x["state"] for x in c.calls.values() if x.get("tool") != "note") == ["failed", "ran", "ran"]


class Speed(enum.Enum):
    FAST = "fast"


class Kind(str, enum.Enum):
    CARD = "card"


class Point(NamedTuple):
    x: int


def test_values_come_back_as_what_they_were():
    c, got = _asks("ship"), []

    def make():
        v = _v(c)

        @v.tool
        def ship(speed: Speed, kind: Optional[Kind] = None, n: int = 0):
            got.append((speed, kind, n))
        return v, ship
    make()[1](Speed.FAST, Kind.CARD, 2**60)
    assert _held(c)[0]["words"]["fields"] == [{"name": "speed", "value": "fast"}, {"name": "kind", "value": "card"}, {"name": "n", "value": str(2**60)}]
    c.say(True)
    assert make()[0].run_approved() == 1 and got == [(Speed.FAST, Kind.CARD, 2**60)] and type(got[0][1]) is Kind
    # What would come back as something else stays with the program that asked.
    assert [plain({"x": x}) for x in (Kind.CARD, Point(1), {"$vernot": "date", "v": "x"}, [Speed.FAST])] == [None] * 4


def test_the_card_reads_the_same_as_from_typescript():
    f = words_of({"a": None, "b": False, "c": 1.0, "d": {"e": 2.0, "f": None}, "g": object()}, None)["fields"]
    assert [x["value"] for x in f] == ["null", "false", "1", '{\n "e": 2,\n "f": null\n}', "(cannot be shown)"]
    assert [read_amount(x) for x in ("\ufeff5", "\x1c5", " 5\xa0")] == [None, None, 5]
    assert parse_secret(f"export VERNOT_KEY={KEY}").name == "guest-desk"
    # One fingerprint where JSON alone differs between languages. The same call in connect.spec.ts.
    k = seal_keys(SEED).mac
    assert fingerprint(k, "t", {"n": 1e21, "s": "a\ud800"}, "id", mark="m") == VECTOR["fp_odd"] and fingerprint(k, "t", {}, "id", mark="m") != fingerprint(k, "t", {}, "id")


def test_says_so_when_nothing_can_wake_it_and_when_a_call_is_too_long_to_keep(capsys):
    connect(env={"VERNOT_KEY": KEY, "K_SERVICE": "x"}, post=Cloud().post, wake="/api/vernot").check()
    assert "Google Cloud Run doesn't say its own address" in capsys.readouterr().err
    connect(env={"VERNOT_KEY": KEY, **VERCEL}, post=Cloud().post, wake="/api/vernot").check()
    assert capsys.readouterr().err == ""
    c = _asks()
    agent(c)[1]("x" * 120_000, 1)
    assert "box" not in _held(c)[0] and "too long to keep" in capsys.readouterr().err


VECTOR = {"fp_odd": "vO8wGwbBFmNzRVwnG552YFy3KfoCeopNiCQt4S8tLK4", "fp": "jTx-GzS4FL9B2URaqZxUYBUwy8YX5n8yPGfpTUy4_8k", "fp_who": "nc9cA-3h4NKjT7SLZ3SzHL3pBMRkJdehfxXtmeOOX2E", "box": "LC-TzlNqxtyo6zPlf3fLMYZ0kIHLucgqPRSMKAbfQEYxvN0BgYYYFvhYTIKQtDOExYPkGT_GFztrsSSKy2ky-ZpAgZGeHQFBUTTW1PP2OaxT78Q9DjYC"}


def _offline_agent(c, done, **o):
    """Keeps its files, as on a laptop."""
    v = connect(env={"VERNOT_KEY": KEY, **o.pop("env", {})}, post=c.post, **o)
    return v, v.tool(lambda guest, amount: done.append(guest) or f"paid {guest}", name="refund", amount="amount")


def test_with_no_internet_the_try_is_signed_here_and_the_next_run_sends_its_receipts(monkeypatch, tmp_path, capsys):
    from vernot.trail import load_trail
    monkeypatch.chdir(tmp_path)
    got, waits, net = [], [], {"status": None}

    def post(_url, headers, _body, _timeout):
        if net["status"] is None:
            raise OSError("no route")
        waits.append(headers.get("Vernot-Waiting"))
        if net["status"] == 429:
            return 429, b'{"error":"stamp_rate_limited"}'
        got.append(1)
        return 200, b'{"stamped":true,"receipt":{"id":"r"}}'
    monkeypatch.setattr("vernot.stamp._default_post", post)
    c, done = Cloud(), []
    c.down = True
    v, refund = _offline_agent(c, done)
    assert refund("ann", 5).startswith("NOT DONE. The rules") and done == []
    v.flush(0.5)
    err = capsys.readouterr().err
    assert "2 receipts are not sent yet. They wait in trails/unsent, and the next run sends them." in err
    file = next(tmp_path.glob("trails/*.jsonl"))
    assert [(r["kind"], r["stamp"]["status"]) for r in load_trail(str(file))] == [("tool_call", "pending"), ("tool_result", "pending")]
    kept = "".join(p.read_text() for p in (tmp_path / "trails/unsent").iterdir())
    assert kept and "ann" not in kept and "vn_test_" not in kept
    assert (tmp_path / "trails/.gitignore").read_text() == "*\n"
    v._stamper.close(0.1)

    def a_minute_later():
        for p in (tmp_path / "trails/unsent").glob("*.json"):
            p.write_text(re.sub(r'("next_attempt_at": ?)[\d.]+', r"\g<1>0", p.read_text()))
    a_minute_later()

    # Refused for speed: kept as well, and said how many wait.
    c.down, net["status"] = False, 429
    w, refund = _offline_agent(c, done)
    refund("bob", 1)
    w.flush(1.0)
    assert done == ["bob"] and not got and any(re.fullmatch(r"\d+;disk", x or "") for x in waits)
    w._stamper.close(0.1)

    a_minute_later()
    net["status"] = 200
    x, refund = _offline_agent(c, done)
    refund("cat", 1)
    x.flush()
    assert len(got) == 6
    assert [r["stamp"]["status"] for r in load_trail(str(file))] == ["stamped", "stamped"]


def _no_route(*_a):
    raise OSError("no route")


def test_without_a_key_the_try_is_noted_in_a_file_of_its_own(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    done = []
    _, refund = _offline_agent(Cloud(), done, env={"VERNOT_KEY": ""})
    assert refund("ann", 5).startswith("NOT DONE. This agent is not fully set up")
    note = tmp_path / "trails/not-signed.log"
    line = json.loads(note.read_text())
    assert line["tool"] == "refund" and line["ran"] is False and line["arguments"] == {"guest": "ann", "amount": 5} and done == []
    _, refund = _offline_agent(Cloud(), done, env={"VERNOT_KEY": ""}, redactable=True)
    refund("bob", 5)
    assert "bob" not in note.read_text()
    if os.name != "nt":
        assert note.stat().st_mode & 0o77 == 0


def test_redactable_details_can_be_taken_out_and_the_record_still_checks_out(monkeypatch, tmp_path):
    from vernot.sdk import public_record
    from vernot.trail import load_trail, redact_trail, verify_trail
    monkeypatch.setattr("vernot.stamp._default_post", _no_route)
    monkeypatch.chdir(tmp_path)
    v, refund = _offline_agent(Cloud(), [], redactable=True)
    refund("ann", 5)
    v.flush(0.5)
    records = load_trail(str(next(tmp_path.glob("trails/*.jsonl"))))
    assert "ann" in json.dumps(records)
    clean = redact_trail(records)
    assert "ann" not in json.dumps(clean)
    assert verify_trail(clean, [public_record(create_identity(seed=SEED))]).ok


def test_keeps_nothing_where_the_program_saves_its_own_records(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr("vernot.stamp._default_post", _no_route)
    monkeypatch.chdir(tmp_path)
    c = Cloud()
    c.down = True
    v, refund = _offline_agent(c, [], save=lambda _r: None)
    refund("ann", 5)
    v.flush(0.3)
    assert not (tmp_path / "trails").exists() and "lost if this program ends now" in capsys.readouterr().err
