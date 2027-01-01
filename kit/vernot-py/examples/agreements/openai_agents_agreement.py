# SPDX-License-Identifier: Apache-2.0
"""An OpenAI Agents SDK agent that writes an agreement with another company, for a person to check and send.

    pip install "openai-agents>=0.26"        # and Node 20 or newer, for npx
    python openai_agents_agreement.py

The agreement tools come from VERNOT's MCP server, so the agent has the same ones as Claude or Codex. As it
stands this needs no account: the agent can only draft. To let it send offers up to a limit you set, add
VERNOT_API_KEY and VERNOT_AGREEMENTS_LIMIT (such as "500.00 USD") to `env`. No tool can raise that limit.

The model is scripted so the file runs as is; to use a real one, delete `model=` and set OPENAI_API_KEY.
"""
import asyncio
import json
import os
import shlex

from agents import Agent, Runner, set_tracing_disabled
from agents.items import ModelResponse
from agents.mcp import MCPServerStdio, create_static_tool_filter
from agents.models.interface import Model
from agents.usage import Usage
from openai.types.responses import ResponseFunctionToolCall, ResponseOutputMessage, ResponseOutputText

set_tracing_disabled(True)                         # remove this line to keep the SDK's own traces
ASK = "Draft an agreement for 20 product photos at 180 USD, done in two weeks."
DRAFT = {"title": "Product photos", "steps": [{"what": "Take 20 product photos on white", "price": "180.00"}], "currency": "USD",
         "days": 14, "for": "Northlight Studio", "company": "Harborlight Cafe"}
command, *args = shlex.split(os.environ.get("VERNOT_MCP", "npx -y @vernotprotocol/mcp"))


class Scripted(Model):                             # stands in for the model so no key is needed
    async def get_response(self, system_instructions, input, *a, **kw):
        done = [i for i in input if i.get("type") == "function_call_output"] if isinstance(input, list) else []
        if not done:
            out = ResponseFunctionToolCall(type="function_call", name="vernot_agreement_draft", arguments=json.dumps(DRAFT), call_id="c1", id="c1")
        else:
            answer = done[-1]["output"]
            answer = json.loads(answer if isinstance(answer, str) else answer[0]["text"])
            out = ResponseOutputMessage(id="m", type="message", role="assistant", status="completed", content=[
                ResponseOutputText(type="output_text", text=f"Check it and send it here: {answer['link']}", annotations=[])])
        return ModelResponse(output=[out], usage=Usage(), response_id=None)

    def stream_response(self, *a, **kw):
        raise NotImplementedError


async def main() -> None:
    env = {**os.environ, "VERNOT_AGREEMENTS": "1", "VERNOT_COMPANY": "Harborlight Cafe"}
    only = create_static_tool_filter(allowed_tool_names=["vernot_agreement_draft", "vernot_agreement_read"])
    async with MCPServerStdio(params={"command": command, "args": args, "env": env}, tool_filter=only, client_session_timeout_seconds=60) as vernot:
        agent = Agent(name="buyer", instructions="Draft agreements. A person sends them.", mcp_servers=[vernot], model=Scripted())
        print((await Runner.run(agent, ASK)).final_output)


asyncio.run(main())
