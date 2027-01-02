# SPDX-License-Identifier: Apache-2.0
"""Puts an agent under the rules its owner sets in the VERNOT Cloud dashboard: ask me first, at most so much a day, at most
so many times a day, never, and Stop. Wire it once, then everything is a switch in the dashboard.

    from vernot import connect
    vernot = connect()                      # reads VERNOT_KEY

    @vernot.tool(amount="amount", says=lambda order, amount: f"Refund {amount} dollars on order {order}")
    def refund(order: str, amount: float) -> str: ...

Before the tool runs, Cloud is asked, so every copy of the agent shares one set of rules and one day's total. It needs no
disk, so it works on hosts such as Vercel and Replit. When Cloud can't be reached the tool does not run, unless it only
reads, or Cloud said in the last 10 minutes that it has no rule. It runs inside your own program, so it holds an agent that
follows its code, not someone who can change it.

Make each tool once, at the top of a file, with everything it needs in its arguments: a yes is for one tool with one set of
arguments. A tool that knows who is signed in some other way needs `who`. Without it, a yes counts only for the very
function that asked, so one visitor's yes never runs for another.

What Cloud gets: the tool's name, the amount, where the program runs, and with `per` the customer, shop or account it is
for. The words of a call go there only when it waits for a person, or when an owner turned on readable summaries.
"""
from __future__ import annotations

import asyncio
import base64
import copy
import dataclasses
import datetime as _dt
import enum
import functools
import inspect
import json
import os
import re
import secrets
import sys
import threading
import time
import typing
import weakref
from concurrent.futures import Future, ThreadPoolExecutor, wait as wait_for
from dataclasses import dataclass, field, replace
from typing import Any, Callable, Mapping, Optional, TypeVar, Union

from .ask_wire import Place, SealKeys, Secret, fingerprint, key_in_file, name_ok, open_asked, parse_secret, per_of, place_of, plain, read_amount, read_per, seal, seal_keys, unplain, words_of
from .sdk import Identity, Vernot, create_identity
from .stamp import JsonFileStampStore, Stamper, _default_post
from .summary import clean_summary, stamp_digest
from .trail import Trail, late_trail_id
from .verify import from_envelope

API = "https://api.vernot.dev"
NOT_UNTIL = " Until then, tools that act do not run."
_TIMEOUT_S, _SLEEPY_WAIT_S, _FREE_FOR_S, _TRAIL_MAX = 6.0, 2.0, 600.0, 400
_NEW_KEY = "Open Agents in the VERNOT Cloud dashboard and press New key beside this agent"
_HOW = "Do not try another way and do not split it up."
SAYS = {
    "waiting": "NOT DONE YET. A person has to say yes to this first, and they have been asked. Say that it is waiting for approval. After a yes it runs while this program is running, or the next time it starts, so do not call this again.",
    "over_day": f"NOT DONE. This would go over today's limit. Say that this would go over today's limit, so it can't be done today. {_HOW}",
    "too_big": f"NOT DONE. This is more than this agent may do in a whole day. Say that it is over the limit, so it can't be done here. {_HOW}",
    "over_most": f"NOT DONE. This is more than this agent may do in one call. Say that it is over the limit, so it can't be done here. {_HOW}",
    "blocked": f"NOT DONE. This agent is not allowed to do this for this one. Say that you can't do it here. {_HOW}",
    "over_times": f"NOT DONE. This was already done as many times as allowed today. Say that today's limit is reached, so it can't be done today. {_HOW}",
    "never": f"NOT DONE. This agent is not allowed to do this. Say that you can't do it. {_HOW}",
    "no_amount": f"NOT DONE. This has a daily limit, and the amount could not be read. {_HOW}",
    "stopped": "NOT DONE. This agent was stopped by the people who run it. Say that this can't be done right now. Do not call any more tools.",
    "said_no": f"NOT DONE. A person looked at this and said no. Say that it was not approved. {_HOW}",
    "expired": "NOT DONE. Nobody answered in time, so it did not run. Say that it was not approved in time.",
    "too_many": "NOT DONE. Too many requests already wait for a person. Say that it can't be done right now.",
    "unreachable": "NOT DONE. The rules for this could not be checked just now, so it did not run. Say that it can't be done right now and to try again in a few minutes.",
    "not_set_up": "NOT DONE. This agent is not fully set up yet, so it did not run. Say that it can't be done right now.",
    "already_done": "DONE ALREADY. A person said yes to this same call, and it ran$AT. It was not done a second time. Say that it is done. Only if they want it done once more, call this again.",
    "being_done": "NOT DONE AGAIN. A person said yes to this same call, and it is being done right now. Say that it was approved and is on its way. Do not call this again.",
    "failed": "NOT DONE. A person said yes to this, but it failed. Say that it did not work.",
    "changed": "NOT DONE. The amount changed after a person said yes, so it did not run. Say that it needs approval again.",
}
# The same for the person who reads the program's log.
_NOTES = {
    "waiting": "waits for your yes: dash.vernot.dev/account/#approvals. After a yes it runs while this program is up, or the next time it starts.",
    "over_day": "was not done: it would go over today's limit.",
    "too_big": "was not done: it is more than a whole day's limit.",
    "over_most": "was not done: it is more than one call may be.",
    "blocked": "was not done: it is for one you blocked, or it didn't say who it is for.",
    "over_times": "was not done: it was done as often as allowed today.",
    "never": "was not done: your rule says never.",
    "no_amount": "was not done: it has a limit, and no amount could be read.",
    "stopped": "was not done: this agent is stopped.",
    "said_no": "was not done: a person said no.",
    "expired": "was not done: nobody answered in time.",
    "too_many": "was not done: too many calls already wait for an answer.",
    "unreachable": "was not run, because its rules could not be checked.",
    "not_set_up": "was not done: this agent is not set up yet.",
    "already_done": "got your yes and was done already, once.",
    "being_done": "got your yes and is being done now, once.",
    "failed": "failed after a yes.",
    "changed": "was not done: the amount changed after the yes.",
}
# How a call that gave no answer reads on its receipt.
_ENDS = (("NOT DONE YET", "Waits for a yes"), ("DONE ALREADY", "Already done, not done twice"), ("NOT DONE AGAIN", "Being done, not done twice"), ("NOT DONE", "Not done"))
_WAITING_CALL = "NOT DONE YET. A person has to say yes to this first, and they have been asked. After a yes it runs on its own while this program is up. If it has ended by then, make the same call again."
# Arguments a framework passes for itself. An approved call runs again without them. Anything else is an argument of the call.
_CONTEXT = {"ctx", "context", "config", "run_manager", "callbacks", "runtime", "wrapper", "tool_context", "run_context"}
_CONTEXT_TYPE = re.compile(r"\b(RunContext|RunContextWrapper|ToolContext|ToolRuntime|RunnableConfig|(Async)?CallbackManagerForToolRun|Injected\w+|FastMCPContext|mcp\.\w[\w.]*Context)\b")
_FRAMEWORKS = {"langchain", "langchain_core", "langgraph", "agents", "pydantic_ai", "crewai", "google", "mcp", "fastmcp", "llama_index", "autogen", "autogen_core", "strands", "semantic_kernel", "agno", "smolagents", "livekit"}
# Other people's code can have a package of the same name, so these are told by something only the real one has.
_REAL = {"agents": "RunContextWrapper", "mcp": "ClientSession"}
_THREAD = re.compile(r"^(thread_id|run_id|assistant_id|graph_id|checkpoint\w*|__pregel\w*|langgraph_(?!auth)\w*)$")
_CONFIG = {"callbacks", "configurable", "metadata", "tags", "run_name", "run_id", "recursion_limit", "max_concurrency", "store", "writer"}
F = TypeVar("F", bound=Callable[..., Any])


