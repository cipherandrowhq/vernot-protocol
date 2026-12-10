// SPDX-License-Identifier: Apache-2.0
/**
 * Live cross-language sessions for the MCP and A2A wrappers (tests/test_wire_interop.py runs it).
 * One side runs the TypeScript wrapper, the other the Python wrapper, over a real transport.
 *
 *   npx tsx kit/vernot-py/scripts/wire-interop.ts mcp-server [--format json]
 *       MCP server on stdin/stdout (newline-delimited JSON-RPC) wrapped by withVernot.
 *   npx tsx kit/vernot-py/scripts/wire-interop.ts mcp-client <python> <server.py> [--unsigned] [--format json]
 *       Spawns the Python MCP server and calls it through withVernot; prints what came back.
 *   npx tsx kit/vernot-py/scripts/wire-interop.ts a2a-server
 *       A2A agent over HTTP wrapped by withVernotA2A; prints {"port": n} then serves.
 *   npx tsx kit/vernot-py/scripts/wire-interop.ts a2a-client <url> <send|stream> [--unsigned]
 *       Calls a Python A2A agent through vernotFetch; prints the decoded reply.
 *
 * Keys come from fixed seeds: TypeScript 0x61 x 32, Python 0x62 x 32.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { createIdentity, publicRecord, type WireFormat } from "../../../src/vernot/sdk";
import { withVernot, type McpTransport, type JsonRpcMessage } from "../../../src/vernot/wrap/mcp";
import { vernotFetch, withVernotA2A } from "../../../src/vernot/wrap/a2a";

const seed = (b: number) => new Uint8Array(32).fill(b);
const flag = (name: string) => process.argv.includes(name);
const format = (): WireFormat => (process.argv.includes("--format") && process.argv[process.argv.indexOf("--format") + 1] === "json" ? "json" : "binary");

/** Newline-delimited JSON-RPC over a pair of streams (the MCP stdio transport). */
class LineTransport implements McpTransport {
  onmessage?: (m: JsonRpcMessage) => void;
  onclose?: () => void;
  onerror?: (e: Error) => void;
  constructor(private input: Readable, private output: Writable) {}
  async start() {
    const rl = createInterface({ input: this.input });
    rl.on("line", (l) => { if (l.trim()) this.onmessage?.(JSON.parse(l)); });
    rl.on("close", () => this.onclose?.());
  }
  async send(m: JsonRpcMessage) { this.output.write(JSON.stringify(m) + "\n"); }
  async close() { this.output.end(); }
}

const QUOTE_TOOL = {
  name: "quote", description: "Price a lane",
  inputSchema: { type: "object", properties: { lane: { type: "string" }, miles: { type: "number" } }, required: ["lane", "miles"] },
};

async function mcpServer() {
  const ts = await createIdentity({ seed: seed(0x61) });
  const py = await createIdentity({ seed: seed(0x62) });
  const t = withVernot(new LineTransport(process.stdin, process.stdout), { identity: ts, peers: [publicRecord(py)], format: format() });
  t.onmessage = async (m) => {
    if (m.id === undefined || !m.method) return;
    const p = m.params ?? {};
    let result: Record<string, unknown>;
    if (m.method === "initialize") {
      result = { protocolVersion: p.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "ts-rates", version: "1.0.0" } };
    } else if (m.method === "tools/list") {
      result = { tools: [QUOTE_TOOL] };
    } else if (m.method === "tools/call") {
      const a = (p.arguments ?? {}) as { lane: string; miles: number };
      result = { content: [{ type: "text", text: `ts ran ${p.name}: ${a.lane} $${(2.15 * a.miles).toFixed(2)}` }], isError: false };
    } else if (m.method === "ping") {
      result = {};
    } else {
      await t.send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "method not found" } });
      return;
    }
    await t.send({ jsonrpc: "2.0", id: m.id, result });
  };
  await t.start();
}

