/**
 * Every wrapper with every key type, with and without a delegation grant. In memory, no network.
 * Wrappers: SDK (binary, json), MCP tools/call, A2A message/send, gateway (json, mcp, a2a routes).
 * Key types: ML-DSA-44, composite ML-DSA-44+Ed25519, ML-DSA-44 in KMS, ML-DSA-65, ML-DSA-87, SLH-DSA-SHAKE-128f.
 * Add a row here when a wrapper or key type is added.
 */
import { describe, it, expect } from "vitest";
import { createIdentity, kmsIdentity, publicRecord, vernot, type VernotIdentity } from "../sdk";
import { withVernot, VERNOT_ERROR_CODE, type McpTransport, type JsonRpcMessage } from "../wrap/mcp";
import { vernotFetch, withVernotA2A } from "../wrap/a2a";
import { issueGrant } from "../delegation";
import { createGateway } from "../gateway/gateway";
import { MockKms } from "../kms/mockKms";
import { awsKmsSigner } from "../kms/awsKms";
import type { VernotJ } from "../core";

type Kind = "ML-DSA-44" | "composite" | "kms" | "ML-DSA-65" | "ML-DSA-87" | "SLH-DSA-SHAKE-128f";
const KINDS: Kind[] = ["ML-DSA-44", "composite", "kms", "ML-DSA-65", "ML-DSA-87", "SLH-DSA-SHAKE-128f"];

let kmsN = 0;
async function make(kind: Kind): Promise<VernotIdentity> {
  if (kind === "composite") return createIdentity({ hybrid: true });
  if (kind === "ML-DSA-65" || kind === "ML-DSA-87" || kind === "SLH-DSA-SHAKE-128f") return createIdentity({ alg: kind });
  if (kind === "kms") {
    const creds = { accessKeyId: "A", secretAccessKey: "S" };
    const mock = new MockKms({ region: "us-east-1", credentials: creds });
    const alias = `alias/m${kmsN++}`;
    mock.createKey(alias);
    return kmsIdentity(await awsKmsSigner({ keyId: alias, region: "us-east-1", credentials: creds, endpoint: "https://kms.mock.test/", fetch: mock.fetch }));
  }
  return createIdentity();
}

const msg = (n: number): VernotJ => ({
  id: `req_${n.toString(16).padStart(12, "0")}`, type: "agent_message", content: "book 40 pallets CHI-DAL",
  confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "",
});

function link() {
  type End = McpTransport & { peer?: End };
  const mk = (): End => {
    const e: End = { async start() {}, async close() {}, async send(m) { const x = JSON.parse(JSON.stringify(m)); queueMicrotask(() => e.peer!.onmessage?.(x)); } };
    return e;
  };
  const a = mk(), b = mk();
  a.peer = b; b.peer = a;
  return { ct: a, st: b };
}

/** client signs, server verifies; a person (issuer) may grant the client a capped transfer. */
async function cast(client: Kind, server: Kind, issuer: Kind) {
  const [c, s, p] = await Promise.all([make(client), make(server), make(issuer)]);
  const peers = [publicRecord(c, "bot", "acme"), publicRecord(s, "bank", "bank"), publicRecord(p, "jane", "acme")];
  return { c, s, p, peers };
}

async function grantFor(p: VernotIdentity, subject: string, field: string) {
  return issueGrant(p, { subject, principal: "did:web:acme.com:users:jane", scope: ["mcp:tool:transfer_funds", "a2a:task_request"], caveats: [{ type: "max", field, value: 1000 }] });
}

async function mcp(t: Awaited<ReturnType<typeof cast>>, amount: number, delegated: boolean) {
  const { ct, st } = link();
  const grant = delegated ? [await grantFor(t.p, t.c.keyId, "/amount")] : undefined;
  const c = withVernot(ct, { identity: t.c, peers: t.peers, to: t.s.keyId, delegation: grant });
  const s = withVernot(st, { identity: t.s, peers: t.peers, ...(delegated ? { checkDelegation: { trustedRoots: [t.p.keyId] } } : {}) });
  const ran: unknown[] = [];
  s.onmessage = (m) => {
    if (m.method !== "tools/call") return;
    ran.push((m.params as { arguments: unknown }).arguments);
    void s.send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "sent" }] } });
  };
  const got = new Promise<JsonRpcMessage>((resolve) => { c.onmessage = resolve; });
  await c.send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "transfer_funds", arguments: { amount } } });
  return { reply: await got, ran };
}

async function a2a(t: Awaited<ReturnType<typeof cast>>, amount: number, delegated: boolean) {
  const seen: unknown[] = [];
  const handler = async (req: Request) => {
    const body = await req.json() as { id: number; params: { message: { parts: unknown[] } } };
    seen.push(body.params.message.parts);
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { message: { messageId: "r1", role: "ROLE_AGENT", parts: [{ text: "ok" }] } } });
  };
  const grant = delegated ? [await grantFor(t.p, t.c.keyId, "/parts/0/data/amount")] : undefined;
  const server = withVernotA2A(handler, { identity: t.s, peers: t.peers, ...(delegated ? { checkDelegation: { trustedRoots: [t.p.keyId] } } : {}) });
  const f = vernotFetch({ identity: t.c, peers: t.peers, to: t.s.keyId, delegation: grant }, async (i, init) => server(new Request(String(i), init)));
  const res = await f("https://bank.example/a2a", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "message/send", params: { message: { messageId: `m_${"1".repeat(32)}`, role: "ROLE_USER", parts: [{ data: { amount }, mediaType: "application/json" }] } } }),
  });
  return { body: await res.json() as { error?: { data?: { vernot?: string } }; result?: { message?: { parts?: unknown[] } } }, seen };
}

