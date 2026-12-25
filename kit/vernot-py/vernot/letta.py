# SPDX-License-Identifier: Apache-2.0
"""VERNOT for Letta: a signed record of what a Letta agent did, from the messages the server sends back.

    from vernot.letta import VernotLetta
    vl = VernotLetta(trail)
    r = vl.record(client.agents.messages.create(agent_id, messages=[...]))
    for ev in vl.stream(client.agents.messages.stream(agent_id, messages=[...])): ...

Letta runs its tools on the Letta server, so by the time a message arrives the tool has already run: record() and
stream() sign what the server reported, and cannot stop it.

Tools your own process runs (client_tools) are different: they are signed before they run, and with
stamp="required" a call that could not be stamped is not run and the agent is told so. run_client_tools signs the
rest of that response too, so call record() on the last one only (record() raises on a refused stamp).

    r = client.agents.messages.create(agent_id, client_tools=specs, messages=[...])
    while r.stop_reason.stop_reason == "requires_approval":
        r = client.agents.messages.create(agent_id, client_tools=specs,
            messages=[{"type": "approval", "approvals": vl.run_client_tools(r, {"refund": refund})}])
    vl.record(r)
"""
from __future__ import annotations

import inspect
import json
from typing import Any, AsyncIterable, AsyncIterator, Callable, Iterable, Iterator, Mapping

from .message import VernotError
from .tool_refused import refusal_text
from .trail import Trail, _signable, error_text, safe_text

__all__ = ["VernotLetta"]


def _args(raw: Any) -> Any:
    try:
        return json.loads(raw) if isinstance(raw, str) and raw else {}
    except ValueError:
        return {"input": raw}


def _calls(m: Any) -> list[Any]:
    """The tool calls of a tool_call or approval_request message. tool_call is the older single field."""
    many = getattr(m, "tool_calls", None)
    if many:
        return list(many) if isinstance(many, (list, tuple)) else [many]
    one = getattr(m, "tool_call", None)
    return [one] if one is not None else []


def _text(content: Any) -> Any:
    if isinstance(content, str) or content is None:
        return content or ""
    parts = [getattr(p, "text", None) for p in content]
    return "".join(parts) if all(isinstance(p, str) for p in parts) else content  # type: ignore[arg-type]