class NotDoneError(Exception):
    """The tool did not run. The text is written for the model to read. `code` says why; "waiting" is not the end of it."""

    def __init__(self, code: str, call_id: Optional[str] = None, *, at: Optional[int] = None, again: Optional[int] = None, mine: bool = False):
        text = _WAITING_CALL if code == "waiting" and mine else SAYS.get(code, SAYS["unreachable"]).replace("$AT", _when(at))
        super().__init__(text + (f" The same call already ran{_when(again)}, after a person said yes. If they mean that one, say that it is done." if again else ""))
        self.code, self.id = code, call_id


def _when(ms: Optional[int]) -> str:
    return _dt.datetime.fromtimestamp(ms / 1000, _dt.timezone.utc).strftime(" at %Y-%m-%d %H:%M UTC") if ms else ""


def _done_as(a: Mapping[str, Any]) -> str:
    return {"ran": "already_done", "failed": "failed"}.get(str(a.get("state")), "being_done")


class _Unreachable(Exception):
    """Cloud could not be asked. The text is for the developer's log."""

    def __init__(self, problem: str, setup: bool = False, refused: bool = False):
        super().__init__(problem)
        self.setup, self.refused = setup, refused  # refused: Cloud said this key may do nothing


@dataclass
class ApprovedCall:
    """A call that ran after a person said yes."""
    tool: str
    args: dict[str, Any]
    by: Optional[str] = None
    result: Any = None
    error: Optional[BaseException] = None


