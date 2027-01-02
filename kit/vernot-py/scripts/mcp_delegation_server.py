# SPDX-License-Identifier: Apache-2.0
"""A Python MCP server over stdio, wrapped with with_vernot, for the cross-language checks.

    python mcp_delegation_server.py <case>

<case> is the same comma list scripts/mcp-interop.ts takes. Keys come from the same fixed seeds.
"""
import sys

import anyio
from mcp.server.mcpserver import MCPServer
from mcp.server.stdio import stdio_server

from vernot import Vernot, create_identity, public_record
from vernot.delegation import DelegationPolicy
from vernot.mcp import with_vernot


def keys(flags):
    hybrid = "hybrid" in flags
    n = 64 if hybrid else 32
    ts = create_identity(hybrid, bytes([0x61]) * n)
    py = create_identity(hybrid, bytes([0x62]) * n)
    person = create_identity(False, bytes([0x63]) * 32)
    return ts, py, person


async def main(flags):
    ts, py, person = keys(flags)
    v = Vernot(py, [public_record(ts, "ts-agent", "acme"), public_record(person, "", "acme")], format="json" if "json" in flags else "binary")
    server = MCPServer("py-rates")

    @server.tool()
    def quote(lane: str, miles: float) -> str:
        return f"{lane}: ${2.15 * miles:.2f} (py)"

    @server.resource("rates://lanes")
    def lanes() -> str:
        return "lanes: CHI-DAL café ✓"

    low = server._lowlevel_server  # noqa: SLF001
    policy = DelegationPolicy(trusted_roots=[person.key_id], grant_status="off") if "check" in flags else None
    async with stdio_server() as (r, w):
        async with with_vernot(r, w, v, check_delegation=policy) as (r2, w2):
            await low.run(r2, w2, low.create_initialization_options())


if __name__ == "__main__":
    anyio.run(main, set(filter(None, (sys.argv[1] if len(sys.argv) > 1 else "").split(","))))
