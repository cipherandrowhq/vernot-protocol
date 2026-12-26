import asyncio
import os

from livekit.agents import Agent, AgentServer, AgentSession, JobContext
from livekit.agents import RunContext, cli, inference
from vernot import Vernot, create_identity, public_record
from vernot.livekit import VernotLiveKit

me = create_identity(seed=bytes.fromhex(os.environ["VERNOT_AGENT_SEED"]))
server = AgentServer()


async def lookup_order(context: RunContext, order: str) -> dict:
    """Look up an order by its number."""
    return {"order": order, "status": "shipped"}


@server.rtc_session(agent_name="support")
async def support(ctx: JobContext):
    path = f"/tmp/{ctx.job.id}.jsonl"
    vk = VernotLiveKit(Vernot(me, [public_record(me)]), path=path)

    async def finish():
        await asyncio.to_thread(vk.close)  # signs the closing record
        # copy the file at `path` to your own storage here

    ctx.add_shutdown_callback(finish)

    session = AgentSession(
        stt=inference.STT("deepgram/nova-3"),
        llm=inference.LLM("openai/gpt-4.1-mini"),
        tts=inference.TTS("deepgram/aura-2", voice="apollo"),
    )
    await session.start(
        room=ctx.room,
        agent=Agent(
            instructions="You help callers with their orders.",
            tools=[vk.tool(lookup_order)],
        ),
    )
    await session.generate_reply(instructions="Greet the caller and offer help.")


if __name__ == "__main__":
    cli.run_app(server)
