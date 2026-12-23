# SPDX-License-Identifier: Apache-2.0
"""Viam adapter: sign what a machine's parts read and every command they are given.

In a program that uses Viam's Python SDK:

    base = Base.from_robot(machine, "base")
    signer = ViamRecorder(rec, operator="warehouse-3")
    signer.attach(base); signer.attach(lidar)
    ...                                                    # use them as before; rec.close() when done

Streams are "viam/<part>/<method>". Reads (get_*, is_*, list_* and the like) are recorded when they answer. Anything else is
a command: it is recorded before it is sent, as a decision naming the last reading from each attached part. Recording
never holds a command back, stop() least of all.

On the machine itself, run it as a Viam module (`python -m vernot_evidence.viam`): the model vernot:evidence:sensor wraps
another sensor and signs every reading, whoever asks for it. See the README for the configuration.

check_capture() compares the .capture files Viam's data manager writes with the signed log.

Only calls made through the attached object are seen, not those of another program. Calls that stream (stream_ticks,
get_audio, play_stream, move_through_joint_positions_streamed) are noted, but what flows through them is not recorded, and the log says so.
"""
from __future__ import annotations

import asyncio
import bisect
import inspect
import os
import threading
from enum import Enum
from typing import Any, Iterator, Optional, Union

from ._tap import McapStore, Tap, _proto, as_array, fields
from .core import EvidenceRecorder, EvidenceReport, _digest, _s, load_salt

__all__ = ["ViamRecorder", "check_capture", "main"]

READS = ("get_", "is_", "list_")
READ_NAMES = {"read", "value", "get", "infer", "metadata", "capture_all_from_camera", "discover_resources", "home_position"}
STREAMS = {"stream_ticks", "get_audio", "play_stream", "stream_transform_changes", "move_through_joint_positions_streamed", "get_events", "trigger_event", "stream"}
SKIP = {"close", "get_geometries", "get_kinematics", "get_kinematic_model", "get_3d_models"}
QUIET = {"timeout", "metadata"}  # call options, not part of what was asked


def _value(v: Any) -> Any:
    """A protobuf Value as plain data. Viam sends every number as a double, so 1 and 1.0 are the same reading."""
    k = v.WhichOneof("kind")
    if k == "struct_value":
        return {n: _value(x) for n, x in v.struct_value.fields.items()}
    if k == "list_value":
        return [_value(x) for x in v.list_value.values]
    return None if k in (None, "null_value") else getattr(v, k)


def _readings(r: Any) -> Any:
    from viam.utils import sensor_readings_native_to_value

    return {k: _value(v) for k, v in sensor_readings_native_to_value(r).items()}


def _plain(x: Any) -> Any:
    """Viam's own types (poses, vectors, images) as data that can be written down."""
    if isinstance(x, dict):
        return {str(k): _plain(v) for k, v in x.items()}
    if isinstance(x, (list, tuple, set)):
        return [_plain(v) for v in x]
    if hasattr(x, "DESCRIPTOR"):
        return _proto(x)
    if hasattr(x, "data") and isinstance(x.data, bytes):  # a camera image
        return {"mime_type": str(getattr(x, "mime_type", "")), "name": getattr(x, "name", ""), "data": x.data}
    if hasattr(x, "__dict__") and not isinstance(x, (Enum, type)) and as_array(x) is None:  # such as CaptureAllResult, which holds an image
        return {k: _plain(v) for k, v in fields(x).items()}
    return x