class VernotLetta:
    """Writes Letta messages to a signed trail. One per agent conversation."""

    def __init__(self, trail: Trail):
        if trail.limit is not None:
            raise TypeError("VernotLetta: most Letta tools run on its server, so a limit here could not stop them: wrap the "
                            "client tools you pass to run_client_tools with limit.tool")
        self.trail = trail
        self._called: set[str] = set()
        self._answered: set[str] = set()
        self._said: set[str] = set()
        self._refused: dict[str, VernotError] = {}  # calls whose required stamp failed
        self._ran: dict[str, tuple[str, str]] = {}  # outputs of client tools, to hand back again if a send fails

    # ─── messages from the server ──────────────────────────────────────────

    def record(self, response: Any) -> Any:
        """Signs the tool calls, tool results and answers in a messages.create response. Returns the response."""
        for m in response.messages:
            self._message(m)
        return response

    def stream(self, events: Iterable[Any]) -> Iterator[Any]:
        """Passes a messages.stream through unchanged and signs each message once it is complete.
        A message still arriving when the stream breaks, or when you stop reading, is not signed."""
        parts = _Parts(self)
        for e in events:
            parts.add(e)
            yield e
        parts.flush()

    async def astream(self, events: AsyncIterable[Any]) -> AsyncIterator[Any]:
        parts = _Parts(self)
        async for e in events:
            parts.add(e)
            yield e
        parts.flush()

    def _message(self, m: Any) -> None:
        kind = getattr(m, "message_type", None)
        if kind in ("tool_call_message", "approval_request_message"):
            for c in _calls(m):
                self._call(c.tool_call_id, c.name, _args(c.arguments))
        elif kind == "tool_return_message":
            for r in getattr(m, "tool_returns", None) or [m]:
                self._result(r.tool_call_id, _text(r.tool_return), r.status == "error")
        elif kind == "assistant_message":
            self._say(m.id, _text(m.content))

    def _say(self, mid: Any, text: Any) -> None:
        if mid not in self._said:
            self._said.add(mid)
            self.trail.output(text)

    def _call(self, cid: str, name: str, args: Any, observed: bool = True) -> None:
        if cid not in self._called:
            self._called.add(cid)
            try:
                self.trail.call(cid, name, _signable(args), observed=observed)
            except VernotError as e:
                self._refused[cid] = e
                raise
            except Exception:
                self._called.discard(cid)  # not recorded, so a second try records it and never runs it unsigned
                raise

    def _result(self, cid: str, output: Any, is_error: bool) -> None:
        if cid not in self._answered:
            self._answered.add(cid)
            self.trail.result(cid, output, is_error=is_error)

    # ─── tools this process runs ───────────────────────────────────────────

    def run_client_tools(self, response: Any, functions: Mapping[str, Callable[..., Any]]) -> list[dict[str, Any]]:
        """Runs the client tools the agent is waiting for, each signed before it runs.

        Returns the `approvals` list to send back. A call to a tool that is not in `functions` is answered with
        an error, so check for tools that need a person's approval before calling this. If a result cannot be
        stamped this raises after the tool ran; call it again for the outputs, and no tool runs twice."""
        out = []
        kept, self._ran = self._ran, {}
        for m in response.messages:
            if getattr(m, "message_type", None) != "approval_request_message":
                self._message(m)
        for m in response.messages:
            if getattr(m, "message_type", None) != "approval_request_message":
                continue
            for c in _calls(m):
                cid = c.tool_call_id
                if cid in kept:
                    self._ran[cid] = kept[cid]
                else:
                    if cid in self._answered:
                        continue
                    self._run(c, functions)
                text, status = self._ran[cid]
                out.append({"type": "tool", "tool_call_id": cid, "tool_return": text, "status": status})
        return out

    def _run(self, c: Any, functions: Mapping[str, Callable[..., Any]]) -> None:
        cid, args = c.tool_call_id, _args(c.arguments)
        try:
            self._call(cid, c.name, args, observed=False)
        except VernotError:
            pass
        if cid in self._refused:
            e = self._refused[cid]
            self._ran[cid] = refusal_text(e, f"not run: VERNOT could not stamp this call ({e})"), "error"
            return
        try:
            if c.name not in functions:
                raise LookupError(f"no client tool named {c.name}")
            if inspect.iscoroutinefunction(functions[c.name]):
                raise TypeError(f"{c.name} is async, and run_client_tools runs plain functions")
            res = functions[c.name](**args)
        except Exception as e:
            err = error_text(e)
            self._ran[cid] = err, "error"
            self._result(cid, err, True)
            return
        try:
            text = res if isinstance(res, str) else json.dumps(res, default=str)
        except Exception:  # it has run, so it must never look as if it had not
            text = safe_text(res)
        self._ran[cid] = text, "success"
        self._result(cid, res, False)


class _Parts:
    """Joins the pieces of a token stream: Letta repeats the message id on every piece."""

    def __init__(self, owner: VernotLetta):
        self.owner = owner
        self.id: Any = None
        self.pieces: list[Any] = []

    def add(self, e: Any) -> None:
        if getattr(e, "message_type", None) == "ping":  # a keepalive can land inside a message
            return
        mid = (getattr(e, "message_type", None), getattr(e, "id", None))
        if mid != self.id:
            self.flush()
            self.id = mid
        self.pieces.append(e)

    def flush(self) -> None:
        pieces, self.pieces, self.id = self.pieces, [], None
        if not pieces:
            return
        kind = getattr(pieces[0], "message_type", None)
        if kind == "assistant_message" and len(pieces) > 1:
            self.owner._said.add(pieces[0].id)
            self.owner.trail.output("".join(str(_text(p.content)) for p in pieces))
        elif kind in ("tool_call_message", "approval_request_message") and len(pieces) > 1:
            calls: dict[str, list[str]] = {}
            last = ""
            for c in (c for p in pieces for c in _calls(p)):
                last = c.tool_call_id or last
                got = calls.setdefault(last, ["", ""])
                got[0] = got[0] or c.name or ""
                got[1] += c.arguments or ""
            for cid, (name, raw) in calls.items():
                self.owner._call(cid, name, _args(raw))
        else:
            for p in pieces:
                self.owner._message(p)
