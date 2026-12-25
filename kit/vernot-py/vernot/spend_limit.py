# SPDX-License-Identifier: Apache-2.0
"""A spending limit for one agent on one machine. A call over the limit is refused before the tool runs.

    from vernot import SpendLimit

    limit = SpendLimit(name="shopper", tools={"buy": "price"}, per_call=50, per_day=100)

    @limit.tool
    def buy(item: str, price: float) -> str: ...      # checks, then runs your function

    trail = Trail(v, path="trail.jsonl", limit=limit)  # or: every wrapper that takes a trail checks it

Use one of the two for a tool, or it is counted twice. `tools` names the argument that holds the amount. Days and
months are UTC. What was spent is kept in ~/.vernot/spend (or $VERNOT_HOME/spend), one readable line per call, so a
restart does not reset it; the TypeScript spendLimit reads and writes the same file. An amount is counted before the
tool runs and stays counted if the tool fails, because the money may have gone out.

This runs inside the agent's own process: it stops a model that asks for too much, not an agent that can edit its own
code or files.
"""
from __future__ import annotations

import functools
import inspect
import json
import math
import os
import re
import threading
import time
import uuid
import warnings
from decimal import Decimal
from pathlib import Path
from typing import Any, Callable, Mapping, Optional, TypeVar, Union

from .message import iso_ms
from .tool_refused import ToolRefusedError

__all__ = ["SpendLimit", "SpendLimitError"]

F = TypeVar("F", bound=Callable[..., Any])
Amount = Union[str, Callable[[Any], Any]]

_NAME = re.compile(r"[a-z0-9][a-z0-9_.-]{0,63}")
_NUMBER = re.compile(r"[0-9]+(\.[0-9]+)?")
_AT = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z")
_MONEY = ("amount", "price", "total", "cost")
_MAX = 1e9


class SpendLimitError(ToolRefusedError):
    """A call the limit refused. `reason`: over_call, over_day, over_month, amount_unreadable or state_unreadable."""

    def __init__(self, reason: str, tool: str, detail: str):
        super().__init__("spend_limit", detail)
        self.reason, self.tool = reason, tool


def _micros(x: float) -> int:
    """Counted in millionths, as whole numbers, so 0.1 three times is exactly 0.3."""
    return max(1, math.floor(x * 1e6 + 0.5)) if x > 0 else 0


def _amount(x: Any) -> Optional[int]:
    if isinstance(x, str) and _NUMBER.fullmatch(x):
        x = float(x)
    if isinstance(x, bool) or not isinstance(x, (int, float, Decimal)) or math.isnan(x) or not 0 <= x <= _MAX:
        return None
    return _micros(float(x))


def _text(micros: int) -> str:
    return f"{Decimal(micros).scaleb(-6).normalize():f}"


def _own(o: Any, key: str) -> Any:
    if isinstance(o, (list, tuple)):
        return o[int(key)] if re.fullmatch("0|[1-9][0-9]*", key) else None
    return o.get(key) if isinstance(o, Mapping) else getattr(o, "__dict__", {}).get(key)  # an object: a pydantic model, a dataclass


