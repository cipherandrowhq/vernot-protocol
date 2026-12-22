"""Isaac Lab's cart-pole on a CPU, through EvidenceEnv."""
import time

import gymnasium as gym
import isaaclab_tasks  # noqa: F401
import torch
from common import Run, count, expect, finish
from isaaclab_tasks.utils import parse_env_cfg

from vernot_evidence.isaac import EvidenceEnv

N = 300
cfg = parse_env_cfg("Isaac-Cartpole-Direct", device="cpu", num_envs=4, overrides=["physics=newton_mjwarp"])
plain = gym.make("Isaac-Cartpole-Direct", cfg=cfg)
run = Run("cartpole")
env = EvidenceEnv(plain, run.rec, model={"name": "random"}, env_ids=[0, 3], keep=run.mcap)
torch.manual_seed(0)
env.reset()


def steps(e):
    t, done = time.perf_counter(), 0
    for _ in range(N):
        *_, terminated, truncated, _ = e.step(2 * torch.rand(4, 1) - 1)
        done += int((terminated | truncated)[0])
    return (time.perf_counter() - t) / N * 1000, done


steps(plain)  # warm up
without, _ = steps(plain)
signed, done = steps(env)
without = min(without, steps(plain)[0])
r = run.report()
expect("complete, nothing failed to record", r.status == "complete" and env.tap.errors == 0, f"{r.records} records")
expect("every step of both copies", all(count(r, f"env{i}/{s}") == N for i in (0, 3) for s in ("action", "reward", "terminated", "truncated")))
expect("one decision per action", len(run.decisions()) == 2 * N)
expect("kept payloads match", run.payload_problems(r) == [])
print(f"     {signed:.2f} ms a step signed, {without:.2f} ms without; episodes ended: {done}")
finish()
