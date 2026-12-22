# SPDX-License-Identifier: Apache-2.0
"""The standard MAVLink .tlog file: 8 bytes of big-endian microseconds since 1970, then the raw frame.
QGroundControl, Mission Planner and MAVProxy read it. Both directions go into the same file."""
from __future__ import annotations

import os
import struct
from typing import Iterator

__all__ = ["TlogWriter", "read_tlog"]


class TlogWriter:
    def __init__(self, path: str) -> None:
        self._f = open(path, "xb")
        self._end = self._last = 0

    def write(self, t_ns: int, frame: bytes) -> None:
        b = struct.pack(">Q", t_ns // 1000) + frame
        self._f.write(b)
        self._last, self._end = self._end, self._end + len(b)

    def undo(self) -> None:
        """Takes the last frame back out (the signed log refused it)."""
        self._f.flush()
        self._f.seek(self._last)
        self._f.truncate()
        self._end = self._last

    def flush(self, sync: bool = False) -> None:
        self._f.flush()
        if sync:
            os.fsync(self._f.fileno())

    def close(self) -> None:
        self._f.close()


def read_tlog(path: str) -> Iterator[tuple[int, bytes, bool]]:
    """Yields (microseconds, frame, ok). At the first bytes that are not a whole frame (a cut tail or damage) it
    yields them once with ok False and stops: after damage, frame boundaries cannot be trusted."""
    with open(path, "rb") as f:
        data = f.read()
    n, i = len(data), 0
    while i + 9 <= n:
        ts = struct.unpack(">Q", data[i:i + 8])[0]
        b0 = data[i + 8]
        if b0 == 0xFD and i + 18 <= n:
            ln, inc = data[i + 9], data[i + 10]
            total = 12 + ln + (13 if inc & 1 else 0)
        elif b0 == 0xFE and i + 14 <= n:
            total = 8 + data[i + 9]
        else:
            yield ts, data[i + 8:], False
            return
        if i + 8 + total > n:
            yield ts, data[i + 8:], False
            return
        yield ts, data[i + 8:i + 8 + total], True
        i += 8 + total
    if i < n:
        yield 0, data[i:], False