async function mcpClient(python: string, serverScript: string) {
  const ts = await createIdentity({ seed: seed(0x61) });
  const py = await createIdentity({ seed: seed(0x62) });
  const child = spawn(python, [serverScript, format()], { stdio: ["pipe", "pipe", "inherit"] });
  const raw = new LineTransport(child.stdout!, child.stdin!);
  const t: McpTransport = flag("--unsigned") ? raw : withVernot(raw, { identity: ts, peers: [publicRecord(py)], to: py.keyId, format: format() });
  const waiting = new Map<number, (m: JsonRpcMessage) => void>();
  t.onmessage = (m) => { if (typeof m.id === "number") waiting.get(m.id)?.(m); };
  await t.start();
  let next = 1;
  const call = (method: string, params: Record<string, unknown> = {}) => new Promise<JsonRpcMessage>((resolve, reject) => {
    const id = next++;
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 20_000);
    waiting.set(id, (m) => { clearTimeout(timer); resolve(m); });
    t.send({ jsonrpc: "2.0", id, method, params }).catch(reject);
  });
  const init = await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ts-client", version: "1.0.0" } });
  await t.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const list = await call("tools/list");
  const res = await call("tools/call", { name: "quote", arguments: { lane: "CHI-DAL", miles: 100 } });
  child.kill();
  console.log(JSON.stringify({ init: init.result ?? init.error, list: list.result ?? list.error, call: res.result ?? res.error }));
}

const AGENT_EVENTS = [
  { kind: "status-update", taskId: "t1", contextId: "c1", final: false,
    status: { state: "working", message: { kind: "message", messageId: "s1", role: "ROLE_AGENT", parts: [{ text: "pricing" }] } } },
  { kind: "artifact-update", taskId: "t1", contextId: "c1", append: false, lastChunk: false, artifact: { artifactId: "a1", parts: [{ text: "line 1" }] } },
  { kind: "artifact-update", taskId: "t1", contextId: "c1", append: true, lastChunk: true, artifact: { artifactId: "a1", parts: [{ text: "line 2" }] } },
  { kind: "status-update", taskId: "t1", contextId: "c1", final: true,
    status: { state: "completed", message: { kind: "message", messageId: "s2", role: "ROLE_AGENT", parts: [{ text: "done" }] } } },
];

async function agent(req: Request): Promise<Response> {
  const body = (await req.json()) as { id: number; method: string; params: { message: { parts: { text: string }[] } } };
  const text = body.params.message.parts[0].text;
  if (body.method === "message/send") {
    const task = {
      kind: "task", id: "t1", contextId: "c1",
      status: { state: "completed", message: { kind: "message", messageId: "r1", role: "ROLE_AGENT", parts: [{ text: `ts quote for ${text}: $2.15/mi` }] } },
      artifacts: [{ artifactId: "a1", parts: [{ data: { rate_per_mile: 2.15 } }] }],
    };
    return Response.json({ jsonrpc: "2.0", id: body.id, result: task });
  }
  const sse = AGENT_EVENTS.map((r) => `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: r })}\n\n`).join("");
  return new Response(sse, { headers: { "content-type": "text/event-stream" } });
}

async function a2aServer() {
  const ts = await createIdentity({ seed: seed(0x61) });
  const py = await createIdentity({ seed: seed(0x62) });
  const handle = withVernotA2A(agent, { identity: ts, peers: [publicRecord(py)] });
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    const out = await handle(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers, body: Buffer.concat(chunks) }));
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  server.listen(0, "127.0.0.1", () => {
    const addr = server.address();
    console.log(JSON.stringify({ port: typeof addr === "object" && addr ? addr.port : 0 }));
  });
  process.stdin.on("end", () => server.close(() => process.exit(0)));
  process.stdin.resume();
}

async function a2aClient(url: string, mode: string) {
  const ts = await createIdentity({ seed: seed(0x61) });
  const py = await createIdentity({ seed: seed(0x62) });
  const f = flag("--unsigned") ? fetch : vernotFetch({ identity: ts, peers: [publicRecord(py)], to: py.keyId });
  const method = mode === "stream" ? "message/stream" : "message/send";
  const req = { jsonrpc: "2.0", id: 7, method, params: { message: { kind: "message", messageId: "m-ts-1", role: "ROLE_USER", parts: [{ text: "CHI-DAL" }] } } };
  const res = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
  const text = await res.text();
  if (mode === "stream") {
    const events = text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)));
    console.log(JSON.stringify({ status: res.status, events }));
  } else {
    console.log(JSON.stringify({ status: res.status, body: JSON.parse(text) }));
  }
}

async function main() {
  const [mode, a, b] = process.argv.slice(2);
  if (mode === "mcp-server") return mcpServer();
  if (mode === "mcp-client") return mcpClient(a, b);
  if (mode === "a2a-server") return a2aServer();
  if (mode === "a2a-client") return a2aClient(a, b);
  throw new Error(`unknown mode ${mode}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
