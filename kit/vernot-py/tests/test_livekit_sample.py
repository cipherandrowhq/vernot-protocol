# SPDX-License-Identifier: Apache-2.0
"""The agent printed on vernot.dev/livekit.html and in the LiveKit post, run through LiveKit's own schema builder and shutdown callbacks."""
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

pytest.importorskip("livekit.agents")
from livekit.agents import JobContext, RunContext
from livekit.agents.llm import ToolContext
from livekit.agents.llm.utils import prepare_function_arguments

from vernot import load_trail, public_record, verify_trail

SAMPLE = Path(__file__).parents[3] / "site/vernot/content/code/livekit-agent.py"
pytestmark = pytest.mark.skipif(not SAMPLE.exists(), reason="the website is not in this checkout")


async def test_the_sample_agent_builds_its_tools_and_seals_the_trail_when_the_call_ends(monkeypatch):
    monkeypatch.setenv("VERNOT_AGENT_SEED", "11" * 32)
    spec = importlib.util.spec_from_file_location("livekit_sample", SAMPLE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    started = {}

    class Session:
        def __init__(self, **kw): pass
        async def start(self, *, room, agent): started["agent"] = agent
        async def generate_reply(self, **kw): pass

    monkeypatch.setattr(mod, "AgentSession", Session)
    monkeypatch.setattr(mod, "inference", SimpleNamespace(STT=lambda *a, **k: None, LLM=lambda *a, **k: None, TTS=lambda *a, **k: None))
    ctx = SimpleNamespace(job=SimpleNamespace(id=f"vernot-sample-{id(started)}"), room=None, _shutdown_callbacks=[])
    ctx.add_shutdown_callback = lambda f: JobContext.add_shutdown_callback(ctx, f)
    await mod.support(ctx)

    tool = started["agent"].tools[0]
    params = ToolContext([tool]).parse_function_tools("openai")[0]["function"]["parameters"]["properties"]
    assert set(params) == {"order"}  # what the model is asked for: no RunContext
    a, kw = prepare_function_arguments(fnc=tool, json_arguments=json.dumps({"order": "4417"}), call_ctx=MagicMock(spec=RunContext, function_call=MagicMock(call_id="c1")))
    assert (await tool(*a, **kw))["status"] == "shipped"

    path = Path(f"/tmp/{ctx.job.id}.jsonl")
    try:
        for callback in ctx._shutdown_callbacks:
            await callback("the caller hung up")  # as LiveKit does
        report = verify_trail(load_trail(str(path)), [public_record(mod.me)], require_sealed=True)
        assert report.ok and report.records == 3
    finally:
        path.unlink(missing_ok=True)
