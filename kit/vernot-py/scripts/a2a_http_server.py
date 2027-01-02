# SPDX-License-Identifier: Apache-2.0
"""A Python A2A agent (a2a-sdk, JSON-RPC) behind VernotA2AMiddleware, for the cross-language checks.

    python a2a_http_server.py <case>     -> prints {"url": ...}, serves until stdin closes

<case> is the same comma list scripts/a2a-interop.ts takes. Keys come from the same fixed seeds. The agent
names the signer key_id the middleware passed it (vernot-signer-key-id), so a test can see it arrived.
"""
import asyncio
import json
import socket
import sys

import uvicorn
from a2a.helpers.proto_helpers import (
    new_task_from_user_message, new_text_artifact_update_event, new_text_status_update_event,
)
from a2a.server.agent_execution import AgentExecutor
from a2a.server.request_handlers import DefaultRequestHandler
from a2a.server.routes import create_jsonrpc_routes
from a2a.server.tasks import InMemoryTaskStore
from a2a.types import AgentCapabilities, AgentCard, AgentInterface, AgentSkill, TaskState
from starlette.applications import Starlette

from vernot import Vernot, create_identity, public_record
from vernot.a2a import SIGNER_HEADERS, VernotA2AMiddleware
from vernot.delegation import DelegationPolicy


def keys(flags):
    hybrid = "hybrid" in flags
    n = 64 if hybrid else 32
    return (create_identity(hybrid, bytes([0x71]) * n), create_identity(hybrid, bytes([0x72]) * n),
            create_identity(False, bytes([0x73]) * 32))


class Signer:
    """Raw ASGI layer between the middleware and the app: remembers the signer header of each request."""

    def __init__(self, app):
        self.app, self.last = app, ""

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http":
            hdrs = dict((k.decode().lower(), v.decode()) for k, v in scope.get("headers", []))
            self.last = hdrs.get(SIGNER_HEADERS["keyId"], "")
        await self.app(scope, receive, send)


class Rates(AgentExecutor):
    def __init__(self, signer):
        self.signer = signer

    async def execute(self, ctx, q):
        lane = ctx.get_user_input()
        task = ctx.current_task or new_task_from_user_message(ctx.message)
        await q.enqueue_event(task)
        await q.enqueue_event(new_text_status_update_event(task.id, task.context_id, TaskState.TASK_STATE_WORKING, "pricing"))
        await q.enqueue_event(new_text_artifact_update_event(task.id, task.context_id, "quote", lane, artifact_id="a1"))
        await q.enqueue_event(new_text_artifact_update_event(task.id, task.context_id, "quote", " $2.15/mi (py)", append=True,
                                                             last_chunk=True, artifact_id="a1"))
        await q.enqueue_event(new_text_status_update_event(task.id, task.context_id, TaskState.TASK_STATE_COMPLETED,
                                                           f"done for {self.signer.last[:8]}"))

    async def cancel(self, ctx, q):
        pass


async def main(flags):
    ts, py, person = keys(flags)
    v = Vernot(py, [public_record(ts, "ts-agent", "acme"), public_record(person, "", "acme")], format="json" if "json" in flags else "binary")
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    url = f"http://127.0.0.1:{sock.getsockname()[1]}/"
    card = AgentCard(name="rates", description="Lane rates", version="1",
                     supported_interfaces=[AgentInterface(protocol_binding="JSONRPC", url=url, protocol_version="1.0")],
                     capabilities=AgentCapabilities(streaming=True), default_input_modes=["text/plain"], default_output_modes=["text/plain"],
                     skills=[AgentSkill(id="quote", name="quote", description="Quote a lane", tags=["rates"])])
    signer = Signer(None)
    signer.app = Starlette(routes=create_jsonrpc_routes(DefaultRequestHandler(Rates(signer), InMemoryTaskStore(), card), "/"))
    policy = DelegationPolicy(trusted_roots=[person.key_id], grant_status="off") if "check" in flags else None
    app = VernotA2AMiddleware(signer, v, check_delegation=policy)
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    while not server.started:
        await asyncio.sleep(0.02)
    print(json.dumps({"url": url}), flush=True)
    await asyncio.get_running_loop().run_in_executor(None, sys.stdin.read)
    server.should_exit = True
    await task


if __name__ == "__main__":
    asyncio.run(main(set(filter(None, (sys.argv[1] if len(sys.argv) > 1 else "").split(",")))))