@dataclass
class _Tool:
    fn: Callable[..., Any]
    amount: Union[str, Callable[..., Any], None] = None
    says: Optional[Callable[..., str]] = None
    reads: bool = False
    wait: Optional[float] = None
    after: Optional[Callable[[ApprovedCall], Any]] = None
    who: Union[str, Callable[..., Any], None] = None
    sig: Optional[inspect.Signature] = field(default=None, repr=False)
    enums: dict[str, type] = field(default_factory=dict, repr=False)  # the arguments whose type is an Enum
    sure: Optional[bool] = None  # block_if_unsure
    unit: Optional[str] = None  # what the amount is counted in
    per: Union[str, Mapping[str, Callable[..., Any]], None] = None  # what the owner may count and block by
    asked_by: Union[str, Callable[..., Any], None] = None  # who asked the agent

    @property
    def counted(self) -> dict[str, Any]:
        u = name_ok(self.unit, 20, "") if self.unit is not None else ""
        return {"unit": u} if u else {}

    @property
    def label(self) -> str:
        p = per_of(self.per)
        return p[0] if p else ""

    @property
    def method(self) -> bool:
        """Belongs to an object, so an approved call can only run where that object still is."""
        return bool(self.sig) and next(iter(self.sig.parameters), "") in ("self", "cls")  # type: ignore[union-attr]

    def split(self, a: tuple, kw: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
        """The call's own arguments by name, and what a framework added."""
        try:
            b = self.sig.bind(*a, **kw) if self.sig else None
        except TypeError:
            b = None
        if b is None:
            return {**{f"value {i + 1}": v for i, v in enumerate(a)}, **kw}, {}
        b.apply_defaults()
        out: dict[str, Any] = {}
        ctx: dict[str, Any] = {}
        for name, v in b.arguments.items():
            kind = self.sig.parameters[name].kind  # type: ignore[union-attr]
            if kind is inspect.Parameter.VAR_KEYWORD:
                out.update(v)
            elif _is_context(name, self.sig.parameters[name], v):  # type: ignore[union-attr]
                ctx[name] = v
            elif not (kind is inspect.Parameter.VAR_POSITIONAL and not v) and name not in ("self", "cls"):
                out[name] = list(v) if kind is inspect.Parameter.VAR_POSITIONAL else v
        return out, ctx


def _typed_context(p: inspect.Parameter) -> bool:
    return p.annotation is not p.empty and bool(_CONTEXT_TYPE.search(p.annotation if isinstance(p.annotation, str) else f"{getattr(p.annotation, '__name__', '')} {p.annotation}"))


def _of_framework(c: type) -> bool:
    root = c.__module__.split(".")[0]
    if root == "google":
        return c.__module__.startswith("google.adk")
    return root in _FRAMEWORKS and (root not in _REAL or hasattr(sys.modules.get(root), _REAL[root]))


def _is_context(name: str, p: inspect.Parameter, v: Any) -> bool:
    """What a framework passes for itself: known by its type, or by its name and where its class comes from."""
    if _typed_context(p):
        return True
    if name not in _CONTEXT:
        return False
    if v is None or (isinstance(v, dict) and ("callbacks" in v or "configurable" in v) and set(v) <= _CONFIG):
        return True
    return any(_of_framework(c) for c in type(v).__mro__)


def _carried(ctx: Mapping[str, Any]) -> list[Any]:
    """What the program itself put into a framework's context, such as who is signed in."""
    out: list[Any] = []

    def add(x: Any) -> None:
        if x is not None and not inspect.isroutine(x) and not (isinstance(x, (str, dict, list, tuple)) and not x):
            out.append(x)

    def config(x: Any) -> None:
        c = x.get("configurable") if isinstance(x, Mapping) else None
        if isinstance(c, Mapping):
            add({k: v for k, v in c.items() if not _THREAD.match(str(k))})
    for v in ctx.values():
        config(v)
        if isinstance(v, Mapping):
            add(v.get("context"))
            continue
        for path in ("deps", "context", "user_id", "client_id", "session_id", "session.user_id", "config"):
            x = v
            try:  # some of these can only be read while a request is open
                for k in path.split("."):
                    x = getattr(x, k, None)
            except Exception:
                continue
            config(x) if path == "config" else add(x)
    return out


_marks: dict[int, tuple[Any, str]] = {}


def _mark_of(x: Any) -> str:
    """One mark for one object, as long as it lives."""
    k, had = id(x), _marks.get(id(x))
    if had and had[0]() is x:
        return had[1]
    m = _new_id()
    try:
        _marks[k] = (weakref.ref(x, lambda r: _marks.pop(k, None) if _marks.get(k, (None,))[0] is r else None), m)
    except TypeError:  # it can't be followed, so each call stands alone
        pass
    return m


def _said_by(x: Any) -> str:
    """The same words for the same content, and else one mark for one object."""
    for get in (lambda: x, lambda: {f.name: getattr(x, f.name) for f in dataclasses.fields(x)}, lambda: x.model_dump()):
        try:
            p = plain({"x": get()})
        except Exception:
            continue
        if p is not None:
            return json.dumps(p, sort_keys=True)
    return _mark_of(x)


def _enums_of(fn: Callable[..., Any]) -> dict[str, type]:
    try:
        hints = typing.get_type_hints(fn)
    except Exception:  # a name that is only there for a type checker
        hints = getattr(fn, "__annotations__", {})
    out: dict[str, type] = {}
    for name, h in hints.items():
        kinds = [x for x in (typing.get_args(h) or (h,)) if isinstance(x, type) and issubclass(x, enum.Enum)]
        if len(kinds) == 1:
            out[name] = kinds[0]
    return out


_loading = False  # tests set it, to stand for the top of a file
_SERVING = re.compile(r"[/\\](asyncio|concurrent|http|site-packages|dist-packages)[/\\]|[/\\](threading|socketserver|selectors)\.py$")


def _at_top() -> bool:
    """Whether a file of the program is being loaded now. Later on, a visitor may be served."""
    if _loading:
        return True
    f, own = sys._getframe(1), os.path.dirname(__file__)
    while f is not None:
        file = f.f_code.co_filename
        if file.startswith("<frozen importlib") or f.f_code.co_name == "<module>":
            return True
        if not file.startswith(own) and _SERVING.search(file):
            return False
        f = f.f_back  # type: ignore[assignment]
    return False


@dataclass
class _Job:
    """One call of a tool."""
    id: str
    name: str
    t: _Tool
    args: dict[str, Any]  # a copy when they are plain data, so nothing changes them while a person decides
    data: Optional[dict[str, Any]]
    run: Callable[[], Any]
    late: Callable[[], Any]  # the same, with the arguments as they were when it was asked
    who: Optional[str] = None
    mark: Optional[str] = None  # the one function, object or signed in user this call belongs to: never joined with another's
    stays: bool = False  # only the program that asked can run it
    mine: bool = False  # made with `call`: no other program holds its function
    amount: Optional[float] = None
    per: Optional[str] = None  # who or what it is for
    may: Optional[dict[str, Any]] = None  # an async call that may run now
    asked: Optional[str] = None  # who asked the agent, for its own record only
    gone: bool = False  # the one who made the async call left while it waited


def _streams(x: Any) -> bool:
    return inspect.isgenerator(x) or inspect.isasyncgen(x)


def _frozen(x: Any) -> Any:
    return copy.deepcopy(x) if plain({"x": x}) is not None else x


@dataclass(frozen=True)
class _Ready:
    name: str
    api_key: str = field(repr=False)
    identity: Identity = field(repr=False)
    keys: SealKeys = field(repr=False)


def _new_id() -> str:
    return secrets.token_urlsafe(18)


class Connection:
    def __init__(self, key: Optional[str] = None, *, name: Optional[str] = None, api_url: Optional[str] = None, wake: Optional[str] = None, place: Optional[str] = None,
                 wait: float = 0, after: Optional[Callable[[ApprovedCall], Any]] = None, save: Optional[Callable[[dict[str, Any]], Any]] = None,
                 receipts: bool = True, redactable: bool = False, block_if_unsure: bool = False, asked_by: Union[str, Callable[[], Any], None] = None, env: Optional[Mapping[str, str]] = None,
                 post: Optional[Callable[..., tuple[int, bytes]]] = None):
        """key: the secret from the dashboard. Default: VERNOT_KEY.
        name: the agent's name, for a key that holds none.
        wake: where this program answers wake(), such as "/api/vernot" or a full https address. Then an approved call runs right after the yes.
        place: what the dashboard calls the host this runs on, such as "Lovable". For a host it can't recognize by itself.
        wait: seconds a call waits for a person before it returns. Default 0: the agent says it is waiting, and the call runs after the yes.
        after: called when a call ran after a person's yes. Tell your customer here.
        save: keeps each signed record, such as in your database. Default: the trails folder, where there is a disk to keep.
        asked_by: which person or program asked the agent, such as the signed in user's email, or a function that returns it when
        a call is made. It is signed into your own record beside each call, and is not sent to VERNOT. It is what your program says, so take it from
        your own sign in.
        receipts: signed receipts of each call.
        redactable: keeps what goes into and comes out of each tool beside the signed record instead of inside it, so it can
            be taken out later and the rest still checks out (redact_trail). For personal details. Only records made from then on.
        block_if_unsure: for every tool, unless it says otherwise. See tool()."""
        self._env: Mapping[str, str] = os.environ if env is None else env
        self.place: Place = place_of(self._env, place)
        self._o_key, self._o_name, self._wake, self._wait, self._after, self._save, self._receipts = key, name, wake, wait, after, save, receipts
        self._redactable = redactable
        self._keeps = False  # receipts that were not sent outlive this program
        self._sure, self._asked_by = block_if_unsure, asked_by
        self._api = (api_url or self._env.get("VERNOT_API_URL") or API).rstrip("/")
        self._post_fn = post or _default_post
        self._tools: dict[str, _Tool] = {}
        self._lock = threading.RLock()
        self._run_lock = threading.Lock()
        self._ready_: Optional[_Ready] = None
        self._trail: Optional[Trail] = None
        self._stamper: Optional[Stamper] = None
        # An approved call that an earlier run of this program asked for gets a small record of its own, which the report joins to the request.
        self._late: dict[str, Trail] = {}
        self._lines = False  # an owner keeps readable lines: Cloud says so in each answer
        self._told: Any = None  # the list of tools Cloud has
        self._free: dict[str, float] = {}  # tools with no rule on them, and when Cloud said so
        self._many: set[str] = set()  # names under which more than one function was wrapped, with no word on who each is for
        self._for: dict[tuple[str, str], _Tool] = {}  # the newest function for each tool and person
        self._held: dict[str, _Job] = {}  # calls of this process that wait
        self._takes: dict[str, dict[str, Any]] = {}  # yeses this program set out to run, until Cloud's answer is here
        self._lost: dict[str, tuple[str, float]] = {}  # calls whose answer never came, by fingerprint: the same call asks again under the same id, so nothing counts twice
        self._shut: set[str] = set()  # tools that Cloud last said may not run at all, or "*" for a stopped agent
        self._seen: set[str] = set()  # tools that got who is signed in from a framework
        self._runner = 0  # the thread that runs approved calls now
        self._loop: Optional[asyncio.AbstractEventLoop] = None  # where the agent's async tools run
        self._watching = False
        self._watch_until = 0.0
        self._said: set[str] = set()
        self._noted: dict[str, float] = {}
        self._pool_: Optional[ThreadPoolExecutor] = None
        self._jobs: list[Future] = []

    # ─── what your program uses ───────────────────────────────────────────

    def tool(self, fn: Optional[F] = None, *, name: Optional[str] = None, amount: Union[str, Callable[..., Any], None] = None,
             says: Optional[Callable[..., str]] = None, reads: bool = False, wait: Optional[float] = None,
             after: Optional[Callable[[ApprovedCall], Any]] = None, who: Union[str, Callable[..., Any], None] = None,
             block_if_unsure: Optional[bool] = None, unit: Optional[str] = None,
             per: Union[str, Mapping[str, Callable[..., Any]], None] = None, asked_by: Union[str, Callable[..., Any], None] = None) -> Any:
        """Wraps one tool, as a decorator or as vernot.tool(fn, amount="amount"). Put it under a framework's own decorator,
        next to the function. The tool keeps its name, arguments and description. When it may not run, it returns a sentence
        for the model instead of the result; use `call` in code that should get an error.

        amount: the argument that holds the amount, or a function that gets the arguments and returns it.
        unit: what the amount is counted in, such as "dollars", up to 20 characters. The dashboard shows it after the number.
        per: what the owner may count and block by: the argument that names the customer, shop or account, such as "customer_id".
        Then the dashboard offers "at most 100 dollars a day for each customer" and "never for these". Somewhere deeper in the
        arguments? Give it a name and a function: per={"customer": lambda a: a["order"]["customer"]}.
        says: gets the arguments and returns one line a person reads before saying yes. Leave out passwords and card numbers.
        Both take the arguments they name, or all of them as one dictionary.
        reads: the tool only reads, so it goes on when Cloud can't be reached.
        block_if_unsure: for a risky tool, such as a payment: it never runs unless Cloud allowed this very call. Without it, a
        tool with no rule goes on for up to 10 minutes while Cloud can't be reached.
        who: who the call is for, such as the signed in user's id, or a function that takes the arguments it names, a framework's
        context too, and returns it. For a tool that knows its visitor some other way than by its arguments: a person sees it,
        and a yes for one never runs for another.
        asked_by: which person or program asked for this call, in place of the one for the whole agent: see Connection. The function
        takes the arguments it names, a framework's context too."""
        if fn is None:
            return lambda f: self.tool(f, name=name, amount=amount, says=says, reads=reads, wait=wait, after=after, who=who, block_if_unsure=block_if_unsure, unit=unit, per=per, asked_by=asked_by)
        try:
            sig: Optional[inspect.Signature] = inspect.signature(fn)
        except (TypeError, ValueError):
            sig = None
        n, t = name_ok(name or getattr(fn, "__name__", "tool"), 100), _Tool(fn, amount, says, reads, wait, after, who if who is None or callable(who) else str(who), sig, _enums_of(fn), block_if_unsure, unit, per, asked_by)
        self._add(n, t)

        def job(a: tuple, kw: dict[str, Any]) -> _Job:
            args, ctx = t.split(a, kw)
            a2, kw2 = tuple(_frozen(x) for x in a), {k: _frozen(v) for k, v in kw.items()}
            return self._job(n, t, args, lambda: fn(*a, **kw), lambda: fn(*a2, **kw2), ctx, on=(a[0] if a else next(iter(kw.values()), None)) if t.method else None)

        if inspect.isasyncgenfunction(fn):
            @functools.wraps(fn)
            async def agwrapped(*a: Any, **kw: Any) -> Any:
                try:
                    out = await self._ago(job(a, kw))
                except NotDoneError as e:
                    out = str(e)
                if not _streams(out):
                    yield out
                    return
                async for x in out:
                    yield x
            return agwrapped
        if inspect.isgeneratorfunction(fn):
            @functools.wraps(fn)
            def gwrapped(*a: Any, **kw: Any) -> Any:
                try:
                    out = self._go(job(a, kw))
                except NotDoneError as e:
                    out = str(e)
                if _streams(out):
                    yield from out
                else:
                    yield out
            return gwrapped
        if inspect.iscoroutinefunction(fn):
            @functools.wraps(fn)
            async def awrapped(*a: Any, **kw: Any) -> Any:
                try:
                    return await self._ago(job(a, kw))
                except NotDoneError as e:
                    return str(e)
            return awrapped

        @functools.wraps(fn)
        def wrapped(*a: Any, **kw: Any) -> Any:
            try:
                return self._go(job(a, kw))
            except NotDoneError as e:
                return str(e)
        return wrapped

    def _add(self, n: str, t: _Tool) -> None:
        def of(f: Any) -> tuple[Any, int]:
            return getattr(f, "__func__", f), id(getattr(f, "__self__", None))
        with self._lock:
            if isinstance(t.who, str):
                self._for.pop((n, t.who), None)
                self._for[(n, t.who)] = t
                if len(self._for) > 1000:
                    del self._for[next(iter(self._for))]
            elif t.who is None and self.place.visits and not _at_top():
                self._many.add(n)
                self._warn(f"{n} is made while a visitor is served, so it may hold who that is. After a yes it can only run while that visitor's request is open. Make it once, at the top of a file, or say who it is for: who=user_id.")
            elif n in self._tools and of(self._tools[n].fn) != of(t.fn):
                self._many.add(n)
                self._warn(f"{n} is made more than once. If those are two tools, give each its own name. If your code makes it for each visitor, a yes can only run it while that visitor's request is open. Make each tool once, or say who it is for: who=user_id.")
            self._tools[n] = t

    def _job(self, name: str, t: _Tool, args: dict[str, Any], run: Callable[[], Any], late: Callable[[], Any], ctx: Mapping[str, Any] = {}, on: Any = None, mine: bool = False) -> _Job:
        """`ctx`: what a framework passed along. `on`: the object whose method this is."""
        data, who, user = plain(args, t.enums), self._who(name, t, args, ctx), _carried(ctx)
        if user:
            self._seen.add(name)
        marks = [] if on is None else [_mark_of(on)]
        if who is None:
            marks += ([_mark_of(t.fn)] if name in self._many and not mine else []) + [_said_by(x) for x in user]
        shown = args if data is None else unplain(data, t.enums)
        return _Job(_new_id(), name, t, shown, data, run, late, who, "\n".join(marks) or None, data is None or mine or bool(marks or user), mine, self._amount(name, t, shown), per=self._per(name, t, shown), asked=self._asked(name, t, args, ctx))

    def _asked(self, name: str, t: _Tool, args: Mapping[str, Any], ctx: Mapping[str, Any]) -> Optional[str]:
        try:
            x = _with(t.asked_by, {**args, **ctx}) if callable(t.asked_by) else t.asked_by
            if x is None:
                x = self._asked_by() if callable(self._asked_by) else self._asked_by
            return None if x is None else clean_summary(str(x))
        except Exception as e:
            self._warn(f'"asked_by" of {name} failed ({e}), so its record does not say who asked.')
            return None

    def _who(self, name: str, t: _Tool, args: Mapping[str, Any], ctx: Mapping[str, Any] = {}) -> Optional[str]:
        if not callable(t.who):
            return t.who
        try:
            w = _with(t.who, {**args, **ctx})
            if w is not None and w != "":
                return str(w)
        except Exception:
            pass
        self._warn(f'"who" of {name} gave nothing, so after a yes it can only run in the program that asked.')
        return None

    def call(self, name: str, arguments: Mapping[str, Any], fn: Callable[[], Any], *, amount: Union[str, Callable[..., Any], None] = None,
             says: Optional[Callable[..., str]] = None, reads: bool = False, wait: Optional[float] = None, who: Union[str, Callable[..., Any], None] = None,
             block_if_unsure: Optional[bool] = None, unit: Optional[str] = None,
             per: Union[str, Mapping[str, Callable[..., Any]], None] = None, asked_by: Union[str, Callable[..., Any], None] = None) -> Any:
        """Runs one action of your own code under the rules. Raises NotDoneError when it may not run. The arguments have to say
        everything that matters: a yes also counts when the same call is made again, such as by a script that starts anew."""
        return self._go(self._job(name_ok(name, 100), _Tool(fn, amount, says, reads, wait, who=who, sure=block_if_unsure, unit=unit, per=per, asked_by=asked_by), dict(arguments), fn, fn, mine=True))

    def wake(self) -> dict[str, Any]:
        """For a web route, such as `@app.post("/api/vernot")`. Cloud calls it when a person says yes, and the approved calls
        run. Anyone may call it: it can only run what a person already approved. Says what is missing when it is not connected."""
        try:
            self._set_up()
        except _Unreachable as e:
            return {"ran": 0, "problem": str(e)}
        return {"ran": self.run_approved()}

    async def awake(self) -> dict[str, Any]:
        """`wake` for an async route: `return await vernot.awake()`."""
        return await asyncio.to_thread(self.wake)

    def check(self) -> dict[str, Any]:
        """Says hello to Cloud, so the agent and its tools show up in the dashboard. Never raises."""
        base = {"place": self.place.label, "tools": list(self._tools)}
        try:
            r, tools = self._set_up(), self._list()
            self._wake_url()
            self._post({"op": "hello", "tools": tools})
            self._told = tools
            return {"ok": True, "agent": r.name, **base}
        except _Unreachable as e:
            return {"ok": False, **base, "problem": str(e)}

    def run_approved(self) -> int:
        """Runs what a person approved since. Returns how many ran. Never raises."""
        if self._runner == threading.get_ident():  # an approved call asked for this
            return 0
        try:
            asyncio.get_running_loop()
            here = True
        except RuntimeError:
            here = False
        # The run that goes on now may need this very event loop, so it is never waited for from there.
        if not self._run_lock.acquire(blocking=not here):
            self._warn("wake() was called in an async route while an approved call runs. Use: return await vernot.awake()")
            return 0
        try:
            self._runner = threading.get_ident()
            return self._run_ready()
        except Exception as e:
            self._report(e)
            return 0
        finally:
            self._runner = 0
            self._run_lock.release()

    def flush(self, timeout: float = 8.0) -> None:
        """Waits for the receipts, and for word on how each call went, on their way. A normal exit does this too. Where there is
        a disk to keep, a receipt that could not be sent waits in trails/unsent, and the next run sends it."""
        end = time.monotonic() + timeout
        while (jobs := [j for j in list(self._jobs) if not j.done()]) and time.monotonic() < end:
            wait_for(jobs, end - time.monotonic())
        if self._trail:
            for t in (self._trail, *list(self._late.values())):
                try:
                    t.flush(max(0.1, end - time.monotonic()))
                except Exception as e:
                    self._report(e)
        if self._stamper:
            # What an earlier run left goes along. Never longer than asked for, also when Cloud does not answer.
            send = threading.Thread(target=self._send_left, daemon=True)
            send.start()
            send.join(max(0.1, end - time.monotonic()))
            left = len(self._stamper.pending())
            if left:
                self._warn(f"{left} {'receipt is' if left == 1 else 'receipts are'} not sent yet. " + (
                    "They wait in trails/unsent, and the next run sends them." if self._keeps else "They are kept in memory, so they are lost if this program ends now."))

    def _send_left(self) -> None:
        try:
            self._stamper.flush()
        except Exception as e:
            self._report(e)

    # ─── one call ─────────────────────────────────────────────────────────

    def _go(self, j: _Job) -> Any:
        may = self._may(j)
        return self._run(j, may, j.late if may.get("by") else j.run)

    def _run(self, j: _Job, may: dict[str, Any], run: Callable[[], Any]) -> Any:
        key = self._begin(j, may)
        try:
            out = run()
        except BaseException as e:
            self._end(j, may, key, False, str(e) or type(e).__name__)
            raise
        if _streams(out):
            return self._through(j, may, key, out) if inspect.isgenerator(out) else self._athrough(j, may, key, out)
        if not inspect.isawaitable(out):
            self._end(j, may, key, True, out)
            return out

        async def finish() -> Any:
            try:
                got = await out
            except BaseException as e:
                self._end(j, may, key, False, str(e) or type(e).__name__, quick=True)
                raise
            await asyncio.to_thread(self._end, j, may, key, True, got)
            return got
        return finish()

    async def _ago(self, j: _Job) -> Any:
        self._loop = asyncio.get_running_loop()

        def first() -> tuple[dict[str, Any], Optional[object]]:
            may = self._may(j)
            with self._lock:
                j.may, gone = may, j.gone
            if gone:
                self._give_back(j, may)
            return may, None if gone else self._begin(j, may)
        try:
            may, key = await asyncio.to_thread(first)
        except asyncio.CancelledError:  # the thread goes on, so whoever comes second gives the yes back
            with self._lock:
                j.gone, got = True, j.may
            if got is not None:
                self._give_back(j, got)
            raise
        try:
            out = (j.late if may.get("by") else j.run)()
            if inspect.isasyncgen(out):
                return self._athrough(j, may, key, out)
            out = await out
        except BaseException as e:
            self._end(j, may, key, False, str(e) or type(e).__name__, quick=True)
            raise
        await asyncio.to_thread(self._end, j, may, key, True, out)
        return out

    def _give_back(self, j: _Job, may: dict[str, Any]) -> None:
        """The one who made this call left just as it may run. After a person's yes it still does. Else it never ran."""
        if not may.get("by"):
            self._end(j, may, None, False, "left before it ran", quick=True)
            return
        with self._lock:
            self._held[may["id"]] = j
            self._takes[may["id"]] = {"id": may["id"], "tool": j.name, "box": None, "token": may["token"]}
        self._watch(time.time() + 86_400)

    def _through(self, j: _Job, may: dict[str, Any], key: Optional[object], out: Any) -> Any:
        """Passes a stream on. It is over when it was read to its end, or left."""
        last, ok = None, True
        try:
            for x in out:
                last = x
                yield x
        except GeneratorExit:
            raise
        except BaseException as e:
            last, ok = str(e) or type(e).__name__, False
            raise
        finally:
            self._end(j, may, key, ok, last)

    async def _athrough(self, j: _Job, may: dict[str, Any], key: Optional[object], out: Any) -> Any:
        last, ok = None, True
        try:
            async for x in out:
                last = x
                yield x
        except GeneratorExit:
            raise
        except BaseException as e:
            last, ok = str(e) or type(e).__name__, False
            raise
        finally:
            self._end(j, may, key, ok, last, quick=True)

    def _may(self, j: _Job) -> dict[str, Any]:
        """{"id", "by", "token"} when the call may run now. Raises NotDoneError."""
        try:
            r = self._ask(j)
        except _Unreachable as e:
            self._report(e)
            known, shut = self._free.get(j.name), bool(self._shut & {"*", j.name})
            sure = self._sure if j.t.sure is None else j.t.sure
            if not sure and ((j.t.reads and not e.refused and not shut) or (not e.setup and known is not None and time.monotonic() - known < _FREE_FOR_S)):
                if e.setup:
                    self._unsigned(j, True)
                return {}
            if e.setup:
                self._unsigned(j, False)
                raise NotDoneError("not_set_up") from None
            no = NotDoneError("unreachable")
            no.__suppress_context__ = True
            # Signed here and now. Its receipts go out once Cloud answers.
            self._refuse(j, no)
        # On a host that sleeps, this visit may be the only chance to run them.
        # One that is running now may be what made this call, so it isn't waited for.
        if (r.get("ready") or self._takes) and not self._run_lock.locked():
            self._later(self.run_approved, most=10.0)
        a = r["answer"]
        if a["do"] == "go":
            return {"id": r.get("id") or j.id, "by": r.get("by"), "token": j.id}
        if a["do"] == "done":
            self._refuse(j, NotDoneError(_done_as(a), j.id, at=a.get("at")))
        if a["do"] == "wait":
            wid = a["id"]
            with self._lock:
                self._held[wid] = j
            got, token = self._wait_for(wid, j, self._wait if j.t.wait is None else j.t.wait)
            if got:
                b = got["answer"]
                with self._lock:
                    self._held.pop(wid, None)
                if b["do"] == "go":
                    return {"id": wid, "by": got.get("by"), "token": token}
                self._refuse(j, NotDoneError(_done_as(b) if b["do"] == "done" else b.get("why") or "said_no", wid, at=b.get("at")), tell=None if b["do"] == "done" else wid,
                             meta={"denied_by": got["by"]} if b["do"] == "no" and got.get("by") else None)
            self._watch(a["until"] / 1000)
            # The id is signed too, so a report can join this request to its run.
            self._refuse(j, NotDoneError("waiting", wid, again=a.get("again"), mine=j.mine), meta={"approval_asked": wid})
        self._refuse(j, NotDoneError(a.get("why") or "unreachable", j.id, again=a.get("again")), tell=j.id)
        raise AssertionError  # _refuse always raises

    def _ask(self, j: _Job) -> dict[str, Any]:
        keys, who, tools = self._set_up().keys, j.who, self._list()
        fp = fingerprint(keys.mac, j.name, j.data, j.id, who, j.mark)
        with self._lock:
            was = self._lost.pop(fp, None)
        if was and time.monotonic() - was[1] < _FREE_FOR_S:
            j.id = was[0]
        named = who is not None or j.mark is not None or (j.name in self._seen and j.name not in self._many)
        body: dict[str, Any] = {"op": "call", "id": j.id, "tool": j.name, "fp": fp,
                                **({} if j.amount is None else {"amount": j.amount}), **({} if j.per is None else {"per": j.per}), **({**j.t.counted, **({"by": j.t.label} if j.t.label else {}), **({} if not j.t.reads and j.name in self._tools else {"reads": bool(j.t.reads)})} if j.mine else {}), **({"who": True} if named else {}), **({} if self._told == tools else {"tools": tools})}
        try:
            r = self._post(body)
        except _Unreachable:
            with self._lock:
                if len(self._lost) < 200:
                    self._lost[fp] = (j.id, time.monotonic())
            raise
        self._told = tools
        why = r["answer"].get("why")
        self._shut -= {"*", j.name}
        if why in ("stopped", "never"):
            self._shut.add("*" if why == "stopped" else j.name)
        if why == "stopped":
            self._free.clear()
        elif r["answer"]["do"] == "go" and r.get("ruled") is False:
            self._free[j.name] = time.monotonic()
        else:
            self._free.pop(j.name, None)
        if r["answer"]["do"] != "words":
            return r
        box = "" if j.stays or j.data is None else seal(keys.box, j.id, j.name, j.data, who, j.asked)
        wake, fits = self._wake_url(), len(box) <= 100_000
        if j.data is None and not j.mine:
            self._warn(f"{j.name} gets something that is not plain data, so after a yes it can only run in the program that asked.")
        if not fits:
            self._warn(f"a call to {j.name} is too long to keep, so after a yes it can only run in the program that asked. Give the tool an id or a link in place of the whole text.")
        if j.name in self._seen and who is None:
            self._warn(f"{j.name} can see who is signed in, and the person who says yes can't. After a yes it can only run in the program that asked. Give the tool what it needs in its arguments, or say who it is for: who=lambda ctx: ...")
        return self._post({**body, "words": words_of(j.args, self._title(j.name, j.t, j.args), who), **({"box": box} if box and fits else {}), **({"wake": wake} if wake else {})})

    def _begin(self, j: _Job, may: dict[str, Any]) -> Optional[object]:
        key = _Begun()
        meta = {**_asked_in(j), **({"approved_by": may["by"], "approval": may["id"]} if may.get("by") else {})}
        key.rec = self._record(lambda x: x.call(key, j.name, _record_args(j), meta), may["id"] if may.get("late") else None)
        return key if key.rec is not None else None

    def _digests(self, asked: Any, done: Any) -> dict[str, list[str]]:
        """What the receipts of a call will attest, so the dashboard can find them."""
        if not isinstance(asked, dict) or not isinstance(done, dict) or self._stamper is None:
            return {}
        try:
            pk = self._set_up().identity.public_key
            return {"receipts": [stamp_digest(from_envelope(r["envelope"]), self._stamper.blind, pk) for r in (asked, done)]}
        except Exception:
            return {}

    def _end(self, j: _Job, may: dict[str, Any], key: Optional[object], ok: bool, out: Any, quick: bool = False) -> None:
        line, cid = self._line(j) if self._lines else None, may.get("id")

        def finish() -> None:
            own = may["id"] if may.get("late") else None
            end = self._record(lambda x: x.result(key, out, not ok), own) if key is not None else None
            if cid:
                self._try_post({"op": "done", "id": cid, "ok": ok, **({"line": line} if line else {}), **self._digests(getattr(key, "rec", None), end)})
            done = self._late.pop(own, None) if own else None
            if done:
                done.close()
            if self.place.sleeps and self._trail:
                self._trail.flush(_SLEEPY_WAIT_S)
        self._later(finish, most=0 if quick else _SLEEPY_WAIT_S)

    def _refuse(self, j: _Job, e: NotDoneError, tell: Optional[str] = None, meta: Optional[dict[str, str]] = None) -> None:
        """Signs the refusal too, so the record shows what the agent tried. Raises it. `tell`: the call at Cloud that these receipts belong to."""
        self._note(j.name, e.code)
        line = self._line(j) if tell and self._lines else None

        def finish() -> None:
            key = object()
            both = self._record(lambda x: (x.call(key, j.name, _record_args(j), {**_asked_in(j), **(meta or {})}), x.result(key, str(e), True)))
            found = self._digests(*both) if tell and both else {}
            if line or found:
                self._try_post({"op": "done", "id": tell, "ok": False, **({"line": line} if line else {}), **found})
            if self.place.sleeps and self._trail:
                self._trail.flush(_SLEEPY_WAIT_S)
        self._later(finish)
        raise e

    def _wait_for(self, cid: str, j: _Job, seconds: float) -> tuple[Optional[dict[str, Any]], str]:
        end, take, lost = time.monotonic() + seconds, _new_id(), False
        while seconds > 0 and time.monotonic() < end:
            time.sleep(min(2.0, max(0.05, end - time.monotonic())))
            # The same token each time: when an answer gets lost, the next one is the same.
            r = self._try_post({"op": "look", "id": cid, "take": take, "heard": True, "amount": j.amount})
            if r and r["answer"]["do"] != "wait" and r["answer"].get("why") != "stopped":
                return r, take
            lost = not r
        if lost:  # the last answer never came: it may have been a yes, so it is asked again with the same token
            with self._lock:
                self._takes[cid] = {"id": cid, "tool": j.name, "box": None, "token": take}
        return None, take

    def _watch(self, until: float) -> None:
        """While this program lives, it looks for the yes itself. It never keeps the program alive."""
        with self._lock:
            self._watch_until = max(self._watch_until, min(until, time.time() + 86_400))
            if self._watching or self.place.sleeps:
                return
            self._watching = True

        def loop() -> None:
            start = time.monotonic()
            while True:
                with self._lock:
                    if time.time() >= self._watch_until or not (self._held or self._takes):
                        self._watching = False
                        return
                time.sleep(4.0 if time.monotonic() - start < 900 else 60.0)
                try:
                    if any(c.get("box") or c["id"] in self._held or c["id"] in self._takes for c in self._todo()):
                        # Python ends this thread in the middle of its work, and lets the pool finish. So the call runs there.
                        job = self._submit(self.run_approved)
                        if job is None:
                            return
                        job.result()
                except _Unreachable as e:
                    self._report(e)
                except BaseException as e:
                    self._report(e)
        threading.Thread(target=loop, name="vernot-watch", daemon=True).start()

    def _todo(self) -> list[dict[str, Any]]:
        """Approved calls that nobody ran yet."""
        with self._lock:
            before = list(self._held)
        r = self._post({"op": "ready"})
        with self._lock:
            todo = [*r["calls"], *(x for x in self._takes.values() if all(c["id"] != x["id"] for c in r["calls"]))]
            for k in before:  # answered with a no, run elsewhere, or out of time
                if k not in r["waiting"] and all(c["id"] != k for c in todo):
                    self._held.pop(k, None)
        return todo

    def _run_ready(self) -> int:
        keys, ran = self._set_up().keys, 0
        for c in self._todo():
            name, held = c["tool"], self._held.get(c["id"])
            if held:
                j = replace(held, amount=self._amount(name, held.t, held.args))
            else:
                found = self._from_box(keys, c)
                if found is None:
                    continue
                j = found
            with self._lock:
                token = self._takes.setdefault(c["id"], {**c, "token": _new_id()})["token"]
            got = self._try_post({"op": "look", "id": c["id"], "take": token, "amount": j.amount})
            if not got:
                continue  # asked again with the same token the next time
            with self._lock:
                self._takes.pop(c["id"], None)
            if got["answer"]["do"] != "go":
                if got["answer"].get("why") == "changed":
                    self._warn(f"{name} was approved, but its amount is another one now, so it did not run.")
                continue
            with self._lock:
                self._held.pop(c["id"], None)
            ran += 1
            done = ApprovedCall(name, j.args, got.get("by"))
            try:
                out = self._run(j, {"id": c["id"], "by": got.get("by"), "late": not held}, j.late)
                if inspect.isgenerator(out):
                    for done.result in out:
                        pass
                elif inspect.isasyncgen(out):
                    done.result = self._drive(_last(out))
                else:
                    done.result = self._drive(out) if inspect.isawaitable(out) else out
            except (Exception, SystemExit, GeneratorExit, asyncio.CancelledError) as e:  # a tool that ends its program ends only itself here
                done.error = e
                self._warn(f"{name} was approved but failed: {e or type(e).__name__}")
            after = j.t.after or self._after
            if after:
                try:
                    out = after(done)
                    if inspect.isawaitable(out):
                        self._drive(out)
                except Exception as e:
                    self._warn(f'"after" failed for {name}: {e}')
        return ran

    def _from_box(self, keys: SealKeys, c: dict[str, Any]) -> Optional[_Job]:
        """A call that another program of this agent asked for."""
        name = c["tool"]
        if not c["box"]:
            self._warn(f"a person approved {name}, but only the program that asked can run it.")
            return None
        try:
            sealed, who, asked = open_asked(keys.box, c["id"], name, c["box"])
        except Exception:
            self._warn(f"an approved call to {name} was not made by this agent, so it did not run.")
            return None
        if sealed is None:
            return None
        t = self._tools.get(name)
        if who is None:
            t = None if name in self._many else t
        elif (name, who) in self._for:
            t = self._for[(name, who)]
        elif t is not None and not (callable(t.who) and self._who(name, t, sealed) == who):
            t = None
        if t is None:
            self._warn(f"a person approved {name}, but this program does not hold {'that tool' if who is None else 'it for that person'}, so it did not run here.")
            return None
        tool = t
        try:
            args = unplain(sealed, t.enums)
        except Exception:
            self._warn(f"a person approved {name}, but its arguments don't fit the tool any more, so it did not run.")
            return None
        return _Job(c["id"], name, t, args, sealed, lambda: _call_again(tool, args), lambda: _call_again(tool, args), who, amount=self._amount(name, t, args), asked=asked)

    def _drive(self, aw: Any) -> Any:
        """Runs an async tool to its end: on the agent's own event loop when that runs in another thread, else on a new one."""
        async def main() -> Any:
            return await aw
        try:
            here: Optional[asyncio.AbstractEventLoop] = asyncio.get_running_loop()
        except RuntimeError:
            here = None
        loop = self._loop
        if loop is not None and loop.is_running() and loop is not here:
            return asyncio.run_coroutine_threadsafe(main(), loop).result()
        if here is None:
            return asyncio.run(main())
        with ThreadPoolExecutor(1) as one:
            return one.submit(asyncio.run, main()).result()

    # ─── the rest ─────────────────────────────────────────────────────────

    def _submit(self, fn: Callable[[], Any]) -> Optional[Future]:
        """Work beside the agent. The end of the program waits for it. None: the program is ending."""
        with self._lock:
            try:
                self._pool_ = self._pool_ or ThreadPoolExecutor(4, thread_name_prefix="vernot")
                job = self._pool_.submit(fn)
            except RuntimeError:
                return None
            self._jobs = [j for j in self._jobs if not j.done()] + [job]
            return job

    def _later(self, fn: Callable[[], Any], most: float = _SLEEPY_WAIT_S) -> None:
        """On a host that freezes the program after its answer, waits a moment. Elsewhere the work goes on beside the agent."""
        def safe() -> None:
            try:
                fn()
            except Exception as e:
                self._report(e)
        job = self._submit(safe)
        if job is None:
            safe()
        elif self.place.sleeps and most:
            wait_for([job], most)

    def _set_up(self) -> _Ready:
        with self._lock:
            if self._ready_:
                return self._ready_
            raw = (self._o_key or self._env.get("VERNOT_KEY") or "").strip()
            where = f"in {self.place.label}'s settings" if self.place.hosted else "in your .env file"
            s = parse_secret(raw) if raw else self._from_setup() or self._from_file()
            if s is None:
                part = "VERNOT_KEY holds an API key, and that is only a part of it" if re.match(r"^\W*vn_(live|test)_[^.]*$", raw) else "VERNOT_KEY is not a whole key"
                raise _Unreachable(f"{part}. {_NEW_KEY}, and set the whole line it gives you {where}." if raw
                                   else f"VERNOT_KEY is not set here. Set it {where}. Don't have it any more? {_NEW_KEY}.", True)
            name = s.name or self._o_name
            if not name:
                raise _Unreachable('This key holds no name. Give one: connect(name="my-agent").', True)
            self._ready_ = _Ready(name_ok(name, 64), s.api_key, create_identity(seed=s.seed), seal_keys(s.seed))
            return self._ready_

    def _from_setup(self) -> Optional[Secret]:
        """The two values the setup command stores."""
        try:
            f = json.loads(self._env.get("VERNOT_AGENT_KEY") or "")
            seed = base64.b64decode(f["seed"].replace("-", "+").replace("_", "/") + "=" * (-len(f["seed"]) % 4))
            api = (self._env.get("VERNOT_AGENT_API_KEY") or self._env.get("VERNOT_API_KEY") or "").strip()
            return Secret(None, api, seed) if f.get("alg") == "ML-DSA-44" and len(seed) == 32 and api else None
        except Exception:
            return None

    def _from_file(self) -> Optional[Secret]:
        """On a person's own computer, the .env file next to the program, when nothing loaded it."""
        for f in () if self.place.hosted else (".env.local", ".env"):
            try:
                with open(f, encoding="utf-8") as h:
                    line = key_in_file(h.read())
            except (OSError, ValueError):
                continue
            if line:
                return parse_secret(line)
        return None

    def _post(self, body: dict[str, Any]) -> dict[str, Any]:
        r, why = self._set_up(), ""
        data = json.dumps({"agent": r.name, "key": r.identity.key_id, "place": self.place.label, **body}).encode()
        for i in range(2):
            if i:
                time.sleep(0.3)
            try:
                status, raw = self._post_fn(f"{self._api}/api/vernot/agent/calls", {"Content-Type": "application/json", "Authorization": f"Bearer {r.api_key}"}, data, _TIMEOUT_S)
            except Exception as e:
                why = f"VERNOT Cloud can't be reached from here ({e})."
                continue
            try:
                b = json.loads(raw)
            except ValueError:
                b = None
            if 200 <= status < 300 and isinstance(b, dict):
                if isinstance(b.get("lines"), bool):
                    self._lines = b["lines"]
                return b
            why = b["message"] if isinstance(b, dict) and isinstance(b.get("message"), str) else f"VERNOT Cloud answered {status}."
            if status in (401, 403):
                raise _Unreachable(f"{why if why[-1:] in ('.', '!', '?') else why + '.'} Check VERNOT_KEY.", True, True)
            if status < 500 and status != 429:
                break
        raise _Unreachable(why)

    def _try_post(self, body: dict[str, Any]) -> Optional[dict[str, Any]]:
        try:
            return self._post(body)
        except _Unreachable:
            return None

    def _record(self, step: Callable[[Trail], Any], own: Optional[str] = None) -> Any:
        """Signs into this program's record. A receipt that fails never stops the agent: the rules already said yes.
        `own`: the approval whose call an earlier run of the program asked for."""
        if not self._receipts:
            return None
        try:
            with self._lock:
                if own:
                    if own not in self._late:
                        self._late[own] = self._new_trail(own)
                    trail = self._late[own]
                elif self._trail is None or len(self._trail.records) > _TRAIL_MAX:
                    old, self._trail = self._trail, self._new_trail()
                    if old:
                        self._later(lambda: (old.seal(), old.close()), most=0)
                if not own:
                    trail = self._trail
            return step(trail) or True
        except _Unreachable:
            return None
        except Exception as e:
            self._warn(f"a call was not recorded ({e}).")
            return None

    def _folder(self) -> bool:
        """Whether this machine keeps its files and there is a trails folder. Git leaves it out."""
        if self._save is not None or self.place.hosted:
            return False
        try:
            if not os.path.isdir("trails"):
                os.makedirs("trails")
                with open("trails/.gitignore", "w", encoding="utf-8") as f:
                    f.write("*\n")
            return True
        except OSError:  # a disk that keeps nothing
            return False

    def _unsigned(self, j: _Job, ran: bool) -> None:
        """Without a key nothing can be signed. What was tried is noted, so there is no silent gap."""
        if not self._receipts or not self._folder():
            return
        try:
            line = json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "tool": j.name, "ran": ran, **({} if self._redactable else {"arguments": _record_args(j)}),
                               **_asked_in(j), "note": "Not signed: this program had no working key."}, default=str, ensure_ascii=False)
            with open(os.open(_NO_KEY_FILE, os.O_CREAT | os.O_WRONLY | os.O_APPEND, 0o600), "a", encoding="utf-8") as f:
                f.write(line + "\n")
            self._warn(f"without a key nothing can be signed. What the agent tried is noted in {_NO_KEY_FILE}.")
        except (OSError, ValueError, TypeError):
            pass

    def _unsent(self, r: _Ready) -> Optional[JsonFileStampStore]:
        """Where receipts wait until they are sent, for one agent in Live or in Test."""
        if not self._folder():
            return None
        try:
            os.makedirs("trails/unsent", mode=0o700, exist_ok=True)
        except OSError:
            return None
        self._keeps = True
        return JsonFileStampStore(os.path.abspath(f"trails/unsent/{'test' if r.api_key.startswith('vn_test_') else 'live'}-{_safe(r.name)}.json"))

    def _new_trail(self, own: Optional[str] = None) -> Trail:
        r = self._set_up()
        if self._stamper is None:
            self._stamper = Stamper(self._api, r.api_key, store=self._unsent(r), signer_public_key=r.identity.public_key, mode="background", on_error=lambda _, why: self._warn(f"a receipt was refused ({why})."))
            # The rules hold every call here, Stop included, though the trail does not ask again.
            stamper = self._stamper
            stamper.note_call = lambda held: Stamper.note_call(stamper, True)  # type: ignore[method-assign]
        path = None
        if self._folder():
            try:
                path = f"trails/{_safe(r.name)}-{time.strftime('%Y-%m-%d')}-{'approved-' if own else ''}{secrets.token_hex(3)}.jsonl"
                with open(path, "a"):
                    pass
            except OSError:  # a disk that keeps nothing
                path = None

        def summary(step: dict[str, Any]) -> Optional[str]:
            t = self._tools.get(step.get("name", "")) if self._lines else None
            a = step.get("arguments")
            if t is None or not isinstance(a, dict):
                return None
            try:
                args = unplain(a, t.enums)
            except Exception:
                return None
            line = self._line(_Job("", step["name"], t, args, None, t.fn, t.fn, amount=self._amount(step["name"], t, args)))
            end = next((w for start, w in _ENDS if str(step.get("output")).startswith(start)), "Failed") if step.get("isError") else "Done"
            return f"{'Asked for' if step['kind'] == 'tool_call' else end}: {line}"
        # Stop was already checked with the rules.
        trail = Trail(Vernot(r.identity, []), path=path, stamper=self._stamper, stop_check=False, redactable=self._redactable, summary=summary, trail_id=late_trail_id(own) if own else None)
        if self._save is not None:
            write, save = trail._write, self._save

            def both(rec: dict[str, Any]) -> None:
                write(rec)
                try:
                    save(rec)
                except Exception as e:
                    self._warn(f"a signed record could not be saved ({e}).")
            trail._write = both  # type: ignore[method-assign]
        return trail

    def _wake_url(self) -> Optional[str]:
        w = self._wake
        if not w:
            return None
        at = w if w.startswith("https://") else self.place.url + w if self.place.url and w.startswith("/") else None
        if at is None and self.place.sleeps:
            self._warn(f"{self.place.label} doesn't say its own address, so nothing can wake this program after a yes. Give the whole one: connect(wake=\"https://your-app.com/api/vernot\").")
        return at

    def _list(self) -> list[dict[str, Any]]:
        if len(self._tools) > 60:
            self._warn("only the first 60 tools are listed in the dashboard. Others show up once they are used.")
        return [{"name": n, "amount": t.amount is not None, **t.counted, **({"per": t.label} if t.label else {}), **({"reads": True} if t.reads else {}), **({"many": True} if n in self._many and not self.place.dev else {})} for n, t in list(self._tools.items())[:60]]

    def _amount(self, name: str, t: _Tool, args: dict[str, Any]) -> Optional[float]:
        if t.amount is None:
            return None
        if callable(t.amount):
            try:
                return read_amount(_with(t.amount, args))
            except Exception as e:
                self._warn(f"the amount of {name} can't be read ({e}).")
                return None
        only = next(iter(args.values())) if len(args) == 1 else None
        for x in (args, only):  # also inside one dictionary of arguments
            if isinstance(x, Mapping) and t.amount in x:
                return read_amount(x[t.amount])
        self._warn(f'{name} has no argument called "{t.amount}", so its amount can\'t be read.')
        return None

    def _per(self, name: str, t: _Tool, args: dict[str, Any]) -> Optional[str]:
        p = per_of(t.per)
        if p is None:
            return None
        try:
            if callable(p[1]):
                got = read_per(_with(p[1], args))
            else:
                only = next(iter(args.values())) if len(args) == 1 else None
                got = next((read_per(x[p[1]]) for x in (args, only) if isinstance(x, Mapping) and p[1] in x), None)
            if got is not None:
                return got
        except Exception:
            pass
        self._warn(f'"per" of {name} gave no name or number, so this call counts with the others that name none.')
        return None

    def _title(self, name: str, t: _Tool, args: dict[str, Any]) -> Optional[str]:
        try:
            return clean_summary(_with(t.says, args)) if t.says else None
        except Exception as e:
            self._warn(f'"says" of {name} failed ({e}).')
            return None

    def _line(self, j: _Job) -> Optional[str]:
        return self._title(j.name, j.t, j.args) or clean_summary(" ".join([j.name, *([] if j.amount is None else [str(j.amount), *j.t.counted.values()])]))

    def _note(self, tool: str, code: str) -> None:
        """One line in the program's own log for a call that did not run, at most once a minute for the same one. Nothing of the call itself."""
        text, now = f"{tool} {_NOTES.get(code, _NOTES['unreachable'])}", time.monotonic()
        if now - self._noted.get(text, -60.0) < 60:
            return
        if len(self._noted) > 200:
            self._noted.clear()
        self._noted[text] = now
        print(f"VERNOT: {text}", file=sys.stderr)

    def _warn(self, text: str) -> None:
        """Each problem once, in the program's own log. Never the key."""
        if text in self._said or len(self._said) > 50:
            return
        self._said.add(text)
        print(f"VERNOT: {text}", file=sys.stderr)

    def _report(self, e: BaseException) -> None:
        self._warn(f"{e}{NOT_UNTIL if e.setup else ''}" if isinstance(e, _Unreachable) else f"something went wrong ({e}).")


