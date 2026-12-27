import asyncio
import json
import time

from google.adk.agents import LlmAgent
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types
from vernot import Trail, Vernot, load_or_create_identity, public_record
from vernot.adk import VernotAdkPlugin

# the agent's signing key, made on the first run
me = load_or_create_identity()
peers = [public_record(me)]
# the public half, for whoever checks the record
with open("agent-key.json", "w") as f:
    json.dump(peers[0].to_json(), f)
trail = Trail(Vernot(me, peers), path=f"trail-{int(time.time())}.jsonl")


def book_room(room: str, hour: int) -> dict:
    """Book a meeting room for one hour, on the 24 hour clock."""
    return {"room": room, "hour": hour, "booked": True}


agent = LlmAgent(
    name="office",
    model="gemini-3.8-flash",
    instruction="You book meeting rooms.",
    tools=[book_room],
)


async def main():
    sessions = InMemorySessionService()
    session = await sessions.create_session(app_name="office", user_id="sam")
    runner = Runner(
        agent=agent,
        app_name="office",
        session_service=sessions,
        plugins=[VernotAdkPlugin(trail=trail)],
    )
    ask = types.Content(
        role="user", parts=[types.Part(text="Book the Oak room at 15.")]
    )
    async for event in runner.run_async(
        user_id="sam", session_id=session.id, new_message=ask
    ):
        if event.is_final_response() and event.content:
            print(event.content.parts[0].text)
    # signs a closing record, so a missing ending shows
    trail.seal()


asyncio.run(main())
