# SPDX-License-Identifier: Apache-2.0
"""LeRobot adapter: sign what the robot saw and every action it was sent, then sign the dataset.

From the command line, put `vernot-lerobot` in front of the LeRobot tool you already use:

    vernot-lerobot record --vernot.log=run.jsonl --robot.type=so101_follower --teleop.type=so101_leader ...
    vernot-lerobot rollout ...      vernot-lerobot teleoperate ...      vernot-lerobot replay ...
    vernot-lerobot verify run.jsonl --peers keys.json --dataset path/to/dataset

It runs LeRobot's own tool with the same options. In your own code:

    robot = make_robot_from_config(cfg)
    attach(robot, rec, model={"name": "act", "version": "3"})

Streams: "observation.state" and "action" are the float32 values in the robot's feature order, as a dataset stores them.
"action.sent" is what the driver says it sent after its own limits. "observation.images.<camera>" is the raw pixels.
Each action is also a decision that names the last observation read. A policy that plans several steps ahead may have
used an earlier one: every observation is in the log, in order.
"""
from __future__ import annotations

import os
import sys
import threading
from typing import Any, Iterable, Optional, Union

from ._tap import McapStore, Tap, encode
from .core import EvidenceRecorder, EvidenceReport, _digest, _s, load_salt

__all__ = ["attach", "check_dataset", "main"]

STATE, IMAGES, ACTION, SENT = "observation.state", "observation.images.", "action", "action.sent"
NOT_GIVEN = {"name": "not given"}


def _vector(values: dict[str, Any], names: list[str]) -> Any:
    import numpy as np

    return np.array([float(values[n]) for n in names], dtype=np.float32)


def attach(robot: Any, rec: EvidenceRecorder, *, model: Optional[dict[str, Any]] = None,
           keep: Union[str, McapStore, None] = None) -> Tap:
    """Signs every get_observation() and send_action() on this robot from now on. The robot keeps its class and works
    as before; a recording problem never stops it (see the returned Tap's `errors`).
    model: what is choosing the actions, for each decision. keep: also keep the values in this MCAP file."""
    tap = Tap(rec, keep)
    state_names = [k for k, t in robot.observation_features.items() if not isinstance(t, tuple)]
    action_names = [k for k, t in robot.action_features.items() if not isinstance(t, tuple)]
    lock = threading.Lock()
    last: dict[str, Any] = {}
    get, send = robot.get_observation, robot.send_action
    who = dict(model or NOT_GIVEN)
    tap.put("robot", {"type": getattr(robot, "name", type(robot).__name__), "observation": {k: list(t) if isinstance(t, tuple) else "float" for k, t in robot.observation_features.items()}, "action": action_names})

    def vector_or_all(stream: str, values: Any, names: list[str]) -> Any:
        """The vector a dataset stores, or everything as it came if the values are not what the robot declares."""
        try:
            if names and set(names) <= set(values):
                return _vector(values, names)
        except (TypeError, ValueError):
            pass
        return values

    def get_observation(*a: Any, **k: Any) -> Any:
        try:
            obs = get(*a, **k)
        except BaseException as e:
            tap.put("robot.error", {"call": "get_observation", "error": f"{type(e).__name__}: {e}"})
            tap.lost(STATE, "read_failed")
            raise
        try:
            refs, rest = {}, {}
            cams = {n: v for n, v in obs.items() if n not in state_names}
            refs[STATE] = tap.put(STATE, vector_or_all(STATE, {n: v for n, v in obs.items() if n in state_names}, state_names))
            for n, v in cams.items():
                if len(getattr(v, "shape", ())) >= 2:
                    refs[IMAGES + n] = tap.put(IMAGES + n, v)
                else:
                    rest[n] = v
            if rest:
                refs["observation.other"] = tap.put("observation.other", rest)
            with lock:
                last.clear()
                last.update(refs)
        except Exception as e:
            tap._failed(STATE, e)
        return obs

    def send_action(action: Any, *a: Any, **k: Any) -> Any:
        try:
            with lock:
                seen = list(last.values())
            tap.order(ACTION, vector_or_all(ACTION, action, action_names), context=seen, model=who)
        except Exception as e:
            tap._failed(ACTION, e)
        try:
            sent = send(action, *a, **k)
        except BaseException as e:
            tap.put("robot.error", {"call": "send_action", "error": f"{type(e).__name__}: {e}"})
            raise
        try:
            tap.put(SENT, vector_or_all(SENT, sent, action_names))
        except Exception as e:
            tap._failed(SENT, e)
        return sent

    robot.get_observation, robot.send_action = get_observation, send_action
    return tap