class ViamRecorder:
    """Signs calls on the parts you attach. operator: who or what is running this program, named in each decision."""

    def __init__(self, rec: EvidenceRecorder, *, operator: str = "", model: Optional[dict[str, Any]] = None,
                 keep: Union[str, McapStore, None] = None) -> None:
        self.tap = Tap(rec, keep)
        self._model = dict(model or {"name": "viam-client", "operator": operator or "not given"})
        self._lock = threading.Lock()
        self._seen: dict[str, Any] = {}

    def attach(self, part: Any, name: Optional[str] = None) -> Any:
        """Records every call on this component or service from now on. Returns the same object.
        Attaching it again changes nothing."""
        name = name or getattr(part, "name", type(part).__name__)
        mine = part.__dict__.setdefault("_vernot_recorders", [])
        if any(r is self for r in mine):
            return part
        mine.append(self)
        for attr in dir(type(part)):
            if attr.startswith("_") or attr in SKIP:
                continue
            f = getattr(type(part), attr, None)
            if attr == "register_control_callback" and callable(f):
                setattr(part, attr, self._wrap_callback(getattr(part, attr), name))
                continue
            if not (inspect.iscoroutinefunction(f) or inspect.isasyncgenfunction(f)):
                continue
            setattr(part, attr, self._wrap(getattr(part, attr), name, attr))
        return part

    def _note(self, stream: str, value: Any) -> None:
        ref = self.tap.put(stream, value)
        with self._lock:
            self._seen.pop(stream, None)
            self._seen[stream] = ref
            while len(self._seen) > 50:
                self._seen.pop(next(iter(self._seen)))

    def _asked(self, fn: Any, a: tuple[Any, ...], k: dict[str, Any]) -> Any:
        try:
            args = dict(inspect.signature(fn).bind(*a, **k).arguments)
            args.update(args.pop("kwargs", {}))
        except TypeError:
            args = {"args": a, **k}
        return _plain({n: v for n, v in args.items() if n not in QUIET and v is not None})

    def _wrap_callback(self, register: Any, part: str) -> Any:
        """An input controller hands its events to a callback: record each one on the way."""
        stream = f"viam/{part}/event"

        def wrapped(control: Any, triggers: Any, function: Any, *a: Any, **k: Any) -> Any:
            if function is None or getattr(function, "_vernot", None) is self:  # the SDK registers again after a reconnect
                return register(control, triggers, function, *a, **k)

            def heard(event: Any, *ea: Any, **ek: Any) -> Any:
                try:
                    self._note(stream, _plain(event))
                except Exception as e:
                    self.tap._failed(stream, e)
                return function(event, *ea, **ek)

            heard._vernot = self  # type: ignore[attr-defined]
            self.tap.unknown(stream, "no_sequence_numbers")  # an event lost on the way cannot be seen
            return register(control, triggers, heard, *a, **k)

        return wrapped

    def _wrap(self, fn: Any, part: str, method: str) -> Any:
        stream = f"viam/{part}/{method}"
        read = method.startswith(READS) or method in READ_NAMES

        def before(a: tuple[Any, ...], k: dict[str, Any]) -> None:
            try:
                with self._lock:
                    seen = list(self._seen.values())
                self.tap.order(stream, self._asked(fn, a, k), context=seen, model=self._model, note=f"{part}.{method}"[:200])
            except Exception as e:
                self.tap._failed(stream, e)

        if inspect.isasyncgenfunction(fn):
            async def gen(*a: Any, **k: Any) -> Any:
                before(a, k)
                self.tap.unknown(stream, "stream_not_recorded")
                async for x in fn(*a, **k):
                    yield x

            return gen

        async def call(*a: Any, **k: Any) -> Any:
            if method in STREAMS or not read and not method.endswith("_by_name"):
                before(a, k)
            if method in STREAMS:
                self.tap.unknown(stream, "stream_not_recorded")
                return await fn(*a, **k)
            try:
                out = await fn(*a, **k)
            except BaseException as e:
                self.tap.put("viam:failed", {"part": part, "method": method, "error": "cancelled" if isinstance(e, asyncio.CancelledError) else f"{type(e).__name__}: {e}"})
                if read:
                    self.tap.lost(stream, "read_failed")
                raise
            try:
                if method.endswith("_by_name"):  # a pin or an input on a board: its own set() is a command too
                    return self.attach(out, f"{part}/{getattr(out, 'name', None) or (a[0] if a else next(iter(k.values()), '?'))}")
                if read:
                    self._note(stream, _readings(out) if method == "get_readings" else _plain(out))
                elif out is not None:
                    self.tap.put(stream + ":answer", _plain(out))
            except Exception as e:
                self.tap._failed(stream, e)
            return out

        return call


# ---- the data manager's files ----
def _messages(path: str) -> Iterator[bytes]:
    """Viam's .capture framing: each message is its length as a varint, then its bytes."""
    with open(path, "rb") as f:
        while True:
            n = shift = 0
            while True:
                b = f.read(1)
                if not b:
                    if shift:
                        raise ValueError("cut off inside a length")
                    return
                n |= (b[0] & 0x7F) << shift
                if not b[0] & 0x80:
                    break
                shift += 7
                if shift > 28:
                    raise ValueError("bad length")
            if n > 1 << 28:
                raise ValueError("message too large")
            m = f.read(n)
            if len(m) != n:
                raise ValueError("cut off inside a message")
            yield m


