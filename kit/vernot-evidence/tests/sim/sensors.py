# SPDX-License-Identifier: Apache-2.0
"""Deterministic simulated vehicle: sensors, perception, planner decisions, actuator commands."""
from __future__ import annotations

import json
import random
from dataclasses import dataclass
from typing import Iterator, Optional


@dataclass(frozen=True)
class Stream:
    name: str
    hz: int
    size: int


def default_streams(cam_bytes: int = 2000, lidar_bytes: int = 6000, cams: int = 6) -> list[Stream]:
    return ([Stream(f"/cam{i}", 30, cam_bytes) for i in range(cams)]
            + [Stream("/lidar", 10, lidar_bytes), Stream("/imu", 200, 100), Stream("/can", 100, 64), Stream("/gps", 10, 48)])


def events(secs: float, streams: Optional[list[Stream]] = None, seed: int = 1, t0_ns: int = 1_700_000_000_000_000_000
           ) -> Iterator[tuple[int, str, bytes]]:
    """(t_ns, stream, payload) in time order; payload bytes are a pure function of (seed, stream, index)."""
    streams = streams or default_streams()
    ev = sorted((k / s.hz, s.name, k, s) for s in streams for k in range(int(s.hz * secs)))
    for t, n, k, s in ev:
        r = random.Random(f"{seed}/{n}/{k}")
        yield t0_ns + int(t * 1e9), n, r.randbytes(s.size)


def drive(rec, secs: float = 2.0, streams: Optional[list[Stream]] = None, seed: int = 1, decide_on: str = "/lidar",
          t0_ns: int = 1_700_000_000_000_000_000, perception: bool = True) -> dict[tuple[str, int], bytes]:
    """Feeds a recorder a simulated drive. Returns {(stream, seq): bytes} for data re-checks.
    Each /lidar sweep gets a perception output and a planner decision that names the newest sample of every stream."""
    chunks: dict[tuple[str, int], bytes] = {}
    latest: dict[str, dict] = {}
    for t, n, b in events(secs, streams, seed, t0_ns):
        ref = rec.sample(n, b, t_ns=t)
        chunks[(n, ref["seq"])] = b
        latest[n] = ref
        if n == decide_on:
            if perception:
                p = json.dumps({"objects": [{"cls": "car", "d": 12.5}], "caption": "ok"}).encode()
                pr = rec.sample("/perception", p, t_ns=t, kind="perception")
                chunks[("/perception", pr["seq"])] = p
                latest["/perception"] = pr
            cmd = f"steer {ref['seq'] % 7}".encode()
            d = rec.decision(list(latest.values()), model={"name": "planner", "version": "4.2"},
                             plan=b"plan%d" % ref["seq"], command=cmd, t_ns=t)
            a = rec.sample("/actuator", cmd, t_ns=t, kind="actuator")
            chunks[("/actuator", a["seq"])] = cmd
    return chunks
