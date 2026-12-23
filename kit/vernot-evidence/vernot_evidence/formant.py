# SPDX-License-Identifier: Apache-2.0
"""Formant adapter: sign what a robot sends to Formant and every command that comes back.

    from formant.sdk.agent.v1 import Client
    client = Client()
    attach(client, rec)
    ...                                       # use the client as before; rec.close() when done

It sits under Formant's own Agent SDK, between the client and the agent on the robot, so callbacks and helper methods
all pass through it. Streams:

    formant/<stream>           each datapoint posted (also those posted in a batch)
    formant/<stream>#file      the contents of a picture or file posted by its path
    formant:refused            a call the agent or Formant refused. The SDK can hide these (throttled, unavailable)
    formant:command            each command received, with a decision naming what had been posted by then
    formant:command-response   what the robot answered
    formant:teleop             each joystick, button or pose message from an operator
    formant:event, :transform, :intervention, :channel-out, :channel-in, :listener

If the command or teleop stream drops, commands may have been sent that never arrived, so the log says it may be
incomplete. Not recorded: settings, health checks, buffer status, teleop heartbeats, and data that another program on
the robot sends to the agent. Generic API calls are recorded without their headers, which can hold a key.
"""
from __future__ import annotations

import os
import threading
from collections.abc import Sequence
from typing import Any, Iterator, Optional, Union

import grpc

from ._tap import McapStore, Tap, _proto
from .core import EvidenceRecorder

__all__ = ["attach"]

UNRECORDED = {"GetStreamsConfiguration", "GetApplicationConfiguration", "GetConfigBlobData", "GetAgentConfiguration", "GetBufferMetadata",
              "Health", "GetTeleopInfo", "GetTeleopHeartbeatStream", "GetCommandRequest", "GetCommandRequestStream",
              "GetTeleopControlDataStream", "GetTelemetryListenerStream", "GetCustomDataChannelMessageStream"}
OUT = {"CreateEvent": "formant:event", "PostTransformFrame": "formant:transform", "SetBaseFrameID": "formant:transform",
       "ClearTransformTree": "formant:transform", "CreateInterventionRequest": "formant:intervention",
       "SendCommandResponse": "formant:command-response", "SendOnCustomDataChannel": "formant:channel-out"}
IN = {"GetCommandRequestStream": "formant:command", "GetTeleopControlDataStream": "formant:teleop",
      "GetTelemetryListenerStream": "formant:listener", "GetCustomDataChannelMessageStream": "formant:channel-in"}


MAX_FILE = 256 << 20


def _links(m: Any) -> Iterator[str]:
    """Every "url" in a protobuf message."""
    for f, v in m.ListFields():
        if f.type == f.TYPE_MESSAGE:
            if not f.message_type.GetOptions().map_entry:
                for x in v if isinstance(v, Sequence) or not hasattr(v, "ListFields") else [v]:
                    yield from _links(x)
        elif f.name == "url" and isinstance(v, str):
            yield v


class _Incoming:
    """A stream from the agent, noting each message as the robot's code takes it. Everything else passes through."""

    def __init__(self, call: Any, method: str, owner: "_Interceptor") -> None:
        self._call, self._method, self._owner, self._over = call, method, owner, False
        self._reader: Optional[threading.Thread] = None
        owner.incoming.append(self)

    def __iter__(self) -> Iterator[Any]:
        return self

    def __next__(self) -> Any:
        self._reader = threading.current_thread()
        try:
            m = next(self._call)
        except BaseException as e:
            if not self._over:
                self.over()
                code = e.code() if isinstance(e, grpc.RpcError) and hasattr(e, "code") else None
                if code != grpc.StatusCode.CANCELLED:
                    self._owner.down(self._method, "stream_lost")
            raise
        self._owner.received(self._method, m)
        return m

    next = __next__

    def over(self) -> None:
        self._over = True
        if self in self._owner.incoming:
            self._owner.incoming.remove(self)

    def abandoned(self) -> bool:
        """The SDK's reader thread ends for good if a callback raises. Later commands then reach nobody."""
        return self._reader is not None and not self._reader.is_alive()

    def cancel(self) -> Any:
        self.over()
        return self._call.cancel()

    def __getattr__(self, name: str) -> Any:
        return getattr(self._call, name)


