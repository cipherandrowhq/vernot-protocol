# SPDX-License-Identifier: Apache-2.0
"""Replay recorded logs and MCAP files into a new recorder; build MCAP files from a simulated drive."""
from __future__ import annotations

from typing import Optional

from mcap.reader import NonSeekingReader
from mcap.writer import CompressionType, Writer

from vernot_evidence import EvidenceRecorder
from vernot_evidence.core import read_log
from vernot_evidence.mcap_io import EvidenceMcapWriter

from .sensors import Stream, default_streams, events


def replay_log(src: str, rec: EvidenceRecorder, data) -> int:
    """Re-records every sample of a log (bytes from data(stream, seq)) as a new run. Decisions are skipped."""
    recs, _ = read_log(src)
    n = 0
    for r in recs:
        if r["k"] == "s":
            rec.sample(r["stream"], data(r["stream"], r["seq"]), t_ns=int(r["t"]), kind=r.get("kind"))
            n += 1
    return n


def replay_mcap(path: str, rec: EvidenceRecorder) -> int:
    n = 0
    with open(path, "rb") as f:
        for _s, ch, m in NonSeekingReader(f).iter_messages():
            rec.sample(ch.topic, m.data, t_ns=m.log_time, kind="mcap")
            n += 1
    return n


def make_mcap(rec: EvidenceRecorder, path: str, secs: float = 1.0, streams: Optional[list[Stream]] = None,
              compression: CompressionType = CompressionType.NONE, chunk_size: int = 1 << 16, extra=None):
    """Writes a drive straight into an MCAP through the evidence wrapper. Returns (wrapper-closed) channel ids."""
    streams = streams or default_streams(cam_bytes=500, lidar_bytes=900, cams=2)
    fh = open(path, "wb")
    w = EvidenceMcapWriter(rec, Writer(fh, compression=compression, chunk_size=chunk_size))
    w.start()
    ids = {s.name: w.register_channel(s.name, "raw", 0) for s in streams}
    if extra:
        extra(w)
    for t, n, b in events(secs, streams):
        w.add_message(ids[n], t, b, t)
    w.finish()
    fh.close()
    return ids
