# SPDX-License-Identifier: Apache-2.0
"""The callback handler re-exported here still signs a LangGraph run end to end."""
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from langchain.agents import create_agent
from vernot import Vernot, create_identity, public_record

from langchain_vernot import VernotCallbackHandler, load_trail, verify_trail

ME = create_identity()
PEERS = [public_record(ME)]


class ToolModel(GenericFakeChatModel):
    def bind_tools(self, tools, **kw):
        return self


def test_handler_trail_verifies(tmp_path):
    @tool
    def ping(x: str) -> str:
        """Echo."""
        return x

    msgs = iter([AIMessage(content="", tool_calls=[{"name": "ping", "args": {"x": "hi"}, "id": "c1"}]), AIMessage(content="done")])
    path = str(tmp_path / "t.jsonl")
    h = VernotCallbackHandler(Vernot(ME, PEERS), path=path)
    create_agent(ToolModel(messages=msgs), [ping]).invoke({"messages": [("user", "go")]}, config={"callbacks": [h]})
    h.flush()
    assert verify_trail(load_trail(path), PEERS).ok