def check_capture(path: str, report: Any, salt: Any = None) -> list[str]:
    """Problems between the readings in Viam .capture files (a file, or a folder of them) and a verified log.

    A module that was restarted leaves one log per start: pass [(report, salt), ...] in time order instead of one report.
    Every captured reading must be one that was signed, in the same order. A reading removed from a capture file is not
    reported: other callers' readings are in the log too, so an absent one is normal. Covers the Readings method.
    Viam deletes these files once they are uploaded, so check them before that, or check an export of them."""
    from google.protobuf.message import DecodeError
    from viam.gen.app.datasync.v1.data_sync_pb2 import DataCaptureMetadata, SensorData

    from ._tap import encode

    logs = [(report, salt)] if isinstance(report, EvidenceReport) else list(report)
    keys: list[Optional[bytes]] = []
    signed: dict[str, list[tuple[int, str]]] = {}
    for n, (r, sa) in enumerate(logs):
        try:
            key = load_salt(sa)
        except (OSError, ValueError) as e:
            return [f"salt unreadable: {_s(e, 90)}"]
        if r.salted and key is None:
            return ["log is salted: pass salt= (bytes or the .salt sidecar path) to check the readings"]
        if key is not None and not r.salted:
            return ["a salt was given but the log is not salted"]
        keys.append(key)
        for s in sorted((s for s in r.samples.values() if s.index < r.signed_count), key=lambda s: s.index):
            if s.stream.startswith("viam/") and s.stream.endswith("/get_readings"):
                signed.setdefault(s.stream[len("viam/") : -len("/get_readings")], []).append((n, s.sha256))
    files = [path] if os.path.isfile(path) else sorted(os.path.join(d, n) for d, _, ns in os.walk(path) for n in ns if n.endswith((".capture", ".prog")))
    if not files:
        return ["no .capture files found"]
    problems: list[str] = []
    groups: dict[str, list[tuple[Any, str, int, bytes]]] = {}
    for p in files:
        try:
            it = _messages(p)
            head = DataCaptureMetadata.FromString(next(it, b""))
            if head.method_name != "Readings":
                problems.append(f"{_s(p, 200)}: captures {_s(head.method_name)}, which cannot be checked")
                continue
            for i, m in enumerate(it):
                d = SensorData.FromString(m)
                t = d.metadata.time_received
                groups.setdefault(head.component_name, []).append(((t.seconds, t.nanos), p, i, encode(_value_struct(d.struct))))
        except (OSError, ValueError, DecodeError) as e:
            problems.append(f"{_s(p, 200)}: unreadable ({_s(e, 90)})")
    for part, rows in groups.items():
        have = signed.get(part)
        if have is None:
            problems.append(f"{_s(part)}: the log signs no readings of this sensor")
            continue
        where: dict[tuple[int, str], list[int]] = {}
        for i, x in enumerate(have):
            where.setdefault(x, []).append(i)
        at = 0
        for _t, p, i, raw in sorted(rows):
            spots = [w for n, key in enumerate(keys) for w in (where.get((n, _digest(raw, key))),) if w]
            later = [w[j] for w in spots for j in (bisect.bisect_left(w, at),) if j < len(w)]
            if later:
                at = min(later) + 1
            else:
                problems.append(f"{_s(os.path.basename(p), 120)} reading {i}: " + ("signed, but repeated or out of order here" if spots else "not a reading the log signed"))
            if len(problems) >= 100:
                return problems
    return problems


def _value_struct(s: Any) -> Any:
    f = s.fields
    return {n: _value(v) for n, v in (f["readings"].struct_value.fields if set(f) == {"readings"} else f).items()}


# ---- the module ----
_open: list[EvidenceRecorder] = []


def _sensor_model() -> Any:
    from viam.components.sensor import Sensor
    from viam.resource.easy_resource import EasyResource
    from viam.utils import struct_to_dict

    class _Reader:
        """This sensor's own way to the source, so two signed sensors on one source keep separate logs."""

        def __init__(self, src: Any) -> None:
            self._src = src

        async def get_readings(self, *, extra: Any = None, timeout: Any = None, **kw: Any) -> Any:
            return await self._src.get_readings(extra=extra, timeout=timeout, **kw)

    class EvidenceSensor(Sensor, EasyResource):  # type: ignore[misc]
        """Passes a sensor's readings through and signs each one."""

        MODEL = "vernot:evidence:sensor"

        @classmethod
        def validate_config(cls, config: Any) -> Any:
            a = struct_to_dict(config.attributes)
            for k in ("sensor", "log_dir"):
                if not isinstance(a.get(k), str) or not a[k]:
                    raise ValueError(f'attribute "{k}" is required')
            return [a["sensor"]], []

        @classmethod
        def new(cls, config: Any, dependencies: Any) -> Any:
            from ._cli import default_log, open_recording

            self = cls(config.name)
            a = struct_to_dict(config.attributes)
            src = next(r for n, r in dependencies.items() if n.name == a["sensor"].rsplit("/", 1)[-1])
            os.makedirs(a["log_dir"], exist_ok=True)
            log = os.path.join(a["log_dir"], f"{config.name}-{os.urandom(3).hex()}-{default_log('viam')}")
            self.rec = open_recording(log, a.get("machine") or config.name, key=a.get("key") or os.path.join(a["log_dir"], "identity.json"))
            _open.append(self.rec)
            keep = log[:-6] + ".mcap" if a.get("keep") else None
            # under this sensor's own name, which is what the data manager writes in its files
            self.source = ViamRecorder(self.rec, operator=config.name, keep=keep).attach(_Reader(src), config.name)
            return self

        async def get_readings(self, *, extra: Any = None, timeout: Any = None, **kw: Any) -> Any:
            return await self.source.get_readings(extra=extra, timeout=timeout)

        async def close(self) -> None:
            self.rec.close()

    return EvidenceSensor


def main() -> None:
    """Run as a Viam module: viam-server starts this with a socket path."""
    from viam.module.module import Module

    _sensor_model()
    try:
        asyncio.run(Module.run_from_registry())
    finally:  # Ctrl-C on viam-server also stops this process, before it is asked to close its parts
        for rec in _open:
            rec.close()


if __name__ == "__main__":
    main()
