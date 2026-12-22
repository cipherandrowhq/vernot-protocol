# SPDX-License-Identifier: Apache-2.0
"""Shared by the platform adapters: turn values into bytes, write them down, and never let that stop the robot.

encode() is the byte form that gets hashed:
  bytes          as they are
  str            UTF-8
  an array       one JSON line {"dtype","shape"}, a newline, then the raw little-endian values in C order
  anything else  JSON with sorted keys; an array inside becomes {"dtype","shape","base64"}

Tap is what the adapters write to. A recorder problem (a full disk, a value that cannot be written) never reaches the
caller. It is counted in `errors`, and the log gets a gap, so the recording is not "complete".
"""
from __future__ import annotations

import base64
import json
import threading
import time
from enum import Enum
from typing import Any, Iterable, Optional, Union

from .core import EvidenceRecorder

__all__ = ["Tap", "McapStore", "encode"]


def as_array(x: Any) -> Any:
    """x as a little-endian NumPy array if it is an array or tensor (on any device), else None."""
    if hasattr(x, "detach") and hasattr(x, "cpu"):  # torch
        x = x.detach().cpu()
        x = x.float().numpy() if "bfloat16" in str(x.dtype) else x.numpy()
    if not (hasattr(x, "dtype") and hasattr(x, "tobytes") and hasattr(x, "shape")):
        return None
    if x.dtype.hasobject:
        return None
    return x.astype(x.dtype.newbyteorder("<"), copy=False)


def _default(x: Any) -> Any:
    a = as_array(x)
    if a is not None:
        if not a.shape:
            return a.item()
        return {"dtype": a.dtype.str, "shape": list(a.shape), "base64": base64.b64encode(a.tobytes()).decode()}
    if isinstance(x, (bytes, bytearray, memoryview)):
        return {"base64": base64.b64encode(bytes(x)).decode()}
    if isinstance(x, (set, frozenset)):
        return sorted(x, key=repr)
    if hasattr(x, "DESCRIPTOR"):  # protobuf
        return _proto(x)
    if isinstance(x, Enum):
        return x.value
    if hasattr(x, "__dict__") and not isinstance(x, type):
        return fields(x)
    return repr(x)


def fields(x: Any) -> dict[str, Any]:
    """An object's public fields. Fields it keeps private are named, so a reader knows they are not recorded.
    Raises if it has nothing else, which makes a gap: its record would be the same whatever it held."""
    have = vars(x)
    out = {k: v for k, v in have.items() if not k.startswith("_")}
    private = sorted(k for k in have if k.startswith("_"))
    if private and not out:
        raise TypeError(f"{type(x).__name__} keeps its values private")
    return {**out, "_not_recorded": private} if private else out


def _proto(m: Any) -> Any:
    from google.protobuf.json_format import MessageToDict

    return MessageToDict(m, preserving_proto_field_name=True)


