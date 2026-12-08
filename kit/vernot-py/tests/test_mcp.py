# SPDX-License-Identifier: Apache-2.0
"""with_vernot around the real MCP Python SDK: a signed tool call reaches the tool, an unsigned one does not."""
import anyio
import pytest
from mcp.client.session import ClientSession
from mcp.server.mcpserver import MCPServer
from mcp.shared.memory import create_client_server_memory_streams

from vernot import Vernot, create_identity, public_record
from vernot.mcp import with_vernot


def make_server(calls):
    server = MCPServer("rates")

    @server.tool()
    def quote(lane: str, miles: float) -> str:
        calls.append((lane, miles))
        return f"{lane}: ${2.15 * miles:.2f}"

    return server._lowlevel_server  # noqa: SLF001


async def run(client_v, server_v, to, sign_client=True, tamper=None):
    calls = []
    low = make_server(calls)
    async with create_client_server_memory_streams() as ((c_read, c_write), (s_read, s_write)):
        async with anyio.create_task_group() as tg:
            async def serve():
                async with with_vernot(s_read, s_write, server_v) as (r, w):
                    await low.run(r, w, low.create_initialization_options())
            tg.start_soon(serve)
            if tamper:
                c_write = tamper(c_write)
            if sign_client:
                cm = with_vernot(c_read, c_write, client_v, to=to)
            else:
                from contextlib import asynccontextmanager

                @asynccontextmanager
                async def plain():
                    yield c_read, c_write
                cm = plain()
            async with cm as (r, w):
                async with ClientSession(r, w) as session:
                    await session.initialize()
                    try:
                        # tools/list is signed too, so a refusal can come here, before any call.
                        tools = await session.list_tools()
                        assert [t.name for t in tools.tools] == ["quote"]
                        res = await session.call_tool("quote", {"lane": "CHI-DAL", "miles": 100})
                        out = ("ok", res)
                    except AssertionError:
                        raise
                    except Exception as e:  # McpError on refusal
                        out = ("error", e)
            tg.cancel_scope.cancel()
    return out, calls


@pytest.mark.parametrize("fmt", ["binary", "json"])
@pytest.mark.parametrize("hybrid", [False, True])
async def test_signed_call_round_trip(fmt, hybrid):
    c, s = create_identity(), create_identity(hybrid=hybrid)
    peers = [public_record(c), public_record(s)]
    (kind, res), calls = await run(Vernot(c, peers, format=fmt), Vernot(s, peers, format=fmt), s.key_id)
    assert kind == "ok", res
    assert calls == [("CHI-DAL", 100)]
    assert res.content[0].text == "CHI-DAL: $215.00"
    assert res.meta and "vernot/envelope" in res.meta


async def test_unsigned_call_is_refused_and_tool_never_runs():
    c, s = create_identity(), create_identity()
    peers = [public_record(c), public_record(s)]
    (kind, err), calls = await run(Vernot(c, peers), Vernot(s, peers), s.key_id, sign_client=False)
    assert kind == "error" and "vernot: signature_required" in str(err)
    assert calls == []


async def test_unknown_client_key_is_refused():
    c, s, stranger = create_identity(), create_identity(), create_identity()
    (kind, err), calls = await run(Vernot(c, [public_record(c), public_record(s)]), Vernot(s, [public_record(s), public_record(stranger)]), s.key_id)
    assert kind == "error" and "key_unknown" in str(err)
    assert calls == []


async def test_reply_from_wrong_server_is_refused():
    c, s, other = create_identity(), create_identity(), create_identity()
    peers = [public_record(c), public_record(s), public_record(other)]
    # The client expects `other`, so the call is addressed to it and the real server refuses it as not for it.
    (kind, err), calls = await run(Vernot(c, peers), Vernot(s, peers), other.key_id)
    assert kind == "error" and "recipient_mismatch" in str(err)
    assert calls == []


class _Tamper:
    """A path attacker: changes the plain arguments of a signed tools/call."""

    def __init__(self, inner):
        self.inner = inner

    async def send(self, item):
        m = item.message
        if getattr(m, "method", None) == "tools/call":
            m.params["arguments"]["miles"] = 1000
        await self.inner.send(item)

    async def aclose(self):
        await self.inner.aclose()

    def close(self):
        self.inner.close()


async def test_changed_arguments_are_refused():
    c, s = create_identity(), create_identity()
    peers = [public_record(c), public_record(s)]
    (kind, err), calls = await run(Vernot(c, peers), Vernot(s, peers), s.key_id, tamper=_Tamper)
    assert kind == "error" and "binding_mismatch" in str(err)
    assert calls == []
