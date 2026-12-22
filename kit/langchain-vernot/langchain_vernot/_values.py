# SPDX-License-Identifier: Apache-2.0
"""What gets signed for a tool's arguments and return value, shared by the middleware and the callback handler."""
from __future__ import annotations

import asyncio
import json
import os
import warnings
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any, Optional

from langchain_core.messages import ToolMessage
from langgraph.errors import GraphBubbleUp, GraphInterrupt
from langgraph.types import Command
from vernot.message import VernotError
from vernot.trail import Trail

MAX_SAFE_INT = 2**53 - 1


def _plain(x: Any) -> Any:
    for attr in ("model_dump", "dict"):
        f = getattr(x, attr, None)
        if callable(f) and not isinstance(x, type):
            try:
                return f()
            except Exception:
                pass
    return str(x)


def _clean(x: Any) -> Any:
    if isinstance(x, str):
        return x.encode("utf-8", "backslashreplace").decode("utf-8")
    if isinstance(x, float) and x.is_integer() and abs(x) > MAX_SAFE_INT:
        return repr(x)
    if isinstance(x, list):
        return [_clean(v) for v in x]
    if isinstance(x, dict):
        return {_clean(k): _clean(v) for k, v in x.items()}
    return x


def signable(x: Any) -> Any:
    """A JSON value for `x` that can always be signed. What signed JSON cannot hold (an integer beyond 2^53-1,
    NaN, a broken character) becomes text, so recording a call never breaks it."""
    try:
        text = json.dumps(x, default=_plain)
        return _clean(json.loads(text, parse_int=lambda s: int(s) if abs(int(s)) <= MAX_SAFE_INT else s, parse_constant=str))
    except Exception:  # circular, too deep, too long, or keys JSON has no form for
        try:
            return _clean(str(x))
        except Exception:
            return f"<unserialisable {type(x).__name__}>"


def output_of(out: Any, call_id: Optional[str] = None) -> tuple[Any, bool]:
    """What to sign for a tool's return value, and whether it was an error."""
    if isinstance(out, ToolMessage):
        return signable(out.content), out.status == "error"
    if not isinstance(out, Command):
        return signable(getattr(out, "content", out)), False
    update = out.update
    if update is None:  # only says where to go next
        return signable(str(out)), False
    msgs = update.get("messages") if isinstance(update, dict) else None
    mine = [m for m in (msgs if isinstance(msgs, (list, tuple)) else []) if isinstance(m, ToolMessage) and call_id in (None, m.tool_call_id)]
    if mine:
        return signable(mine[-1].content), mine[-1].status == "error"
    return signable(update), False


def error_of(error: BaseException) -> tuple[Any, bool]:
    """What to sign for what a tool raised, and whether it was an error. Only what is known: a sync tool on a
    worker thread runs on after its run is cancelled."""
    if isinstance(error, GraphInterrupt):  # interrupt(): the tool waits for a person and runs again on resume
        return "paused: waiting for input", False
    if isinstance(error, GraphBubbleUp):
        return "no answer: the tool passed control back to the graph", False
    if isinstance(error, asyncio.CancelledError):
        return "the run was cancelled; the tool may still have finished", True
    return signable(f"{type(error).__name__}: {signable(error)}"), True


@contextmanager
def answer_kept() -> Iterator[None]:
    """The tool already ran, so a record that cannot be stamped or added must not cost the agent its answer."""
    try:
        yield
    except VernotError as e:
        if e.code == "trail_sealed":
            warnings.warn("VERNOT: a tool finished after the trail was sealed, so its result is not in the trail", RuntimeWarning, stacklevel=2)
        elif e.code != "stamp_failed":  # a refused stamp is on the record itself
            raise


def flush_trail(trail: Trail, timeout: Optional[float] = None) -> None:
    """Waits for the trail, then sends again what an outage left waiting in the stamper's queue. The resend has no
    time limit of its own, so it is left out when you set one."""
    trail.flush(timeout)
    if timeout is None and trail.stamper is not None and trail.stamper.stats()["pending"]:
        trail.stamper.flush(force=True)


def seal_trail(trail: Trail) -> None:
    try:
        with answer_kept():
            trail.seal()
    finally:
        flush_trail(trail)


def check_setup(who: str, trail: Trail, given: Optional[Trail], path: Optional[str], stamper: Any, stamp: str, redactable: bool) -> None:
    """Refuses setups that would fail quietly: options a ready trail ignores, "required" with nothing to wait for,
    and two trails in one file."""
    if given is not None and (path or stamper is not None or stamp != "best_effort" or redactable):
        raise TypeError(f"{who}: with trail=, set path, stamper, stamp and redactable on the Trail itself")
    if trail.stamp_mode == "required" and (trail.stamper is None or trail.stamper.mode != "inline"):
        raise ValueError(f'{who}: stamp="required" needs a Stamper with mode="inline" (the default); '
                         "without one, no call could be stamped before its tool runs")
    if path and os.path.exists(path) and os.path.getsize(path) > 0:
        raise ValueError(f"{who}: {path} already holds a trail. Use a new file for each run, or continue that one with "
                         "trail=Trail.resume(Vernot(me, [public_record(me)]), path)")
