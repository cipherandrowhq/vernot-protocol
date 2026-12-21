# SPDX-License-Identifier: Apache-2.0
"""VernotPipecat inside a real Pipecat pipeline: PipelineTask + PipelineRunner, a real LLMContext with its aggregators,
and Pipecat's own function-call machinery. The model is scripted (no provider, no audio): it asks for one tool, then
answers from the tool result. Not a live voice call."""
import asyncio
import re

import pytest

pytest.importorskip("pipecat")
from pipecat.frames.frames import (EndFrame, FunctionCallFromLLM, LLMFullResponseEndFrame, LLMFullResponseStartFrame, LLMRunFrame,
                                   LLMTextFrame, TranscriptionFrame, TTSStoppedFrame, TTSTextFrame)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.task import PipelineTask
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import LLMContextAggregatorPair
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.services.llm_service import LLMService

from vernot import Stamper, Vernot, create_identity, public_record
from vernot.pipecat import VernotPipecat
from vernot.record import verify_record

from _framework_helpers import assert_ok, by_kind, json_v
from _trail_helpers import FakeStampService


class ScriptedLLM(LLMService):
    """First run: call lookup_balance. Later runs: answer with whatever the tool returned."""

    def __init__(self, **kw):
        super().__init__(**kw)
        self.runs = 0

    async def process_frame(self, frame, direction):
        await super().process_frame(frame, direction)
        from pipecat.frames.frames import LLMContextFrame
        if isinstance(frame, LLMContextFrame):
            self.runs += 1
            await self.push_frame(LLMFullResponseStartFrame())
            if self.runs == 1:
                await self.run_function_calls([FunctionCallFromLLM(
                    function_name="lookup_balance", tool_call_id="call_1", arguments={"account": "A-17"},
                    context=frame.context)])
            else:
                last = frame.context.messages[-1]
                await self.push_frame(LLMTextFrame(f"Your balance is {str(last.get('content')).strip(chr(34))}"))
            await self.push_frame(LLMFullResponseEndFrame())
        else:
            await self.push_frame(frame, direction)


class Sink(FrameProcessor):
    def __init__(self):
        super().__init__()
        self.said = []

    async def process_frame(self, frame, direction):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMTextFrame):
            self.said.append(frame.text)
        await self.push_frame(frame, direction)


async def test_tool_call_is_signed_in_a_running_pipeline():
    vp = VernotPipecat(json_v(), redactable=False)
    llm = ScriptedLLM()
    seen = []

    async def lookup_balance(params):
        seen.append(dict(params.arguments))
        await params.result_callback("120 dollars")

    vp.register(llm, {"lookup_balance": lookup_balance})
    ctx = LLMContext([{"role": "user", "content": "What is my balance on A-17?"}])
    agg = LLMContextAggregatorPair(ctx)
    sink = Sink()
    task = PipelineTask(Pipeline([agg.user(), llm, sink, agg.assistant()]))

    async def go():
        await task.queue_frames([LLMRunFrame()])
        await asyncio.sleep(1.0)
        await task.queue_frame(EndFrame())

    await asyncio.wait_for(asyncio.gather(PipelineRunner(handle_sigint=False).run(task), go()), timeout=30)
    vp.close()
    assert seen == [{"account": "A-17"}]
    assert any("120 dollars" in s for s in sink.said), sink.said
    assert_ok(vp.trail.records)
    k = by_kind(vp.trail.records)
    assert k["tool_call"][0]["arguments"] == {"account": "A-17"}
    assert k["tool_result"][0]["output"] == "120 dollars"


class FakeTTS(FrameProcessor):
    """Stands in for a TTS service: turns the model's text into the frames a real one pushes downstream."""

    async def process_frame(self, frame, direction):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMTextFrame):
            await self.push_frame(TTSTextFrame(frame.text, "sentence"), direction)
        elif isinstance(frame, LLMFullResponseEndFrame):
            await self.push_frame(TTSStoppedFrame(), direction)
        await self.push_frame(frame, direction)


async def test_spoken_turns_are_stamped_as_a_blind_bundle_from_a_running_pipeline():
    agent = create_identity()
    svc = FakeStampService()
    stamper = Stamper("https://api.test", "test-key", signer_public_key=agent.public_key, mode="inline", post=svc)
    vp = VernotPipecat(Vernot(agent, [public_record(agent)], format="binary"), stamper=stamper, call_id="call7",
                       stamp_scope="conversation")
    llm = ScriptedLLM()

    async def lookup_balance(params):
        await params.result_callback("120 dollars")

    vp.register(llm, {"lookup_balance": lookup_balance})
    agg = LLMContextAggregatorPair(LLMContext([{"role": "user", "content": "What is my balance?"}]))
    task = PipelineTask(Pipeline([agg.user(), llm, FakeTTS(), agg.assistant()]), observers=[vp.observer()])

    async def go():
        await task.queue_frame(TranscriptionFrame(text="What is my balance?", user_id="u", timestamp="t"))
        await task.queue_frames([LLMRunFrame()])
        await asyncio.sleep(1.0)
        await task.queue_frame(EndFrame())

    await asyncio.wait_for(asyncio.gather(PipelineRunner(handle_sigint=False).run(task), go()), timeout=30)
    vp.close()
    rec = vp.record
    assert rec and rec["error"] is None
    assert re.fullmatch(r"Caller: What is my balance\?\nAgent: Your balance is 120 dollars\nsalt:[0-9a-f]{32}",
                        rec["files"]["call7-transcript.txt"]), rec["files"]
    assert verify_record(rec["bundle"], rec["files"], [public_record(agent)]).ok
    assert "balance" not in str(rec["bundle"])  # hashes and names only
