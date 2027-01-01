# SPDX-License-Identifier: Apache-2.0
"""A LangChain agent that writes an agreement with another company, for a person to check and send.

    pip install langchain langchain-mcp-adapters        # and Node 20 or newer, for npx
    python langchain_agreement.py

langchain-mcp-adapters needs mcp 1.x, so keep it apart from anything that needs mcp 2.

The agreement tools come from VERNOT's MCP server, so the agent has the same ones as Claude or Codex. As it
stands this needs no account: the agent can only draft. To let it send offers up to a limit you set, add
VERNOT_API_KEY and VERNOT_AGREEMENTS_LIMIT (such as "500.00 USD") to `env`. No tool can raise that limit.

The model is scripted so the file runs as is; swap in your own (see "YOUR MODEL" below).
"""
import asyncio
import json
import os
import shlex

from langchain.agents import create_agent
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage
from langchain_mcp_adapters.client import MultiServerMCPClient

ASK = "Draft an agreement for 20 product photos at 180 USD, done in two weeks."
DRAFT = {"title": "Product photos", "steps": [{"what": "Take 20 product photos on white", "price": "180.00"}], "currency": "USD",
         "days": 14, "for": "Northlight Studio", "company": "Harborlight Cafe"}
command, *args = shlex.split(os.environ.get("VERNOT_MCP", "npx -y @vernotprotocol/mcp"))


class ScriptedModel(GenericFakeChatModel):         # YOUR MODEL: replace with ChatOpenAI(...), ChatAnthropic(...), etc.
    def bind_tools(self, tools, **kw):
        return self


async def main() -> None:
    env = {**os.environ, "VERNOT_AGREEMENTS": "1", "VERNOT_COMPANY": "Harborlight Cafe"}
    client = MultiServerMCPClient({"vernot": {"transport": "stdio", "command": command, "args": args, "env": env}})
    tools = [t for t in await client.get_tools() if t.name in ("vernot_agreement_draft", "vernot_agreement_read")]
    model = ScriptedModel(messages=iter([
        AIMessage(content="", tool_calls=[{"name": "vernot_agreement_draft", "args": DRAFT, "id": "call_1"}]),
        AIMessage(content="The draft is ready."),
    ]))
    out = await create_agent(model, tools).ainvoke({"messages": [("user", ASK)]})
    answer = out["messages"][-2].content           # what the tool said: the link for the person
    print(out["messages"][-1].content, json.loads(answer if isinstance(answer, str) else answer[0]["text"])["link"])


asyncio.run(main())
