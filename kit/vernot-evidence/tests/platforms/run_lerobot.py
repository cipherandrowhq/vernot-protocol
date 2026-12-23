"""LeRobot's own command-line tools through vernot-lerobot, then every edit to the dataset we could think of."""
import glob
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time

import pyarrow as pa
import pyarrow.parquet as pq
from common import expect, finish

from vernot_evidence import verify_evidence
from vernot_evidence._cli import read_peers
from vernot_evidence.files import check_files
from vernot_evidence.lerobot import check_dataset

HERE = os.path.dirname(os.path.abspath(__file__))
WORK = tempfile.mkdtemp()
ENV = {**os.environ, "VERNOT_HOME": WORK + "/home", "PYTHONPATH": os.pathsep.join([HERE + "/lerobot_plugin", os.environ.get("PYTHONPATH", "")])}


def start(name, tool, *options, **env):
    d = f"{WORK}/{name}"
    os.makedirs(d)
    out = open(d + "/out.txt", "w")
    return d, subprocess.Popen([sys.executable, "-m", "vernot_evidence.lerobot", tool, "--vernot.log=run.jsonl", "--robot.type=sim", "--dataset.repo_id=test/rollout_x",
                                "--dataset.root=ds", "--dataset.push_to_hub=false", "--dataset.single_task=push", "--play_sounds=false", *options],
                               cwd=d, stdout=out, stderr=out, env={**ENV, **env})


def record(name, *more):
    return start(name, "record", "--robot.env.type=pusht", "--teleop.type=scripted", "--dataset.fps=10", "--dataset.num_episodes=2", "--dataset.reset_time_s=1", *more, HF_HUB_OFFLINE="1")


def check(d):
    r = verify_evidence(d + "/run.jsonl", read_peers(d + "/keys.json"))
    return r, check_dataset(d + "/ds", r, d + "/run.jsonl.salt"), check_files(d + "/ds", r, d + "/run.jsonl.salt")


def when_recording(d, after=3):
    while "Recording episode" not in open(d + "/out.txt").read():
        time.sleep(0.2)
    time.sleep(after)


video, p1 = record("video", "--dataset.episode_time_s=5")
image, p2 = record("image", "--dataset.episode_time_s=5", "--dataset.video=false")
killed, p3 = record("killed", "--dataset.episode_time_s=30")
stopped, p4 = record("stopped", "--dataset.episode_time_s=30")
when_recording(killed)
p3.kill()
when_recording(stopped)
p4.send_signal(signal.SIGINT)
expect("lerobot-record runs to the end", p1.wait() == 0 and p2.wait() == 0)
p3.wait(), p4.wait()

r, rows, files = check(video)
expect("video dataset: complete, rows and files match", (r.status, rows, files) == ("complete", [], []), f"{r.records} records")
ri, rows, files = check(image)
expect("image dataset: complete, rows, pixels and files match", (ri.status, rows, files) == ("complete", [], []))
rk, rows, files = check(killed)
expect("killed: unfinished, and the files are not signed", rk.status == "unfinished" and bool(files))
rs, rows, files = check(stopped)
expect("stopped with Ctrl-C: whatever was saved is signed", rs.closed and (files == [] or files == ["the log signs no files"]), rs.status)


def table(change):
    def f(d):
        p = glob.glob(d + "/data/*/*.parquet")[0]
        pq.write_table(pa.Table.from_pandas(change(pq.read_table(p).to_pandas()), preserve_index=False), p)
    return f


def edit(t):
    t.at[5, "action"] = t.at[5, "action"] + 0.5
    return t


def swap(t):
    t.at[5, "action"], t.at[9, "action"] = t.at[9, "action"], t.at[5, "action"]
    return t


def cut(t):
    t = t.drop(index=20).reset_index(drop=True)
    m = t.episode_index == 0
    t.loc[m, "frame_index"] = range(m.sum())
    return t


def swap_episodes(t):
    t["episode_index"] = 1 - t["episode_index"]
    return t.sort_values(["episode_index", "frame_index"])


def pictures(t):
    c = next(c for c in t.columns if c.startswith("observation.images."))
    t.at[5, c], t.at[25, c] = t.at[25, c], t.at[5, c]
    return t


def flip_video(d):
    p = glob.glob(d + "/videos/**/*.mp4", recursive=True)[0]
    b = bytearray(open(p, "rb").read())
    b[len(b) // 2] ^= 1
    open(p, "wb").write(b)


def attempt(name, src, rep, change, rows_too=True):
    d = WORK + "/edit"
    shutil.rmtree(d, ignore_errors=True)
    shutil.copytree(src + "/ds", d)
    change(d)
    a, b = check_dataset(d, rep, src + "/run.jsonl.salt"), check_files(d, rep, src + "/run.jsonl.salt")
    expect(name, bool(b) and bool(a) == rows_too, (a or b)[0] if a or b else "")


attempt("one action edited", video, r, table(edit))
attempt("two actions swapped", video, r, table(swap))
attempt("one frame removed", video, r, table(cut))
attempt("episodes swapped", video, r, table(swap_episodes))
attempt("two pictures swapped", image, ri, table(pictures))
attempt("one bit of the video", video, r, flip_video, rows_too=False)
attempt("an episode removed", video, r, table(lambda t: t[t.episode_index == 0]), rows_too=False)

if "--policy" in sys.argv:  # downloads 200 MB, and simulates slowly without a graphics card
    d, p = start("policy", "rollout", "--strategy.type=episodic", "--policy.path=lerobot/act_aloha_sim_transfer_cube_human", "--policy.device=cpu",
                 "--robot.env.type=aloha", "--robot.env.task=AlohaTransferCube-v0", "--fps=50", "--dataset.fps=50", "--task=transfer", "--dataset.num_episodes=1",
                 "--dataset.episode_time_s=8", "--dataset.reset_time_s=1", MUJOCO_GL=os.environ.get("MUJOCO_GL", "egl"), HF_HUB_DISABLE_TELEMETRY="1")
    expect("lerobot-rollout runs to the end", p.wait() == 0)
    r, rows, files = check(d)
    expect("policy run: complete, rows and files match", (r.status, rows, files) == ("complete", [], []), f"{r.records} records")
    expect("policy run: every decision carries the hash of the weights", '"weights_sha256":"' in open(d + "/run.jsonl").read())
finish()
