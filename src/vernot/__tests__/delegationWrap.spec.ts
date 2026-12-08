/** Delegation grants through the MCP and A2A wrappers (spec 12.8). In-memory, no network. */
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { withVernot, VERNOT_ERROR_CODE, type McpTransport, type JsonRpcMessage } from "../wrap/mcp";
import { vernotFetch, withVernotA2A } from "../wrap/a2a";
import { issueGrant, type DelegationGrant } from "../delegation";

const T0 = Date.parse("2026-12-06T10:00:00.000Z");
const now = () => T0 + 1000;

function link() {
  type End = McpTransport & { peer?: End };
  const mk = (): End => {
    const e: End = {
      async start() {}, async close() {},
      async send(m) { const x = JSON.parse(JSON.stringify(m)); queueMicrotask(() => e.peer!.onmessage?.(x)); },
    };
    return e;
  };
  const a = mk(), b = mk();
  a.peer = b; b.peer = a;
  return { ct: a, st: b };
}

async function cast(field = "/amount") {
  const jane = await createIdentity({ hybrid: true });
  const bot = await createIdentity();
  const bank = await createIdentity();
  const peers = [publicRecord(jane, "jane", "acme"), publicRecord(bot, "bot", "acme"), publicRecord(bank, "bank", "bank")];
  const grant = await issueGrant(jane, {
    subject: bot.keyId, principal: "did:web:acme.com:users:jane", scope: ["mcp:tool:transfer_funds", "a2a:task_request"],
    caveats: [{ type: "max", field, value: 1000 }], now: () => T0,
  });
  return { jane, bot, bank, peers, grant };
}

async function mcpCall(opts: { grant?: DelegationGrant[]; required?: boolean; args: Record<string, unknown>; name?: string }) {
  const { jane, bot, bank, peers, grant } = await cast();
  const { ct, st } = link();
  const c = withVernot(ct, { identity: bot, peers, to: bank.keyId, now, delegation: opts.grant ?? [grant] });
  const s = withVernot(st, { identity: bank, peers, now, checkDelegation: { trustedRoots: [jane.keyId], required: opts.required } });
  const ran: unknown[] = [];
  s.onmessage = (m) => {
    if (m.method !== "tools/call") return;
    ran.push((m.params as { arguments: unknown }).arguments);
    void s.send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "sent" }] } });
  };
  const got = new Promise<JsonRpcMessage>((resolve) => { c.onmessage = resolve; });
  await c.send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: opts.name ?? "transfer_funds", arguments: opts.args } });
  return { reply: await got, ran };
}

describe("MCP server checks the person's grant", () => {
  it("runs a call inside the grant", async () => {
    const { reply, ran } = await mcpCall({ args: { amount: 500 } });
    expect(reply.error).toBeUndefined();
    expect(ran).toEqual([{ amount: 500 }]);
  });

  it("refuses a call over the limit, and the tool never runs", async () => {
    const { reply, ran } = await mcpCall({ args: { amount: 5000 } });
    expect(reply.error).toMatchObject({ code: VERNOT_ERROR_CODE, message: "vernot: delegation_caveat" });
    expect(ran).toEqual([]);
  });

  it("refuses a tool outside the scope", async () => {
    const { reply, ran } = await mcpCall({ args: { amount: 1 }, name: "close_account" });
    expect(reply.error?.message).toBe("vernot: delegation_scope");
    expect(ran).toEqual([]);
  });

  it("refuses a call with no grant by default", async () => {
    const { reply, ran } = await mcpCall({ args: { amount: 1 }, grant: [] });
    expect(reply.error?.message).toBe("vernot: delegation_required");
    expect(ran).toEqual([]);
  });
});

describe("A2A agent checks the person's grant", () => {
  async function send(parts: unknown[], withGrant = true) {
    const { jane, bot, bank, peers, grant } = await cast("/parts/0/data/amount");
    const seen: unknown[] = [];
    const handler = async (req: Request) => {
      const body = await req.json() as { id: number; params: { message: { parts: unknown[] } } };
      seen.push(body.params.message.parts);
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { message: { messageId: "r1", role: "ROLE_AGENT", parts: [{ text: "ok" }] } } });
    };
    const server = withVernotA2A(handler, { identity: bank, peers, now, checkDelegation: { trustedRoots: [jane.keyId] } });
    const f = vernotFetch({ identity: bot, peers, to: bank.keyId, now, delegation: withGrant ? [grant] : undefined }, async (i, init) => server(new Request(String(i), init)));
    const res = await f("https://bank.example/a2a", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "message/send", params: { message: { messageId: `m_${"1".repeat(32)}`, role: "ROLE_USER", parts } } }),
    });
    return { body: await res.json() as { error?: { data?: { vernot?: string } }; result?: unknown }, seen };
  }

  it("accepts a task inside the grant; caveats read the signed parts", async () => {
    const { body, seen } = await send([{ data: { amount: 900 }, mediaType: "application/json" }]);
    expect(body.error).toBeUndefined();
    expect(seen).toHaveLength(1);
  });

  it("refuses one over the limit before the agent sees it", async () => {
    const { body, seen } = await send([{ data: { amount: 1900 }, mediaType: "application/json" }]);
    expect(body.error?.data?.vernot).toBe("delegation_caveat");
    expect(seen).toHaveLength(0);
  });

  it("refuses a task with no grant", async () => {
    const { body, seen } = await send([{ text: "hi" }], false);
    expect(body.error?.data?.vernot).toBe("delegation_required");
    expect(seen).toHaveLength(0);
  });
});
