# SPDX-License-Identifier: Apache-2.0
"""Signed resources/read around the real MCP Python SDK (spec 6.4, "Resource reads")."""
from contextlib import asynccontextmanager

import anyio
import pytest
from mcp.client.session import ClientSession
from mcp.server.mcpserver import MCPServer
from mcp.shared.memory import create_client_server_memory_streams

from vernot import Vernot, create_identity, public_record
from vernot.bindings import bind_resource_read, resource_read_message
from vernot.mcp import with_vernot

URI = "rates://chi-dal"


def make_server(reads, text):
    server = MCPServer("rates")

    @server.resource(URI, mime_type="application/json")
    def chi_dal() -> str:
        reads.append(URI)
        return text

    @server.resource("vernot://keys/public", mime_type="application/json")
    def keys() -> str:
        return "{}"

    return server._lowlevel_server  # noqa: SLF001


@asynccontextmanager
async def plain(r, w):
    yield r, w


async def read(client_v, server_v, to, uri=URI, sign_client=True, sign_server=True, text='{"rate":2.15}'):
    reads = []
    low = make_server(reads, text)
    async with create_client_server_memory_streams() as ((c_read, c_write), (s_read, s_write)):
        async with anyio.create_task_group() as tg:
            async def serve():
                async with (with_vernot(s_read, s_write, server_v) if sign_server else plain(s_read, s_write)) as (r, w):
                    await low.run(r, w, low.create_initialization_options())
            tg.start_soon(serve)
            async with (with_vernot(c_read, c_write, client_v, to=to) if sign_client else plain(c_read, c_write)) as (r, w):
                async with ClientSession(r, w) as session:
                    await session.initialize()
                    try:
                        out = ("ok", await session.read_resource(uri))
                    except Exception as e:  # McpError on refusal
                        out = ("error", e)
            tg.cancel_scope.cancel()
    return out, reads


@pytest.mark.parametrize("fmt", ["binary", "json"])
@pytest.mark.parametrize("hybrid", [False, True])
async def test_signed_read_round_trip(fmt, hybrid):
    c, s = create_identity(), create_identity(hybrid=hybrid)
    peers = [public_record(c), public_record(s)]
    (kind, res), reads = await read(Vernot(c, peers, format=fmt), Vernot(s, peers, format=fmt), s.key_id)
    assert kind == "ok", res
    assert res.contents[0].text == '{"rate":2.15}' and reads == [URI]
    assert res.meta and "vernot/envelope" in res.meta


async def test_large_contents_signed_by_digest():
    c, s = create_identity(), create_identity()
    peers = [public_record(c), public_record(s)]
    big = "x" * 70_000
    (kind, res), _ = await read(Vernot(c, peers), Vernot(s, peers), s.key_id, text=big)
    assert kind == "ok", res
    assert res.contents[0].text == big


async def test_unsigned_read_refused_but_key_document_served():
    c, s = create_identity(), create_identity()
    peers = [public_record(c), public_record(s)]
    (kind, err), reads = await read(Vernot(c, peers), Vernot(s, peers), s.key_id, sign_client=False)
    assert kind == "error" and "vernot: signature_required" in str(err) and reads == []
    (kind, res), _ = await read(Vernot(c, peers), Vernot(s, peers), s.key_id, uri="vernot://keys/public", sign_client=False)
    assert kind == "ok", res


async def test_unsigned_answer_refused():
    c, s = create_identity(), create_identity()
    peers = [public_record(c), public_record(s)]
    (kind, err), _ = await read(Vernot(c, peers), Vernot(s, peers), s.key_id, sign_server=False)
    assert kind == "error" and "vernot: signature_required" in str(err)


def test_read_binding():
    msg = resource_read_message(URI, "read_1", "2026-12-06T10:30:00.000Z")
    assert bind_resource_read({"uri": URI}, msg) == (True, URI)
    assert bind_resource_read({"uri": "file:///secrets"}, msg) == (False, "binding_mismatch")
    assert bind_resource_read({"uri": URI}, {**msg, "metadata": {}}) == (False, "binding_mismatch")
    assert bind_resource_read({"uri": URI}, msg, "BQE") == (False, "invalid_message")