# ---- checking a dataset ----
def _find(hay: bytes, needle: bytes, start: int) -> int:
    """Index of the first run of 4-byte codes at or after `start`, or -1."""
    at = hay.find(needle, start * 4)
    while at >= 0 and at % 4:
        at = hay.find(needle, at + 1)
    return at // 4 if at >= 0 else -1


def check_dataset(root: str, report: EvidenceReport, salt: Any = None, *, episodes: Optional[Iterable[int]] = None) -> list[str]:
    """Problems between a LeRobot dataset's rows and what the verified log says the robot read and was sent.

    Every episode must be one unbroken run of signed steps, in order: an edited, swapped, repeated or removed row
    inside an episode is reported. Pictures stored as "image" are compared pixel for pixel. Video is not (it is
    compressed after capture): check_files covers the video files as LeRobot wrote them, and also shows a removed episode.
    For a dataset recorded in several sessions, pass each log's own episodes=. A dataset whose values were changed on
    purpose by a LeRobot processor, or recorded with action interpolation, cannot be compared this way."""
    import io
    import json as _json
    from pathlib import Path

    import numpy as np
    import pyarrow.parquet as pq

    try:
        key = load_salt(salt)
    except (OSError, ValueError) as e:
        return [f"salt unreadable: {_s(e, 90)}"]
    if report.salted and key is None:
        return ["log is salted: pass salt= (bytes or the .salt sidecar path) to check the dataset"]
    if key is not None and not report.salted:
        return ["a salt was given but the log is not salted"]
    def as_read(px: Any, ft: dict[str, Any]) -> Any:
        """A depth picture is (H, W, 1) from the camera and (H, W) in the file: back to the shape that was signed."""
        shape = tuple(ft.get("shape") or ())
        return px.reshape(shape) if px.ndim == 2 and len(shape) == 3 and 1 in shape and np.prod(shape) == px.size else px

    try:
        with open(os.path.join(root, "meta", "info.json"), encoding="utf-8") as f:
            features = _json.load(f)["features"]
        files = sorted(Path(root, "data").rglob("*.parquet"))
        cams = [k for k, ft in features.items() if ft.get("dtype") == "image"]
        cols = [c for c in (STATE, ACTION) if c in features] + cams
        if ACTION not in cols or not files:
            return ["not a LeRobot dataset with actions"]
        rows: list[tuple[int, int, tuple[str, ...]]] = []
        for p in files:
            for batch in pq.ParquetFile(p).iter_batches(256, columns=["episode_index", "frame_index", *cols]):
                for r in batch.to_pylist():
                    d = []
                    for c in cols:
                        if c in cams:
                            from PIL import Image

                            raw = (r[c] or {}).get("bytes")
                            d.append(_digest(encode(as_read(np.array(Image.open(io.BytesIO(raw))), features[c])), key) if raw else "")
                        else:
                            d.append(_digest(encode(np.array(r[c], dtype=np.float32).reshape(-1)), key))
                    rows.append((r["episode_index"], r["frame_index"], tuple(d)))
    except Exception as e:
        return [f"dataset unreadable: {type(e).__name__}: {_s(e, 120)}"]

    # the signed steps: what was last read before each action, with that action as asked for and as sent
    marks = sorted((s for s in report.samples.values() if s.index < report.signed_count
                    and (s.stream in (STATE, ACTION, SENT) or s.stream.startswith(IMAGES))), key=lambda s: s.index)
    now: dict[str, str] = {}
    asked: list[tuple[str, ...]] = []
    sent: list[tuple[str, ...]] = []
    for s in marks:
        if s.stream == ACTION:
            now[ACTION] = s.sha256
            asked.append(tuple(now.get(c, "") for c in cols))
            sent.append(())
        elif s.stream == SENT:
            if sent:
                sent[-1] = tuple(s.sha256 if c == ACTION else v for c, v in zip(cols, asked[-1]))
        else:
            now[s.stream] = s.sha256
    codes: dict[tuple[str, ...], bytes] = {}

    def code(x: tuple[str, ...]) -> bytes:
        return codes.setdefault(x, len(codes).to_bytes(4, "big"))

    hays = [b"".join(code(x) for x in seq) for seq in (asked, sent)]
    known = set(asked) | set(sent)
    problems: list[str] = []
    want = None if episodes is None else set(episodes)
    by_ep: dict[int, list[tuple[int, tuple[str, ...]]]] = {}
    for ep, fr, d in rows:
        by_ep.setdefault(ep, []).append((fr, d))
    start = 0
    for ep in sorted(by_ep):
        if want is not None and ep not in want:
            continue
        steps = by_ep[ep]
        bad = [fr for fr, d in steps if d not in known]
        if bad:
            problems.append(f"episode {ep}: {len(bad)} of {len(steps)} rows are not what the log signed (first: frame {bad[0]})")
            continue
        if [fr for fr, _ in steps] != list(range(len(steps))):
            problems.append(f"episode {ep}: frame numbers are not 0 to {len(steps) - 1} in order")
            continue
        needle = b"".join(code(d) for _, d in steps)
        at = min((x for x in (_find(h, needle, start) for h in hays) if x >= 0), default=-1)
        if at < 0:
            problems.append(f"episode {ep}: its rows are signed but not in this order: rows or episodes were removed, repeated or moved")
            continue
        start = at + len(steps)
    if want is not None and want - set(by_ep):
        problems.append(f"episodes not in the dataset: {sorted(want - set(by_ep))[:10]}")
    return problems