class _Begun:
    """One call in the record: its key there, and what was signed when it began."""
    rec: Any = None


_NO_KEY_FILE = "trails/not-signed.log"


def _safe(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]+", "_", name)


def _asked_in(j: _Job) -> dict[str, str]:
    return {"asked_by": j.asked} if j.asked else {}


def _record_args(j: _Job) -> dict[str, Any]:
    return j.args if j.data is None else j.data


def _with(f: Callable[..., Any], args: dict[str, Any]) -> Any:
    """Calls a line or amount function with the arguments it names, or with all of them as one dictionary."""
    try:
        ps = inspect.signature(f).parameters
    except (TypeError, ValueError):
        return f(**args)
    if any(p.kind is p.VAR_KEYWORD for p in ps.values()):
        return f(**args)
    if len(ps) == 1 and next(iter(ps)) not in args:
        return f(args)
    return f(**{k: v for k, v in args.items() if k in ps})


async def _last(out: Any) -> Any:
    last = None
    async for x in out:
        last = x
    return last


def _call_again(t: _Tool, args: dict[str, Any]) -> Any:
    """Calls the tool with arguments that came back from their seal. A framework's own argument has no value here: None."""
    a: list[Any] = []
    kw = dict(args)
    for name, p in (t.sig.parameters if t.sig else {}).items():
        if (name in _CONTEXT or _typed_context(p)) and name not in kw and p.default is p.empty and p.kind is not p.VAR_KEYWORD:
            kw[name] = None
        if p.kind is p.POSITIONAL_ONLY and name in kw:
            a.append(kw.pop(name))
        elif p.kind is p.VAR_POSITIONAL and name in kw:
            a.extend(kw.pop(name))
    return t.fn(*a, **kw)


def connect(key: Optional[str] = None, **options: Any) -> Connection:
    """Connects this program's agent to VERNOT Cloud. Never raises for a missing key: that is said when a tool is used, and by check().
    Options: see Connection."""
    return Connection(key, **options)
