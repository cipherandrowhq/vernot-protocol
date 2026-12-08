# SPDX-License-Identifier: Apache-2.0
"""The A2A wrappers around the real a2a-sdk client and server (JSON-RPC binding, A2A 1.0)."""
import json

import httpx
import pytest

pytest.importorskip("a2a")
from starlette.applications import Starlette  # noqa: E402

from a2a.client import ClientConfig, ClientFactory  # noqa: E402
from a2a.helpers.proto_helpers import (  # noqa: E402
    new_task_from_user_message, new_text_artifact_update_event, new_text_message, new_text_status_update_event,
)
from a2a.server.agent_execution import AgentExecutor  # noqa: E402
from a2a.server.request_handlers import DefaultRequestHandler  # noqa: E402
from a2a.server.routes import create_jsonrpc_routes  # noqa: E402
from a2a.server.tasks import InMemoryTaskStore  # noqa: E402
from a2a.types import (  # noqa: E402
    AgentCapabilities, AgentCard, AgentInterface, AgentSkill, Role, SendMessageRequest, TaskState,
)

from vernot import Vernot, create_identity, public_record  # noqa: E402
from vernot.a2a import VernotA2AMiddleware, VernotA2ATransport  # noqa: E402
from vernot.bindings import META_KEY  # noqa: E402

CARD = AgentCard(name="rates", description="Lane rates", version="1",
                 supported_interfaces=[AgentInterface(protocol_binding="JSONRPC", url="http://agent.test/", protocol_version="1.0")],
                 capabilities=AgentCapabilities(streaming=True), default_input_modes=["text/plain"], default_output_modes=["text/plain"],
                 skills=[AgentSkill(id="quote", name="quote", description="Quote a lane", tags=["rates"])])


class Rates(AgentExecutor):
    def __init__(self, seen):
        self.seen = seen

    async def execute(self, ctx, q):
        self.seen.append(ctx.get_user_input())
        task = ctx.current_task or new_task_from_user_message(ctx.message)
        await q.enqueue_event(task)
        await q.enqueue_event(new_text_status_update_event(task.id, task.context_id, TaskState.TASK_STATE_WORKING, "pricing"))
        await q.enqueue_event(new_text_artifact_update_event(task.id, task.context_id, "quote", "CHI-DAL", artifact_id="a1"))
        await q.enqueue_event(new_text_artifact_update_event(task.id, task.context_id, "quote", " $2.15/mi", append=True,
                                                             last_chunk=True, artifact_id="a1"))
        await q.enqueue_event(new_text_status_update_event(task.id, task.context_id, TaskState.TASK_STATE_COMPLETED, "done"))

    async def cancel(self, ctx, q):
        pass


class Wire(httpx.AsyncBaseTransport):
    """Records requests; optionally rewrites the agent's reply bytes."""

    def __init__(self, inner, edit=None):
        self.inner, self.edit, self.requests = inner, edit, []

    async def handle_async_request(self, request):
        self.requests.append(json.loads(request.content))
        res = await self.inner.handle_async_request(request)
        if not self.edit:
            return res
        raw = self.edit((await res.aread()).decode()).encode()
        return httpx.Response(res.status_code, headers=[(k, v) for k, v in res.headers.raw if k.lower() != b"content-length"], content=raw)


async def run(streaming, hybrid=False, edit=None, sign=True):
    c, s = create_identity(), create_identity(hybrid=hybrid)
    cv, sv = Vernot(c, [public_record(s)]), Vernot(s, [public_record(c)])
    seen = []
    app = VernotA2AMiddleware(Starlette(routes=create_jsonrpc_routes(DefaultRequestHandler(Rates(seen), InMemoryTaskStore(), CARD), "/")), sv)
    wire = Wire(httpx.ASGITransport(app=app), edit)
    http = httpx.AsyncClient(transport=VernotA2ATransport(cv, to=s.key_id, inner=wire) if sign else wire)
    client = ClientFactory(ClientConfig(httpx_client=http, streaming=streaming)).create(CARD)
    events = []
    async for ev in client.send_message(SendMessageRequest(message=new_text_message("CHI-DAL", role=Role.ROLE_USER))):
        events.append(ev)
    await http.aclose()
    return events, seen, wire.requests


@pytest.mark.parametrize("hybrid", [False, True])
async def test_streaming(hybrid):
    events, seen, reqs = await run(True, hybrid)
    assert reqs[0]["method"] == "SendStreamingMessage" and META_KEY in reqs[0]["params"]["message"]["metadata"]
    assert seen == ["CHI-DAL"]
    arts = [e.artifact_update.artifact for e in events if e.HasField("artifact_update")]
    assert [a.parts[0].text for a in arts] == ["CHI-DAL", " $2.15/mi"]
    assert all(META_KEY in a.metadata for a in arts)
    assert events[-1].status_update.status.message.parts[0].text == "done"


async def test_send():
    events, seen, reqs = await run(False)
    assert reqs[0]["method"] == "SendMessage" and seen == ["CHI-DAL"]
    task = events[0].task
    assert task.status.state == TaskState.TASK_STATE_COMPLETED and META_KEY in task.status.message.metadata


async def test_unsigned_client_never_reaches_the_agent():
    with pytest.raises(Exception, match="signature_required"):
        await run(False, sign=False)


async def test_edited_stream_is_refused():
    with pytest.raises(Exception, match="binding_mismatch"):
        await run(True, edit=lambda raw: raw.replace("$2.15", "$1.15"))


async def test_dropped_stream_event_is_refused():
    def drop(raw):
        blocks = [b for b in raw.replace("\r\n", "\n").split("\n\n") if b.strip()]
        return "\n\n".join(b for b in blocks if "pricing" not in b) + "\n\n"
    with pytest.raises(Exception, match="binding_mismatch"):
        await run(True, edit=drop)
