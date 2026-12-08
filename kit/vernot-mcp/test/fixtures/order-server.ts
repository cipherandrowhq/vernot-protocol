// SPDX-License-Identifier: Apache-2.0
// A plain MCP server that knows nothing about VERNOT, for the run tests.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "orders", version: "0" });
server.registerTool("place_order", { inputSchema: { sku: z.string(), qty: z.number() } }, async ({ sku, qty }) =>
  ({ content: [{ type: "text" as const, text: `ordered ${qty} x ${sku}` }] }));
server.registerTool("fail", { inputSchema: {} }, async () => ({ content: [{ type: "text" as const, text: "nope" }], isError: true }));
await server.connect(new StdioServerTransport());
