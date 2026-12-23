# SPDX-License-Identifier: Apache-2.0
"""MCAP adapter: wrap an mcap Writer so every message is also an evidence sample, and check a file later.

    from mcap.writer import Writer
    w = EvidenceMcapWriter(recorder, Writer(open("drive.mcap", "wb")))
    ch = w.register_channel("/camera/front", "cdr", 0)
    w.add_message(ch, log_time, data, publish_time)        # written to MCAP and hashed into the log
    w.finish(); recorder.close()
    check_mcap("drive.mcap", report)                        # report from verify_evidence(...)

Each message's stream is its topic; its hash covers the payload, and its time is log_time. Schemas, channels,
attachments and metadata records are hashed too (streams "mcap:schema", "mcap:channel", "mcap:attachment",
"mcap:metadata"), so changing a schema or a calibration file after the fact is noticed.
check_mcap reads the data section record by record. It ignores the file's index and statistics, which an attacker
can leave looking right, and it never raises: a corrupt file is reported.
"""
from __future__ import annotations

import hashlib
import json
import struct
from typing import Any

from mcap.stream_reader import StreamReader

from .core import EvidenceRecorder, EvidenceReport, _digest, _s, load_salt

__all__ = ["EvidenceMcapWriter", "check_mcap"]

SCHEMA, CHANNEL, ATTACH, META = "mcap:schema", "mcap:channel", "mcap:attachment", "mcap:metadata"


def _blob(*parts: bytes | str | int) -> bytes:
    """Length-prefixed fields, so two different field lists never give the same bytes."""
    out = []
    for p in parts:
        b = p.encode("utf-8", "surrogatepass") if isinstance(p, str) else struct.pack(">q", p) if isinstance(p, int) else bytes(p)
        out.append(struct.pack(">Q", len(b)) + b)
    return b"".join(out)


def _meta_json(d: Any) -> str:
    return json.dumps(dict(d or {}), sort_keys=True, ensure_ascii=True, separators=(",", ":"))


class EvidenceMcapWriter:
    def __init__(self, recorder: EvidenceRecorder, writer: Any) -> None:
        self._r, self._w = recorder, writer
        self._topic: dict[int, str] = {}
        self._schema_sha: dict[int, str] = {0: ""}

    def start(self, *a: Any, **k: Any) -> Any:
        return self._w.start(*a, **k)

    def register_schema(self, name: str, encoding: str, data: bytes) -> int:
        sid = self._w.register_schema(name, encoding, data)
        d = _blob(name, encoding, data)
        self._r.sample(SCHEMA, d, kind="mcap-meta")
        self._schema_sha[sid] = hashlib.sha256(d).hexdigest()
        return sid

    def register_channel(self, topic: str, message_encoding: str, schema_id: int, metadata: Any = None) -> int:
        if topic.startswith("mcap:"):
            raise ValueError('topics starting with "mcap:" are reserved for schema/channel/attachment/metadata evidence')
        metadata = metadata or {}
        cid = self._w.register_channel(topic, message_encoding, schema_id, metadata)
        self._topic[cid] = topic
        self._r.sample(CHANNEL, _blob(topic, message_encoding, self._schema_sha.get(schema_id, "?"), _meta_json(metadata)), kind="mcap-meta")
        return cid

    def add_message(self, channel_id: int, log_time: int, data: bytes, publish_time: int, sequence: int = 0) -> dict[str, Any]:
        """Returns the message's reference, for recorder.decision(inputs)."""
        self._w.add_message(channel_id, log_time, data, publish_time, sequence)
        return self._r.sample(self._topic[channel_id], data, t_ns=log_time, kind="mcap")

    def add_attachment(self, create_time: int, log_time: int, name: str, media_type: str, data: bytes) -> None:
        self._w.add_attachment(create_time, log_time, name, media_type, data)
        self._r.sample(ATTACH, _blob(create_time, log_time, name, media_type, data), kind="mcap-meta")

    def add_metadata(self, name: str, data: dict[str, str]) -> None:
        self._w.add_metadata(name, data)
        self._r.sample(META, _blob(name, _meta_json(data)), kind="mcap-meta")

    def __getattr__(self, name: str) -> Any:
        return getattr(self._w, name)


