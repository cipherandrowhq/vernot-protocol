import json
import time

from google import genai
from google.genai import types
from vernot import Trail, Vernot, load_or_create_identity, public_record
from vernot.gemini import vernot_gemini_tools

# the agent's signing key, made on the first run
me = load_or_create_identity()
peers = [public_record(me)]
# the public half, for whoever checks the record
with open("agent-key.json", "w") as f:
    json.dump(peers[0].to_json(), f)
trail = Trail(Vernot(me, peers), path=f"trail-{int(time.time())}.jsonl")


def add_expense(vendor: str, amount: float) -> dict:
    """File one expense, in dollars."""
    return {"vendor": vendor, "amount": amount, "filed": True}


answer = genai.Client().models.generate_content(
    model="gemini-3.8-flash",
    contents="File a 42 dollar expense for City Taxi.",
    config=types.GenerateContentConfig(
        tools=vernot_gemini_tools([add_expense], trail)
    ),
)
# the final answer, signed too
trail.output(answer.text)
# signs a closing record, so a missing ending shows
trail.seal()
print(answer.text)