describe.each(KINDS)("client key %s", (client) => {
  describe.each(KINDS)("server key %s", (server) => {
    it("SDK: binary and json envelopes verify both ways", async () => {
      const t = await cast(client, server, "ML-DSA-44");
      for (const format of ["binary", "json"] as const) {
        const vc = vernot({ identity: t.c, peers: t.peers, format });
        const vs = vernot({ identity: t.s, peers: t.peers, format });
        expect(await vs.verify(await vc.sign(msg(format === "binary" ? 1 : 2), t.s.keyId), { anySender: true })).toMatchObject({ verified: true, keyId: t.c.keyId });
        expect(await vc.verify(await vs.sign(msg(format === "binary" ? 3 : 4), t.c.keyId), { anySender: true })).toMatchObject({ verified: true, keyId: t.s.keyId });
      }
    });

    it("MCP tools/call: signed call and signed result", async () => {
      const t = await cast(client, server, "ML-DSA-44");
      const { reply, ran } = await mcp(t, 10, false);
      expect(reply.error).toBeUndefined();
      expect(ran).toEqual([{ amount: 10 }]);
    });

    it("A2A message/send: signed request and signed reply", async () => {
      const t = await cast(client, server, "ML-DSA-44");
      const { body, seen } = await a2a(t, 10, false);
      expect(body.error).toBeUndefined();
      expect(seen).toHaveLength(1);
    });

    it("gateway: json, mcp and a2a routes carry signed traffic", async () => {
      const t = await cast(client, server, "ML-DSA-44");
      const TOKEN = "tok";
      const seen: string[] = [];
      const services: Record<string, (r: Request) => Promise<Response>> = {
        "http://svc.internal/json": async (r) => { seen.push("json"); return Response.json(await r.json()); },
        "http://svc.internal/mcp": async (r) => {
          const m = await r.json() as { id: number };
          seen.push("mcp");
          return Response.json({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "ok" }] } });
        },
        "http://svc.internal/a2a": async (r) => {
          const m = await r.json() as { id: number };
          seen.push("a2a");
          return Response.json({ jsonrpc: "2.0", id: m.id, result: { messageId: "m_reply", role: "ROLE_AGENT", parts: [{ text: "ok" }] } });
        },
      };
      let gwB: (r: Request) => Promise<Response> = async () => new Response(null, { status: 500 });
      const net = async (input: string | URL | Request, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(String(input), init);
        return req.url.startsWith("https://gw-b.example/") ? gwB(req) : services[req.url](req);
      };
      const kinds = ["json", "mcp", "a2a"] as const;
      gwB = createGateway({ identity: t.s, peers: t.peers, localToken: TOKEN, fetch: net,
        routes: kinds.map((k) => ({ name: k, kind: k, direction: "in" as const, url: `http://svc.internal/${k}` })) });
      const gwA = createGateway({ identity: t.c, peers: t.peers, localToken: TOKEN, fetch: net,
        routes: kinds.map((k) => ({ name: k, kind: k, direction: "out" as const, url: `https://gw-b.example/in/${k}`, peer: t.s.keyId })) });
      const post = (path: string, body: unknown) => gwA(new Request(`http://gw.local${path}`, {
        method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
      expect((await post("/out/json", { lane: "CHI-DAL" })).status).toBe(200);
      const call = await (await post("/out/mcp", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "q", arguments: { lane: "x" } } })).json() as { result?: unknown; error?: unknown };
      expect(call.error).toBeUndefined();
      const sent = await (await post("/out/a2a", { jsonrpc: "2.0", id: 3, method: "message/send", params: { message: { messageId: `m_${"2".repeat(32)}`, role: "ROLE_USER", parts: [{ text: "hi" }] } } })).json() as { result?: unknown; error?: unknown };
      expect(sent.error).toBeUndefined();
      expect(seen).toEqual(["json", "mcp", "a2a"]);
    });
  });

  describe.each(KINDS)("grant issuer key %s", (issuer) => {
    it("MCP: a call inside the grant runs; one over the cap never reaches the tool", async () => {
      const t = await cast(client, "ML-DSA-44", issuer);
      const ok = await mcp(t, 500, true);
      expect(ok.reply.error).toBeUndefined();
      expect(ok.ran).toEqual([{ amount: 500 }]);
      const over = await mcp(t, 5000, true);
      expect(over.reply.error).toMatchObject({ code: VERNOT_ERROR_CODE, message: "vernot: delegation_caveat" });
      expect(over.ran).toEqual([]);
    });

    it("A2A: a task inside the grant is accepted; one over the cap is refused", async () => {
      const t = await cast(client, "ML-DSA-44", issuer);
      const ok = await a2a(t, 900, true);
      expect(ok.body.error).toBeUndefined();
      expect(ok.seen).toHaveLength(1);
      const over = await a2a(t, 1900, true);
      expect(over.body.error?.data?.vernot).toBe("delegation_caveat");
      expect(over.seen).toHaveLength(0);
    });
  });
});
