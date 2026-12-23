# SPDX-License-Identifier: Apache-2.0
"""Isaac Lab adapter: sign what a policy observed, the action it took and what the simulator answered.

    env = gym.make("Isaac-Cartpole-Direct", cfg=cfg)
    env = EvidenceEnv(env, rec, model={"name": "cartpole-ppo", "version": "12"})
    ...                                                    # train, evaluate or replay as usual
    env.close(); rec.close()

EvidenceEnv is a Gymnasium wrapper, so it works on any Gymnasium environment. Isaac Lab runs many copies of a robot at
once; copy 0 is recorded unless you pass env_ids=. The first record says how many there were and which were recorded.
Put it on the outside, after wrappers that change observations or actions, to sign what the policy itself saw.

Isaac Lab starts a finished copy again inside the same step, so the observation after a "done" belongs to the new
episode. For a robot running Isaac ROS, or Isaac Sim publishing ROS 2 topics, use vernot_evidence.ros2.
"""
from __future__ import annotations

from typing import Any, Iterable, Optional, Union

import gymnasium as gym

from ._tap import McapStore, Tap
from .core import EvidenceRecorder

__all__ = ["EvidenceEnv"]


def _leaves(prefix: str, x: Any) -> Any:
    """(name, array) for each array in nested observation dicts and tuples."""
    if isinstance(x, dict):
        for k in x:
            yield from _leaves(f"{prefix}.{k}", x[k])
    elif isinstance(x, tuple):
        for i, v in enumerate(x):
            yield from _leaves(f"{prefix}.{i}", v)
    else:
        yield prefix, x


class EvidenceEnv(gym.Wrapper):
    def __init__(self, env: Any, rec: EvidenceRecorder, *, model: Optional[dict[str, Any]] = None,
                 env_ids: Iterable[int] = (0,), keep: Union[str, McapStore, None] = None) -> None:
        super().__init__(env)
        self.tap = Tap(rec, keep)
        self._model = dict(model or {"name": "not given"})
        n = getattr(env.unwrapped, "num_envs", None) or getattr(env, "num_envs", None)
        self._ids: list[Optional[int]] = [None]
        if n is not None:
            self._ids = sorted(set(int(i) for i in env_ids))  # type: ignore[assignment]
            if not self._ids or self._ids[0] < 0 or self._ids[-1] >= n:  # type: ignore[operator]
                raise ValueError(f"env_ids must be between 0 and {n - 1}")
        spec = getattr(env, "spec", None)
        self._seen: dict[Optional[int], list[Any]] = {i: [] for i in self._ids}
        self.tap.put("env", {"task": getattr(spec, "id", None) or type(env.unwrapped).__name__, "copies": n or 1,
                             "recorded": [i or 0 for i in self._ids]})

    def _name(self, i: Optional[int], what: str) -> str:
        return what if i is None else f"env{i}/{what}"

    def _record(self, i: Optional[int], what: str, x: Any) -> list[Any]:
        """Copies only this robot's row off the GPU."""
        out = []
        for name, v in _leaves(self._name(i, what), x):
            try:
                out.append(self.tap.put(name, v if i is None else v[i]))
            except Exception as e:  # not one row per copy
                self.tap._failed(name, e)
        return out

    def _observed(self, obs: Any) -> None:
        for i in self._ids:
            self._seen[i] = self._record(i, "observation", obs)

    def reset(self, **kw: Any) -> Any:
        obs, info = self.env.reset(**kw)
        self.tap.put("env.reset", {"seed": kw.get("seed")})
        self._observed(obs)
        return obs, info

    def step(self, action: Any) -> Any:
        for i in self._ids:
            for name, v in _leaves(self._name(i, "action"), action):
                try:
                    self.tap.order(name, v if i is None else v[i], context=self._seen[i], model=self._model)
                except Exception as e:
                    self.tap._failed(name, e)
        try:
            obs, reward, terminated, truncated, info = self.env.step(action)
        except BaseException as e:
            self.tap.put("env.error", {"call": "step", "error": f"{type(e).__name__}: {e}"})
            raise
        self._observed(obs)
        for i in self._ids:
            for what, v in (("reward", reward), ("terminated", terminated), ("truncated", truncated)):
                self._record(i, what, v)
        return obs, reward, terminated, truncated, info