def _keys(x: Any) -> Any:
    """Dict keys as text, so mixed key types can be sorted."""
    if isinstance(x, dict):
        return {k if isinstance(k, str) else repr(k): _keys(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_keys(v) for v in x]
    return x


def encode(x: Any) -> bytes:
    if isinstance(x, (bytes, bytearray, memoryview)):
        return bytes(x)
    if isinstance(x, str):
        return x.encode("utf-8", "surrogatepass")
    a = as_array(x)
    if a is not None:
        head = json.dumps({"dtype": a.dtype.str, "shape": list(a.shape)}, separators=(",", ":"))
        return head.encode() + b"\n" + a.tobytes()
    return json.dumps(_keys(x), sort_keys=True, ensure_ascii=False, separators=(",", ":"), default=lambda o: _keys(_default(o))).encode("utf-8", "surrogatepass")


def leave_unsealed(rec: EvidenceRecorder, path: str) -> None:
    """Marks a file this recording itself still writes, so seal_files leaves it out."""
    rec.__dict__.setdefault("_own_files", []).append(path)


class McapStore:
    """Keeps every payload in an MCAP file as well as in the signed log, so check_mcap(path, report, salt=...) can
    re-check the bytes later. Needs `pip install 'vernot-evidence[mcap]'`. Closed by rec.close()."""

    def __init__(self, rec: EvidenceRecorder, path: str) -> None:
        from mcap.writer import Writer

        from .mcap_io import EvidenceMcapWriter

        self.rec, self.path = rec, path
        self._f = open(path, "xb")
        self._w = EvidenceMcapWriter(rec, Writer(self._f, use_chunking=False))  # type: ignore[arg-type]
        self._w.start(profile="", library="vernot-evidence")
        self._lock = threading.Lock()
        self._ch: dict[str, int] = {}
        self._done = False
        leave_unsealed(rec, path)
        rec.on_sign.append(self._flush)  # a signed record's payload is in the file before the signature is
        rec.on_close.append(self._finish)

    def _flush(self) -> None:
        if not self._f.closed:
            self._f.flush()

    def _finish(self) -> None:
        with self._lock:
            if not self._done:
                self._done = True
                self._w.finish()
                self._f.close()

    def sample(self, stream: str, data: bytes, t_ns: Optional[int] = None) -> dict[str, Any]:
        with self._lock:
            t_ns = time.time_ns() if t_ns is None else int(t_ns)  # inside the lock, so waiting threads do not write times that go back
            if self._done:
                raise ValueError("store is closed")
            ch = self._ch.get(stream)
            if ch is None:
                ch = self._ch[stream] = self._w.register_channel(stream, "json" if data[:1] in (b"{", b"[") else "", 0)
            return self._w.add_message(ch, t_ns, data, t_ns)


class Tap:
    """rec: the recorder. keep: a path (or a McapStore shared by several adapters) to keep the payloads in too."""

    def __init__(self, rec: EvidenceRecorder, keep: Union[str, McapStore, None] = None) -> None:
        self.rec = rec
        self.store = McapStore(rec, keep) if isinstance(keep, str) else keep
        self.errors = 0
        self.last_error: Optional[str] = None

    @property
    def over(self) -> bool:
        return self.rec._closed

    def _failed(self, stream: str, e: BaseException) -> None:
        self.errors += 1
        self.last_error = f"{type(e).__name__}: {e}"
        try:
            self.rec.gap(stream, 1, reason="not_recorded")
        except Exception:  # the recorder itself has stopped: close() raises and the log reads "unfinished"
            pass

    def put(self, stream: str, value: Any, *, t_ns: Optional[int] = None, secret: bool = False) -> Optional[dict[str, Any]]:
        """Records a value. Returns its reference, or None if it could not be recorded.
        secret: sign it, but do not write it to the payload file. It goes on its own stream, "<stream>#withheld"."""
        if self.over:
            return None
        if secret:
            stream += "#withheld"
        try:
            data = encode(value)
            if self.store is not None and not secret:
                return self.store.sample(stream, data, t_ns)
            return self.rec.sample(stream, data, t_ns=t_ns)
        except Exception as e:
            self._failed(stream, e)
            return None

    def order(self, stream: str, value: Any, *, context: Iterable[Optional[dict[str, Any]]] = (), model: dict[str, Any],
              note: Optional[str] = None, t_ns: Optional[int] = None, secret: bool = False) -> Optional[dict[str, Any]]:
        """Records a command and the decision to send it, naming what had been seen by then."""
        ref = self.put(stream, value, t_ns=t_ns, secret=secret)
        if ref is None:
            return None
        try:
            self.rec.decision([r for r in context if r] + [ref], model=model, command=encode(value), note=note, t_ns=t_ns)
        except Exception as e:
            self._failed("decisions", e)
        return ref

    def lost(self, stream: str, reason: str, n: int = 1) -> None:
        if not self.over:
            try:
                self.rec.gap(stream, n, reason=reason)
            except Exception as e:
                self._failed(stream, e)

    def unknown(self, stream: str, reason: str) -> None:
        if not self.over:
            try:
                self.rec.loss_unknown(stream, reason)
            except Exception as e:
                self._failed(stream, e)

    def before_close(self, f: Any) -> None:
        """Runs f in rec.close(), before the payload file is finished."""
        self.rec.on_close.insert(0, f)
