// SPDX-License-Identifier: Apache-2.0
/**
 * Cross-language check for the MCP wrappers over real stdio (tests/test_mcp_interop.py runs it).
 *   npx tsx kit/vernot-py/scripts/mcp-interop.ts server <case>           -> a TypeScript MCP server wrapped with withVernot
 *   npx tsx kit/vernot-py/scripts/mcp-interop.ts client <case> <cmd...>  -> a TypeScript client (withVernot) driving <cmd>
 * <case> is a comma list: hybrid (composite keys), json (SJ1 wire), grant (the client carries a person's grant),
 * check (the server requires a grant), wrongto (the client addresses another key).
 * Identities come from fixed seeds so both sides derive the same keys.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { createIdentity, publicRecord } from "../../../src/vernot/sdk";
import { issueGrant } from "../../../src/vernot/delegation";
import { withVernot, type JsonRpcMessage, type McpTransport } from "../../../src/vernot/wrap/mcp";

const seed = (b: number, n: number) => new Uint8Array(n).fill(b);

/** Newline-delimited JSON-RPC, the MCP stdio framing. */
class LineTransport implements McpTransport {
  onclose?: () => void;
  onerror?: (e: Error) => void;
  onmessage?: (m: JsonRpcMessage) => void;
  constructor(private input: Readable, private output: Writable) {}
  async start() {
    const rl = createInterface({ input: this.input });
    rl.on("line", (l) => { if (l.trim()) this.onmessage?.(JSON.parse(l)); });
    rl.on("close", () => this.onclose?.());
  }
  async send(m: JsonRpcMessage) { this.output.write(JSON.stringify(m) + "\n"); }
  async close() { this.output.end(); }
}

async function keys(flags: Set<string>) {
  const hybrid = flags.has("hybrid");
  const ts = await createIdentity({ hybrid, seed: seed(0x61, hybrid ? 64 : 32) });
  const py = await createIdentity({ hybrid, seed: seed(0x62, hybrid ? 64 : 32) });
  const person = await createIdentity({ seed: seed(0x63, 32) });
  const other = await createIdentity({ seed: seed(0x64, 32) });
  return { ts, py, person, other, peers: [publicRecord(py, "py-agent", "acme"), publicRecord(person, "", "acme")] };
}

async function server(flags: Set<string>) {
  const k = await keys(flags);
  const t = withVernot(new LineTransport(process.stdin, process.stdout), {
    identity: k.ts, peers: k.peers, format: flags.has("json") ? "json" : "binary",
    ...(flags.has("check") ? { checkDelegation: { trustedRoots: [k.person.keyId], grantStatus: "off" } } : {}),
  });
  const reply = (id: JsonRpcMessage["id"], result: Record<string, unknown>) => t.send({ jsonrpc: "2.0", id, result });
  t.onerror = (e) => process.stderr.write(`ts server: ${e.message}\n`);
  t.onmessage = (m) => {
    if (m.id === undefined) return; // notifications
    const p = (m.params ?? {}) as Record<string, any>;
    switch (m.method) {
      case "initialize":
        return reply(m.id, { protocolVersion: p.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: "ts-rates", version: "1" } });
      case "tools/list":
        return reply(m.id, { tools: [{ name: "quote", description: "Quote a lane", inputSchema: { type: "object", properties: { lane: { type: "string" }, miles: { type: "number" } } } }] });
      case "tools/call":
        return reply(m.id, { content: [{ type: "text", text: `${p.arguments.lane}: $${(2.15 * p.arguments.miles).toFixed(2)} (ts)` }], isError: false });
      case "resources/read":
        return reply(m.id, { contents: [{ uri: p.uri, mimeType: "text/plain", text: "lanes: CHI-DAL café ✓" }] });
      default:
        return reply(m.id, {});
    }
  };
  await t.start();
}

async function client(flags: Set<string>, cmd: string[]) {
  const k = await keys(flags);
  const child = spawn(cmd[0], cmd.slice(1), { stdio: ["pipe", "pipe", "inherit"] });
  const delegation = flags.has("grant") ? [await issueGrant(k.person, { subject: k.ts.keyId, scope: ["mcp:tool:quote"] })] : undefined;
  const t = withVernot(new LineTransport(child.stdout!, child.stdin!), {
    identity: k.ts, peers: k.peers, to: flags.has("wrongto") ? k.other.keyId : k.py.keyId,
    format: flags.has("json") ? "json" : "binary", ...(delegation ? { delegation } : {}),
  });
  let next = 1;
  const waiting = new Map<unknown, (m: JsonRpcMessage) => void>();
  t.onmessage = (m) => { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } };
  t.onerror = (e) => process.stderr.write(`ts client: ${e.message}\n`);
  await t.start();
  const call = (method: string, params: Record<string, unknown> = {}) => new Promise<JsonRpcMessage>((resolve, reject) => {
    const id = next++;
    waiting.set(id, resolve);
    setTimeout(() => reject(new Error(`timeout on ${method}`)), 20_000).unref();
    t.send({ jsonrpc: "2.0", id, method, params }).catch(reject);
  });
  const out: Record<string, unknown> = {};
  out.initialize = await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ts-client", version: "1" } });
  await t.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  out.list = await call("tools/list");
  out.call = await call("tools/call", { name: "quote", arguments: { lane: "CHI-DAL", miles: 100 } });
  out.read = await call("resources/read", { uri: "rates://lanes" });
  process.stdout.write(JSON.stringify(out));
  child.stdin!.end();
  child.kill();
}

const [mode, kase = "", ...rest] = process.argv.slice(2);
const flags = new Set(kase.split(",").filter(Boolean));
(mode === "server" ? server(flags) : client(flags, rest)).catch((e) => { console.error(e); process.exit(1); });