class _Interceptor(grpc.UnaryUnaryClientInterceptor, grpc.UnaryStreamClientInterceptor, grpc.StreamUnaryClientInterceptor):  # type: ignore[misc]
    def __init__(self, tap: Tap, operator: str) -> None:
        self.tap, self.operator = tap, operator
        self.incoming: list[_Incoming] = []
        self._is_down: set[str] = set()
        self._lock = threading.Lock()
        self._seen: dict[str, Any] = {}
        tap.before_close(self.check_readers)

    def check_readers(self) -> None:
        for c in [c for c in list(self.incoming) if c.abandoned()]:
            c.over()
            self.down(c._method, "reader_stopped")

    def down(self, method: str, reason: str) -> None:
        with self._lock:
            again = method in self._is_down
            self._is_down.add(method)
        if not again:  # once per outage: the SDK tries again ten times a second
            self.tap.unknown(IN.get(method, method), reason)

    def linked(self, stream: str, msg: Any) -> None:
        """A picture or file sent by path is read later by the agent, so the message holds only its name: sign the file too."""
        for url in _links(msg):
            path = url[len("file://"):] if url.startswith("file://") else url
            try:
                if os.path.getsize(path) > MAX_FILE:
                    raise OSError("too large")
                with open(path, "rb") as f:
                    self.tap.put(stream + "#file", f.read())
            except (OSError, ValueError):  # on the web, too large, or gone
                self.tap.unknown(stream, "linked_file_not_recorded")

    def posted(self, dp: Any) -> None:
        name = f"formant/{dp.stream}"
        ref = self.tap.put(name, _proto(dp))
        self.linked(name, dp)
        with self._lock:
            self._seen.pop(name, None)
            self._seen[name] = ref
            while len(self._seen) > 50:
                self._seen.pop(next(iter(self._seen)))

    def sent(self, method: str, req: Any) -> None:
        if method == "PostData":
            self.posted(req)
        elif method == "PostDataMulti":
            for dp in req.datapoints:
                self.posted(dp)
        elif method in OUT:
            self.tap.put(OUT[method], {"call": method, **_proto(req)})
            self.linked(OUT[method], req)
        elif method not in UNRECORDED:
            body = _proto(req)
            body.pop("Headers", None)
            self.tap.put("formant:api", {"call": method, **body})

    def received(self, method: str, m: Any) -> None:
        try:
            self.check_readers()
            with self._lock:
                self._is_down.discard(method)
                seen = list(self._seen.values())
            if method in ("GetCommandRequestStream", "GetCommandRequest"):
                if m.request.command:
                    self.tap.order("formant:command", _proto(m.request), context=seen, note=f"command {m.request.command}"[:200],
                                   model={"name": "formant-command", "operator": self.operator or "not given"})
            else:
                self.tap.put(IN.get(method, "formant:answer"), {"call": method, **_proto(m)})
        except Exception as e:
            self.tap._failed(IN.get(method, method), e)

    def _done(self, method: str, call: Any) -> None:
        try:
            code = call.code()
            if code not in (None, grpc.StatusCode.OK):
                self.tap.put("formant:refused", {"call": method, "code": code.name, "details": call.details() or ""})
            elif method in ("GetCommandRequest", "GetInterventionResponse", "PostGenericAPIUnbufferedRequest"):
                self.received(method, call.result())
        except Exception as e:
            self.tap._failed("formant:refused", e)

    def intercept_unary_unary(self, continuation: Any, details: Any, request: Any) -> Any:
        method = str(details.method).rsplit("/", 1)[-1]
        try:
            self.check_readers()
            self.sent(method, request)
        except Exception as e:
            self.tap._failed("formant", e)
        call = continuation(details, request)
        call.add_done_callback(lambda c: self._done(method, c))
        return call

    def intercept_stream_unary(self, continuation: Any, details: Any, requests: Iterator[Any]) -> Any:
        method = str(details.method).rsplit("/", 1)[-1]

        def each() -> Iterator[Any]:
            for r in requests:
                try:
                    self.posted(r)
                except Exception as e:
                    self.tap._failed("formant", e)
                yield r

        call = continuation(details, each())
        call.add_done_callback(lambda c: self._done(method, c))
        return call

    def intercept_unary_stream(self, continuation: Any, details: Any, request: Any) -> Any:
        method = str(details.method).rsplit("/", 1)[-1]
        call = continuation(details, request)
        return _Incoming(call, method, self) if method in IN else call


def attach(client: Any, rec: EvidenceRecorder, *, operator: Optional[str] = None, keep: Union[str, McapStore, None] = None) -> Tap:
    """Signs this formant.sdk.agent.v1.Client's traffic from now on. Attach before registering callbacks: a callback
    registered earlier keeps its old, unrecorded stream, and attach() refuses. operator: who holds the Formant account, if you know."""
    for name in ("_command_request_callback_streams", "_teleop_callback_streams", "_telemetry_listener_callback_streams",
                 "_custom_data_channel_message_callback_streams"):
        if getattr(client, name, None):
            raise ValueError("attach() must come before callbacks are registered on the client")
    from formant.protos.agent.v1 import agent_pb2_grpc

    tap = Tap(rec, keep)
    icept = _Interceptor(tap, operator or "")
    setup = client._setup_agent_communication

    def wrap() -> None:
        client.agent_stub = agent_pb2_grpc.AgentStub(grpc.intercept_channel(client.channel, icept))

    def again(*a: Any, **k: Any) -> Any:  # the SDK builds a new channel after losing the agent
        out = setup(*a, **k)
        wrap()
        return out

    client._setup_agent_communication = again
    wrap()
    return tap
