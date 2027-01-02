// SPDX-License-Identifier: Apache-2.0
/**
 * Cross-language check for the A2A wrappers over real HTTP (tests/test_a2a_interop.py runs it).
 *   npx tsx kit/vernot-py/scripts/a2a-interop.ts server <case>        -> a TypeScript agent behind withVernotA2A; prints {"url"}
 *   npx tsx kit/vernot-py/scripts/a2a-interop.ts client <case> <url>  -> a TypeScript client (vernotFetch) calling <url>
 * <case> is a comma list: hybrid (composite keys), json (SJ1 wire), grant (the client carries a person's grant),
 * check (the agent requires a grant), wrongto (the client addresses another key).
 * The agent speaks A2A 1.0 JSON-RPC: SendMessage, SendStreamingMessage, GetTask. It answers each request with the
 * signer key_id it was told about in the vernot-signer-key-id header, so a test can see the header arrived.
 */
import { createServer } from "node:http";
import { createIdentity, publicRecord } from "../../../src/vernot/sdk";
import { issueGrant } from "../../../src/vernot/delegation";
import { vernotFetch, withVernotA2A } from "../../../src/vernot/wrap/a2a";

const seed = (b: number, n: number) => new Uint8Array(n).fill(b);
type Json = Record<string, any>;

async function keys(flags: Set<string>) {
  const hybrid = flags.has("hybrid");
  const ts = await createIdentity({ hybrid, seed: seed(0x71, hybrid ? 64 : 32) });
  const py = await createIdentity({ hybrid, seed: seed(0x72, hybrid ? 64 : 32) });
  const person = await createIdentity({ seed: seed(0x73, 32) });
  const other = await createIdentity({ seed: seed(0x74, 32) });
  return { ts, py, person, other, peers: [publicRecord(py, "py-agent", "acme"), publicRecord(person, "", "acme")] };
}

/** A small A2A 1.0 agent: quotes the lane it is sent. */
function agent() {
  const tasks = new Map<string, Json>();
  let n = 0;
  return async (req: Request): Promise<Response> => {
    const body = (await req.json()) as Json;
    const signer = req.headers.get("vernot-signer-key-id") ?? "";
    const text = body.params?.message?.parts?.[0]?.text ?? "";
    const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { headers: { "content-type": "application/json" } });
    const id = `task-${++n}`;
    const msg = (t: string, mid: string) => ({ messageId: mid, role: "ROLE_AGENT", parts: [{ text: t }], taskId: id, contextId: "ctx-1" });
    if (body.method === "SendMessage") {
      const task = {
        id, contextId: "ctx-1", status: { state: "TASK_STATE_COMPLETED", message: msg(`done for ${signer.slice(0, 8)}`, `st-${id}`) },
        artifacts: [{ artifactId: "a1", parts: [{ text: `${text} $2.15/mi (ts)` }] }],
        history: [body.params.message],
      };
      tasks.set(id, task);
      return ok({ task });
    }
    if (body.method === "GetTask") {
      const t = tasks.get(body.params?.id);
      return t ? ok(t) : new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32001, message: "task not found" } }), { headers: { "content-type": "application/json" } });
    }
    if (body.method === "SendStreamingMessage") {
      const events = [
        { task: { id, contextId: "ctx-1", status: { state: "TASK_STATE_WORKING" } } },
        { statusUpdate: { taskId: id, contextId: "ctx-1", status: { state: "TASK_STATE_WORKING", message: msg("pricing", `st1-${id}`) } } },
        { artifactUpdate: { taskId: id, contextId: "ctx-1", artifact: { artifactId: "a1", parts: [{ text }] } } },
        { artifactUpdate: { taskId: id, contextId: "ctx-1", artifact: { artifactId: "a1", parts: [{ text: " $2.15/mi (ts)" }] }, append: true, lastChunk: true } },
        { statusUpdate: { taskId: id, contextId: "ctx-1", status: { state: "TASK_STATE_COMPLETED", message: msg(`done for ${signer.slice(0, 8)}`, `st2-${id}`) } } },
      ];
      const sse = events.map((r) => `data: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: r })}\n\n`).join("");
      return new Response(sse, { headers: { "content-type": "text/event-stream" } });
    }
    return ok({});
  };
}

async function server(flags: Set<string>) {
  const k = await keys(flags);
  const handler = withVernotA2A(agent(), {
    identity: k.ts, peers: k.peers, format: flags.has("json") ? "json" : "binary",
    ...(flags.has("check") ? { checkDelegation: { trustedRoots: [k.person.keyId], grantStatus: "off" } } : {}),
  });
  const srv = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers = new Headers();
    for (const [h, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(h, v);
    const out = await handler(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers, body: req.method === "POST" ? Buffer.concat(chunks) : undefined }));
    res.writeHead(out.status, Object.fromEntries(out.headers.entries()));
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  srv.listen(0, "127.0.0.1", () => {
    const a = srv.address() as { port: number };
    process.stdout.write(JSON.stringify({ url: `http://127.0.0.1:${a.port}/` }) + "\n");
  });
  process.stdin.on("end", () => process.exit(0));
  process.stdin.resume();
}

async function client(flags: Set<string>, url: string) {
  const k = await keys(flags);
  const delegation = flags.has("grant") ? [await issueGrant(k.person, { subject: k.ts.keyId, scope: ["a2a:*"] })] : undefined;
  const f = vernotFetch({
    identity: k.ts, peers: k.peers, to: flags.has("wrongto") ? k.other.keyId : k.py.keyId,
    format: flags.has("json") ? "json" : "binary", ...(delegation ? { delegation } : {}),
  });
  let id = 0;
  const rpc = async (method: string, params: Json) => {
    const res = await f(url, { method: "POST", headers: { "content-type": "application/json", "A2A-Version": "1.0" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) return res.json();
    const text = await res.text();
    return text.split(/\r?\n\r?\n/).filter((b) => b.trim()).map((b) => JSON.parse(b.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n")));
  };
  const message = (mid: string) => ({ message: { messageId: mid, role: "ROLE_USER", parts: [{ text: "CHI-DAL" }] } });
  const out: Json = {};
  out.send = await rpc("SendMessage", message(`m-${Date.now()}-1`));
  const taskId = out.send?.result?.task?.id;
  out.get = taskId ? await rpc("GetTask", { id: taskId }) : null;
  out.stream = await rpc("SendStreamingMessage", message(`m-${Date.now()}-2`));
  process.stdout.write(JSON.stringify(out));
}

const [mode, kase = "", url = ""] = process.argv.slice(2);
const flags = new Set(kase.split(",").filter(Boolean));
(mode === "server" ? server(flags) : client(flags, url)).catch((e) => { console.error(e); process.exit(1); });
