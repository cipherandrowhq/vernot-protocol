# SPDX-License-Identifier: Apache-2.0
"""A Python MCP server on stdio wrapped by with_vernot, for scripts/wire-interop.ts mcp-client.
Keys from fixed seeds: this server 0x62 x 32, the TypeScript client 0x61 x 32.

    python scripts/mcp_stdio_server.py [binary|json]
"""
import sys

import anyio
from mcp.server.mcpserver import MCPServer
from mcp.server.stdio import stdio_server

from vernot import Vernot, create_identity, public_record
from vernot.mcp import with_vernot


async def main(fmt: str) -> None:
    me, ts = create_identity(seed=bytes([0x62]) * 32), create_identity(seed=bytes([0x61]) * 32)
    v = Vernot(me, [public_record(ts)], format=fmt)  # type: ignore[arg-type]
    server = MCPServer("py-rates")

    @server.tool()
    def quote(lane: str, miles: float) -> str:
        """Price a lane."""
        return f"py ran quote: {lane} ${2.15 * miles:.2f}"

    low = server._lowlevel_server  # noqa: SLF001
    async with stdio_server() as (read, write):
        async with with_vernot(read, write, v) as (r, w):
            await low.run(r, w, low.create_initialization_options())


if __name__ == "__main__":
    anyio.run(main, sys.argv[1] if len(sys.argv) > 1 else "binary")
