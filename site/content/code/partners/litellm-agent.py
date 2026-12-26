import json
import time

import litellm
from vernot import Trail, Vernot, load_or_create_identity, public_record
from vernot.litellm import VernotLogger

# the agent's signing key, made on the first run
me = load_or_create_identity()
peers = [public_record(me)]
# the public half, for whoever checks the record
with open("agent-key.json", "w") as f:
    json.dump(peers[0].to_json(), f)
trail = Trail(Vernot(me, peers), path=f"trail-{int(time.time())}.jsonl")

litellm.callbacks = [VernotLogger(trail=trail)]

answer = litellm.completion(
    model="openai/gpt-4.1-mini",
    messages=[
        {
            "role": "user",
            "content": "Reply with one word: is 17 a prime number?",
        }
    ],
)
print(answer.choices[0].message.content)

# LiteLLM reports each call just after it returns
time.sleep(1)
# signs a closing record, so a missing ending shows
trail.seal()