# ---- the command line ----
TOOLS = {  # tool: (module with main(), module whose make_robot_from_config builds the robot)
    "record": ("lerobot.scripts.lerobot_record", "lerobot.scripts.lerobot_record"),
    "rollout": ("lerobot.scripts.lerobot_rollout", "lerobot.rollout.context"),
    "teleoperate": ("lerobot.scripts.lerobot_teleoperate", "lerobot.scripts.lerobot_teleoperate"),
    "replay": ("lerobot.scripts.lerobot_replay", "lerobot.scripts.lerobot_replay"),
}


def _option(args: list[str], name: str) -> Optional[str]:
    for i, a in enumerate(args):
        if a.startswith(f"--{name}="):
            return a.split("=", 1)[1]
        if a == f"--{name}" and i + 1 < len(args):
            return args[i + 1]
    return None


def _model(tool: str, args: list[str]) -> dict[str, Any]:
    """Names what sends the actions: the tool, its teleoperator or policy, and a hash of the policy's weights.
    The tool also makes moves of its own (back to the start pose, say), so it is named rather than the policy alone."""
    m: dict[str, Any] = {"name": f"lerobot-{tool}"}
    if tool == "replay":
        return {**m, "dataset": _option(args, "dataset.repo_id") or "not given"}
    if tool != "rollout" or _option(args, "teleop.type"):
        m["teleoperator"] = _option(args, "teleop.type") or "not given"
    if tool != "rollout":
        return m
    path = _option(args, "policy.path")
    m["policy"] = path or _option(args, "policy.type") or "not given"
    rev = _option(args, "policy.pretrained_revision")
    if rev:
        m["revision"] = rev
    if path:
        w: Any = os.path.join(path, "model.safetensors")
        if not os.path.isfile(w):
            try:
                from huggingface_hub import hf_hub_download

                w = hf_hub_download(path, "model.safetensors", revision=rev)  # the file LeRobot is about to load
            except Exception:
                w = None
        if w:
            import hashlib

            h = hashlib.sha256()
            with open(w, "rb") as f:
                while b := f.read(1 << 20):
                    h.update(b)
            m["weights_sha256"] = h.hexdigest()
    return m


