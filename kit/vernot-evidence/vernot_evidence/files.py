# SPDX-License-Identifier: Apache-2.0
"""Sign finished files into an evidence log, and check a folder against it later.

    seal_files(rec, "dataset/")                                  # before rec.close()
    check_files("dataset/", report, salt="run.jsonl.salt")       # [] = the same files, the same bytes

For recordings another tool writes: a LeRobot dataset, a DJI flight record copied off the drone, a bag file.
It proves the files have not changed since they were sealed. It says nothing about what happened to them before.
"""
from __future__ import annotations

import mmap
import os
from typing import Any, Callable, Iterable, Iterator, Optional

from .core import EvidenceRecorder, EvidenceReport, _digest, _s, load_salt

__all__ = ["seal_files", "check_files"]

PREFIX, LEFT = "file:", "file-left-out:"


def _walk(root: str, unreadable: Callable[[OSError], None]) -> Iterator[tuple[str, str]]:
    """(name, path) of each regular file under root, in name order. root may be a single file.
    unreadable: called for a folder that cannot be listed, which os.walk would skip in silence."""
    if os.path.isfile(root):
        yield os.path.basename(root), root
        return
    found = []
    for d, dirs, names in os.walk(root, onerror=unreadable):
        for n in names + [x for x in dirs if os.path.islink(os.path.join(d, x))]:
            p = os.path.join(d, n)
            found.append((os.path.relpath(p, root).replace(os.sep, "/"), p))
    yield from sorted(found)


class _Bytes:
    """A file's bytes, mapped rather than read, so a large video costs no memory."""

    def __init__(self, path: str) -> None:
        if os.path.islink(path):
            raise ValueError("is a link, not a file")
        self._f = open(path, "rb")

    def __enter__(self) -> Any:
        self._m = mmap.mmap(self._f.fileno(), 0, access=mmap.ACCESS_READ) if os.fstat(self._f.fileno()).st_size else None
        return self._m if self._m is not None else b""

    def __exit__(self, *_: Any) -> None:
        if self._m is not None:
            self._m.close()
        self._f.close()


def seal_files(rec: EvidenceRecorder, root: str, *, exclude: Iterable[str] = ()) -> int:
    """Signs every file under root (or root itself if it is a file). Returns how many.
    exclude: names, relative to root, to leave out. This recording's own files are left out too. The log names what was
    left out. Raises if there is nothing to sign, or a file or folder cannot be read."""
    skip, n = set(exclude), 0
    own = {os.path.realpath(p) for p in (rec._f.name, rec.salt_path, *getattr(rec, "_own_files", ())) if p}

    def stop(e: OSError) -> None:
        raise e

    for name, path in _walk(root, stop):
        if name in skip or os.path.realpath(path) in own:
            rec.sample(LEFT + name, b"", kind="file")
            continue
        with _Bytes(path) as b:
            rec.sample(PREFIX + name, b, kind="file")
        n += 1
    if not n:
        raise ValueError(f"no files to seal in {root!r}")
    return n


def check_files(root: str, report: EvidenceReport, salt: Any = None, *, exclude: Iterable[str] = ()) -> list[str]:
    """Problems between the files under root and those the verified log signed: changed, missing or added.
    Empty list = the same files with the same bytes. Never raises on a bad file: it reports."""
    try:
        key: Optional[bytes] = load_salt(salt)
    except (OSError, ValueError) as e:
        return [f"salt unreadable: {_s(e, 90)}"]
    if report.salted and key is None:
        return ["log is salted: pass salt= (bytes or the .salt sidecar path) to check the files' bytes"]
    if key is not None and not report.salted:
        return ["a salt was given but the log is not salted"]
    want: dict[str, Any] = {}
    left: set[str] = set()
    for (s, q), r in report.samples.items():
        if r.get("kind") != "file" or r.index >= report.signed_count:
            continue
        if s.startswith(LEFT):
            left.add(PREFIX + s[len(LEFT):])
        elif s.startswith(PREFIX):
            have = want.get(s)
            if have is None or q > have.seq:  # sealed more than once: the last one counts
                want[s] = r
    if not want:
        return ["the log signs no files"]
    problems: list[str] = []
    seen, skip = set(), set(exclude)
    for name, path in _walk(root, lambda e: problems.append(f"{_s(e.filename, 200)}: folder cannot be read")):
        s = PREFIX + name
        if (name in skip or s in left) and s not in want:
            continue
        seen.add(s)
        r = want.get(s)
        if r is None:
            problems.append(f"{_s(name, 200)}: not in the signed log (added later)")
            continue
        try:
            with _Bytes(path) as b:
                same = len(b) == r["size"] and _digest(b, key) == r["sha256"]
        except (OSError, ValueError) as e:
            problems.append(f"{_s(name, 200)}: cannot be read ({_s(e, 90)})")
            continue
        if not same:
            problems.append(f"{_s(name, 200)}: changed since it was signed")
    problems += [f"{_s(s[len(PREFIX):], 200)}: signed but missing" for s in want if s not in seen]
    return problems
