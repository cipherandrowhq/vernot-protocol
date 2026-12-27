import json

from bedrock_agentcore.runtime import BedrockAgentCoreApp
from strands import Agent, tool
from vernot import Vernot, load_or_create_identity, public_record
from vernot.agentcore import VernotAgentCoreTrails

# the agent's signing key, made on the first run
me = load_or_create_identity()
peers = [public_record(me)]
# the public half, for whoever checks the record
with open("agent-key.json", "w") as f:
    json.dump(peers[0].to_json(), f)

app = BedrockAgentCoreApp()
# one record per session
trails = VernotAgentCoreTrails(Vernot(me, peers), dir="trails")


@tool
def restart_service(name: str) -> str:
    """Restart one service."""
    return f"{name} restarted"


@app.entrypoint
def invoke(payload, context):
    agent = Agent(tools=[restart_service], hooks=[trails.hooks(context)])
    return {"result": str(agent(payload["prompt"]))}


if __name__ == "__main__":
    app.run()