class SpendLimit:
    """See the module's text. memory=True keeps the total in this process only: it starts again at 0 on a restart."""

    def __init__(self, tools: Mapping[str, Amount], *, per_call: Optional[float] = None, per_day: Optional[float] = None,
                 per_month: Optional[float] = None, name: Optional[str] = None, memory: bool = False,
                 now: Callable[[], float] = time.time):
        if not isinstance(tools, Mapping) or not tools:
            raise TypeError('SpendLimit: name the tools that spend, for example tools={"buy": "price"}')
        for t, a in tools.items():
            if not callable(a) and not (isinstance(a, str) and a):
                raise TypeError(f"SpendLimit: tools[{t!r}] must be an argument name or a function")

        def cap(k: str, v: Any) -> Optional[int]:
            if v is None:
                return None
            if isinstance(v, bool) or not isinstance(v, (int, float, Decimal)) or not 0 <= v <= _MAX:
                raise TypeError(f"SpendLimit: {k} must be a number from 0 to {_MAX:.0f}")
            return _micros(float(v))

        self._call, self._day, self._month = cap("per_call", per_call), cap("per_day", per_day), cap("per_month", per_month)
        self._keeps = self._day is not None or self._month is not None
        if self._call is None and not self._keeps:
            raise TypeError("SpendLimit: set per_call, per_day or per_month")
        if name is not None and not _NAME.fullmatch(name):
            raise TypeError("SpendLimit: name takes lowercase letters, digits, - _ and ., up to 64")
        if self._keeps and not name:
            raise TypeError("SpendLimit: per_day and per_month need a name for the running total, for example the agent's name")
        self._tools, self._name, self._now = dict(tools), name, now
        self._mem: Optional[dict[str, str]] = {} if memory else None
        self._lock = threading.RLock()
        self._warned: set[str] = set()

    def covers(self, tool: str) -> Optional[str]:
        """The name in `tools` that limits this tool, if any. An MCP tool, mcp__shop__buy, is also found as buy."""
        if tool in self._tools:
            return tool
        ends = [t for t in self._tools if tool.startswith("mcp__") and tool.endswith("__" + t)]
        return max(ends, key=len) if ends else None

    def check(self, tool: str, arguments: Any) -> Callable[[], None]:
        """Counts the call and returns, or raises SpendLimitError. A tool that is not in `tools` passes. Returns a
        function that takes the amount back: call it only when you know the tool never ran."""
        where = self._tools.get(self.covers(tool) or "")
        if where is None:
            self._warn(tool, arguments)
            return lambda: None
        try:
            raw = where(arguments) if callable(where) else functools.reduce(_own, where.split("."), arguments)
        except Exception:
            raw = None
        amount = _amount(raw)
        if amount is None:
            place = f'in "{where}"' if isinstance(where, str) else "for its amount"
            raise SpendLimitError("amount_unreadable", tool, f"{tool} has no plain number from 0 to {_MAX:.0f} {place}, "
                                                             "so its limit cannot be checked.")
        if self._call is not None and amount > self._call:
            raise SpendLimitError("over_call", tool, f"{tool} for {_text(amount)} is over the limit of {_text(self._call)} for one call.")
        if not self._keeps:
            return lambda: None
        at, uid = self._at(), str(uuid.uuid4())

        def room(before: Optional[str] = None) -> None:
            spent = self._spent(tool, at, before)
            for period, cap, used in (("day", self._day, spent[0]), ("month", self._month, spent[1])):
                if cap is not None and used + amount > cap:
                    raise SpendLimitError(f"over_{period}", tool, f"{tool} for {_text(amount)} is over the limit of {_text(cap)} "
                                                                  f"a {period} (UTC): {_text(used)} is already counted.")

        def undo() -> None:
            with self._lock:
                self._append(tool, at, {"undo": uid})

        with self._lock:
            room()
            self._append(tool, at, {"id": uid, "at": at, "tool": tool, "amount": amount / 1e6})
            try:
                room(uid)  # another process may have added a line since: only what stands before ours counts
            except SpendLimitError:
                undo()
                raise
        left = [undo]
        return lambda: left.pop()() if left else None

    def tool(self, fn: Optional[F] = None, *, name: Optional[str] = None) -> Any:
        """Decorator (or wrapper) that checks the limit, then runs your function. Default values count as arguments."""
        def wrap(f: F) -> F:
            tool_name = name or getattr(f, "__name__", "tool")
            if tool_name not in self._tools:
                raise TypeError(f"SpendLimit: {tool_name} is not in tools")
            sig = inspect.signature(f)

            def check(args: tuple, kwargs: dict) -> None:
                from .tools import _arguments
                named, where = _arguments(sig, args, kwargs, defaults=True), self._tools[tool_name]
                # A function that takes all its arguments as one dict: the amount's name is inside that dict.
                whole = len(args) == 1 and not kwargs and isinstance(args[0], Mapping) and isinstance(where, str)
                self.check(tool_name, args[0] if whole and where.split(".")[0] not in sig.parameters else named)

            if inspect.iscoroutinefunction(f):
                @functools.wraps(f)
                async def arun(*args: Any, **kwargs: Any) -> Any:
                    check(args, kwargs)
                    return await f(*args, **kwargs)
                return arun  # type: ignore[return-value]

            @functools.wraps(f)
            def run(*args: Any, **kwargs: Any) -> Any:
                check(args, kwargs)
                return f(*args, **kwargs)
            return run  # type: ignore[return-value]

        return wrap(fn) if fn is not None else wrap

    def status(self) -> dict[str, dict[str, float]]:
        """What is counted so far today and this month (UTC), for the limits you set."""
        if not self._keeps:
            return {}
        spent = self._spent("status", self._at())
        return {k: {"spent": s / 1e6, "limit": cap / 1e6, "left": max(0, cap - s) / 1e6}
                for k, cap, s in (("day", self._day, spent[0]), ("month", self._month, spent[1])) if cap is not None}

    # ─── the running total ────────────────────────────────────────────────

    def _at(self) -> str:
        return iso_ms(int(self._now() * 1000))

    def _file(self, at: str) -> str:
        return f"{self._name}-{at[:7]}.jsonl"

    def _path(self, at: str) -> Path:
        return Path(os.environ.get("VERNOT_HOME") or Path.home() / ".vernot") / "spend" / self._file(at)

    def _spent(self, tool: str, at: str, before: Optional[str] = None) -> tuple[int, int]:
        """Counted amounts in the day and month of `at`; with `before`, only lines that stand before that entry."""
        def bad(why: Any) -> SpendLimitError:
            place = "memory" if self._mem is not None else self._path(at)
            return SpendLimitError("state_unreadable", tool, f"The running total in {place} cannot be used ({why}). "
                                                             "Fix that file, or delete it to start from 0.")
        try:
            text = self._mem.get(self._file(at), "") if self._mem is not None else self._path(at).read_bytes().decode("utf-8", "replace")
        except FileNotFoundError:
            text = ""
        except (OSError, ValueError) as e:
            raise bad(e) from e
        entries: list[tuple[str, str, int]] = []
        undone: set[str] = set()
        found = before is None
        # Up to the last line break: what follows it is still being written by another process.
        for line in text[:text.rfind("\n") + 1].split("\n"):
            if not line.strip():
                continue
            try:
                entry = json.loads(line)
            except ValueError:
                if line.startswith("{") and not line.rstrip().endswith("}"):
                    continue  # cut short while it was written: that call was refused, so it spent nothing
                raise bad("a line is damaged") from None
            if isinstance(_own(entry, "undo"), str):
                undone.add(entry["undo"])
                continue
            uid, when, raw = _own(entry, "id"), _own(entry, "at"), _own(entry, "amount")
            amount = None if isinstance(raw, str) else _amount(raw)
            if not isinstance(uid, str) or not isinstance(when, str) or not _AT.fullmatch(when) or amount is None:
                raise bad("a line is damaged")
            if uid == before:
                found = True
            elif before is None or not found:
                entries.append((uid, when, amount))
        if not found:
            raise bad("this call could not be saved")
        live = [(when, a) for uid, when, a in entries if uid not in undone]
        return sum(a for when, a in live if when[:10] == at[:10]), sum(a for _, a in live)

    def _append(self, tool: str, at: str, entry: dict[str, Any]) -> None:
        text = json.dumps(entry, separators=(",", ":"), ensure_ascii=False) + "\n"
        if self._mem is not None:
            self._mem[self._file(at)] = self._mem.get(self._file(at), "") + text
            return
        p = self._path(at)
        try:
            p.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            fd = os.open(p, os.O_RDWR | os.O_CREAT | os.O_APPEND | getattr(os, "O_BINARY", 0), 0o600)
            try:
                size = os.lseek(fd, 0, os.SEEK_END)
                if size:
                    os.lseek(fd, size - 1, os.SEEK_SET)
                    if os.read(fd, 1) != b"\n":  # a line cut short stands there: do not join it
                        text = "\n" + text
                left = memoryview(text.encode("utf-8", "backslashreplace"))
                while left:
                    left = left[os.write(fd, left):]
            finally:
                os.close(fd)
        except OSError as e:
            raise SpendLimitError("state_unreadable", tool, f"The running total in {p} cannot be written ({e}).") from e

    def _warn(self, tool: str, arguments: Any) -> None:
        if tool in self._warned or not isinstance(arguments, Mapping):
            return
        field = next((k for k in arguments if str(k).lower() in _MONEY), None)
        if field is not None:
            self._warned.add(tool)
            warnings.warn(f'VERNOT spending limit: {tool} has "{field}" but no limit. If it spends, add it to tools.', stacklevel=3)