def check_mcap(path: str, report: EvidenceReport, salt: Any = None) -> list[str]:
    """Problems between an MCAP file and the samples of a verified log. Empty list = the file holds
    exactly the messages (and schemas, channels, attachments, metadata) the log signed: same bytes, same
    log times, nothing more, nothing missing, a footer, and a statistics record that agrees with the data.
    Not checked: chunk-index offsets and other summary details a viewer may use to seek.
    For a recording that was cut off (report.status "unfinished") a file that ends abruptly is expected, and so are
    messages after the last signature. Everything signed must still be there.
    A salted log (the default) needs salt= (bytes or the `.salt` sidecar path) to compare bytes."""
    problems: list[str] = []
    try:
        key = load_salt(salt)
    except (OSError, ValueError) as e:
        return [f"salt unreadable: {_s(e, 90)}"]
    if getattr(report, "salted", False) and key is None:
        return ["log is salted: pass salt= (bytes or the .salt sidecar path) to check the file's bytes"]
    if key is not None and not getattr(report, "salted", False):
        return ["a salt was given but the log is not salted"]

    def prob(m: str) -> None:
        if len(problems) < 100:
            problems.append(m)

    cut = report.status == "unfinished"
    seen: dict[str, int] = {}
    last: dict[str, int] = {}  # the newest signed message on each stream
    for (s, q), smp in report.samples.items():
        if smp.index < report.signed_count and q > last.get(s, -1):
            last[s] = q
    topics: dict[int, str] = {}
    schema_sha: dict[int, str] = {0: ""}

    def match(stream: str, data: bytes, label: str, t: int | None = None) -> None:
        q = seen.get(stream, 0)
        seen[stream] = q + 1
        rec = report.samples.get((stream, q))
        if cut and (rec is None and q > last.get(stream, -1) or rec is not None and rec.index >= report.signed_count):
            return
        if rec is None:
            prob(f"{label}#{q}: in the file but not in the signed log")
        elif _digest(data, key) != rec["sha256"] or len(data) != rec["size"]:
            prob(f"{label}#{q}: bytes differ from the signed log")
        elif t is not None and str(t) != rec["t"]:
            prob(f"{label}#{q}: log time differs from the signed log")

    footer = data_end = False
    stats = None
    nmsg = 0
    try:
        with open(path, "rb") as f:
            for rec in StreamReader(f, validate_crcs=True).records:
                n = type(rec).__name__
                if data_end and n in ("Schema", "Channel"):
                    continue  # the summary repeats these
                if n == "Schema":
                    d = _blob(rec.name, rec.encoding, rec.data)
                    schema_sha[rec.id] = hashlib.sha256(d).hexdigest()
                    match(SCHEMA, d, SCHEMA)
                elif n == "Channel":
                    topics[rec.id] = rec.topic
                    match(CHANNEL, _blob(rec.topic, rec.message_encoding, schema_sha.get(rec.schema_id, "?"), _meta_json(rec.metadata)), CHANNEL)
                elif n == "Message":
                    topic = topics.get(rec.channel_id)
                    if topic is None:
                        prob(f"message on unknown channel {rec.channel_id}")
                        continue
                    match(topic, rec.data, _s(topic), rec.log_time)
                    nmsg += 1
                elif n == "Attachment":
                    match(ATTACH, _blob(rec.create_time, rec.log_time, rec.name, rec.media_type, rec.data), ATTACH)
                elif n == "Metadata":
                    match(META, _blob(rec.name, _meta_json(rec.metadata)), META)
                elif n == "DataEnd":
                    data_end = True
                elif n == "Statistics" and data_end:
                    stats = rec.message_count
                elif n == "Footer":
                    footer = True
    except Exception as e:  # corrupt chunk, bad CRC, unknown compression, truncation
        if not cut:
            prob(f"file unreadable after record: {type(e).__name__}: {_s(e, 120)}")
    if not problems and not footer and not cut:
        prob("file has no footer (truncated)")
    if stats is not None and stats != nmsg:
        prob(f"index disagrees with the data: statistics say {stats} messages, the data holds {nmsg}")
    for (s, q), rec in report.samples.items():
        if rec.get("kind") in ("mcap", "mcap-meta") and q >= seen.get(s, 0) and not (cut and rec.index >= report.signed_count):
            prob(f"{_s(s)}#{q}: signed in the log but missing from the file")
    return problems