def _run(tool: str, args: list[str]) -> int:
    import importlib

    from ._cli import default_log, missing, open_recording
    from .files import seal_files

    if missing("vernot-lerobot", {"lerobot": "lerobot"}):
        return 2

    ours = {k: _option(args, f"vernot.{k}") for k in ("log", "key", "name", "run", "keep")}
    rest, skip = [], False
    for a in args:
        if skip:
            skip = False
        elif a.startswith("--vernot."):
            if a.split("=", 1)[0][9:] not in ours:
                print(f"vernot-lerobot: unknown option {a}", file=sys.stderr)
                return 2
            skip = "=" not in a
        else:
            rest.append(a)
    if not rest or "--help" in rest or "-h" in rest:
        sys.argv = [f"lerobot-{tool}", *(rest or ["--help"])]
        importlib.import_module(TOOLS[tool][0]).main()
        return 0

    from lerobot.datasets.lerobot_dataset import LeRobotDataset

    mod, where = (importlib.import_module(m) for m in TOOLS[tool])
    log = ours["log"] or default_log(tool)
    rec = open_recording(log, ours["name"] or _option(rest, "robot.id") or "robot", key=ours["key"], run=ours["run"])
    roots: list[str] = []
    taps: list[Tap] = []
    make, finalize = where.make_robot_from_config, LeRobotDataset.finalize

    def make_robot(config: Any) -> Any:
        robot = make(config)
        taps.append(attach(robot, rec, model=_model(tool, rest), keep=ours["keep"]))
        return robot

    def noted(self: Any) -> Any:  # every tool calls this when it has written the dataset
        if self.writer is not None and str(self.root) not in roots:
            roots.append(str(self.root))
        return finalize(self)

    where.make_robot_from_config, LeRobotDataset.finalize = make_robot, noted
    sys.argv = [f"lerobot-{tool}", *rest]
    end = "ok"
    try:
        mod.main()
    except BaseException as e:
        end = f"{type(e).__name__}: {e}"
        raise
    finally:
        where.make_robot_from_config, LeRobotDataset.finalize = make, finalize
        Tap(rec).put("lerobot", {"tool": tool, "ended": end})
        for r in roots:
            try:
                print(f"vernot: signed {seal_files(rec, r)} dataset files in {r}", file=sys.stderr)
            except Exception as e:
                Tap(rec).lost("dataset", "not_sealed")
                print(f"vernot: the dataset in {r} was NOT signed: {e}", file=sys.stderr)
        out = rec.close()
        bad = sum(t.errors for t in taps)
        print(f"vernot: closed {log}: {out['records']} records" + (f"; {bad} could not be recorded" if bad else ""), file=sys.stderr)
        if not taps:
            print("vernot: no robot was started, so nothing was recorded", file=sys.stderr)
    return 0


def _episodes(text: str) -> list[int]:
    """"0-9,12" as numbers."""
    out: list[int] = []
    for part in text.split(","):
        a, _, b = part.partition("-")
        out += range(int(a), int(b or a) + 1)
    return out


def _verify(args: list[str]) -> int:
    import argparse

    from ._cli import missing, read_peers, show_report
    from .core import verify_evidence
    from .files import check_files

    ap = argparse.ArgumentParser(prog="vernot-lerobot verify")
    ap.add_argument("log"), ap.add_argument("--peers", required=True), ap.add_argument("--dataset"), ap.add_argument("--run"), ap.add_argument("--salt")
    ap.add_argument("--episodes", type=_episodes, metavar="10-19", help="the episodes this log recorded, if the dataset was made in several sessions")
    a = ap.parse_args(args)
    if a.dataset and missing("vernot-lerobot", {"pyarrow": "pyarrow"}):
        return 2
    salt = a.salt or (a.log + ".salt" if os.path.exists(a.log + ".salt") else None)
    r = verify_evidence(a.log, read_peers(a.peers), run=a.run)
    problems = check_files(a.dataset, r, salt) + check_dataset(a.dataset, r, salt, episodes=a.episodes) if a.dataset else []
    return show_report(r, problems)


def main(argv: Optional[list[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if args[:1] == ["verify"]:
        return _verify(args[1:])
    if not args or args[0] not in TOOLS:
        print(__doc__, file=sys.stderr)
        return 0 if args[:1] in (["-h"], ["--help"]) else 2
    return _run(args[0], args[1:])


if __name__ == "__main__":
    sys.exit(main())
