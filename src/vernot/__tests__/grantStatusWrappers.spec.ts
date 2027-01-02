/** A cancelled grant reaches the MCP and A2A wrappers (spec 12.8.1). No network. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { ARCHIVE_LEDGER, DELEGATION_META_KEY, checkMessageDelegation, encodeChain, issueGrant, type DelegationPolicy } from "../delegation";
import { StaticKeyResolver } from "../verifier";
import { withVernot, type JsonRpcMessage, type McpTransport } from "../wrap/mcp";
import { vernotFetch, withVernotA2A } from "../wrap/a2a";

type Status = DelegationPolicy["grantStatus"];
const urls: string[] = [];
beforeEach(() => { urls.length = 0; vi.stubGlobal("fetch", async (u: string) => { urls.push(String(u)); throw new TypeError("offline"); }); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function cast() {
  const jane = await createIdentity(), bot = await createIdentity(), bank = await createIdentity();
  const peers = [publicRecord(jane, "jane", "acme"), publicRecord(bot, "bot", "acme"), publicRecord(bank, "bank", "bank")];
  return { jane, bot, bank, peers, grant: await issueGrant(jane, { subject: bot.keyId, scope: ["*"] }) };
}

async function mcp(grantStatus: Status) {
  const { jane, bot, bank, peers, grant } = await cast();
  type End = McpTransport & { peer?: End };
  const end = (): End => { const e: End = { async start() {}, async close() {}, async send(m) { const x = JSON.parse(JSON.stringify(m)); queueMicrotask(() => e.peer!.onmessage?.(x)); } }; return e; };
  const a = end(), b = end(); a.peer = b; b.peer = a;
  const c = withVernot(a, { identity: bot, peers, to: bank.keyId, delegation: [grant] });
  const s = withVernot(b, { identity: bank, peers, checkDelegation: { trustedRoots: [jane.keyId], grantStatus } });
  let ran = 0;
  s.onmessage = (m) => { ran++; void s.send({ jsonrpc: "2.0", id: m.id, result: { content: [] } }); };
  const got = new Promise<JsonRpcMessage>((done) => { c.onmessage = done; });
  await c.send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pay", arguments: {} } });
  return { why: (await got).error?.message, ran };
}

async function a2a(grantStatus: Status) {
  const { jane, bot, bank, peers, grant } = await cast();
  let ran = 0;
  const server = withVernotA2A(async () => { ran++; return Response.json({ jsonrpc: "2.0", id: 3, result: { message: { messageId: "r1", role: "ROLE_AGENT", parts: [{ text: "ok" }] } } }); },
    { identity: bank, peers, checkDelegation: { trustedRoots: [jane.keyId], grantStatus } });
  const f = vernotFetch({ identity: bot, peers, to: bank.keyId, delegation: [grant] }, async (i, init) => server(new Request(String(i), init)));
  const res = await f("https://bank.example/a2a", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "message/send", params: { message: { messageId: `m_${"1".repeat(32)}`, role: "ROLE_USER", parts: [{ text: "hi" }] } } }) });
  return { why: (await res.json() as { error?: { data?: { vernot?: string } } }).error?.data?.vernot, ran };
}

describe.each([["MCP", mcp], ["A2A", a2a]] as const)("%s wrapper", (_n, call) => {
  it("refuses a cancelled grant, and the tool never runs", async () => {
    const r = await call(() => "revoked");
    expect(r.why).toContain("delegation_revoked");
    expect(r.ran).toBe(0);
  });
  it('"every" refuses when VERNOT Cloud cannot be asked; "off" does not ask', async () => {
    const r = await call("every");
    expect(r.why).toContain("unavailable");
    expect(r.ran).toBe(0);
    urls.length = 0;
    expect((await call("off")).ran).toBe(1);
    expect(urls).toEqual([]);
  });
  it("a misspelled mode throws when the wrapper is made", async () => {
    await expect(call("evry" as never)).rejects.toThrow(/grantStatus must be/);
  });
});

it("an archive check is judged from the record alone", async () => {
  const jane = await createIdentity(), bot = await createIdentity();
  const then = Date.now() - 86_400_000;
  const g = await issueGrant(jane, { subject: bot.keyId, scope: ["*"], now: () => then });
  const msg = { metadata: { [DELEGATION_META_KEY]: encodeChain([g]) } } as never;
  const check = (o: object) => checkMessageDelegation(msg, bot.keyId, { action: "a2a:chat" }, { resolver: new StaticKeyResolver([publicRecord(jane), publicRecord(bot)]), trustedRoots: [jane.keyId], ...o });
  expect((await check({ at: then + 1000 })).ok).toBe(true);
  expect((await check({ at: then + 1000, ledger: ARCHIVE_LEDGER })).ok).toBe(true);
  expect(urls).toEqual([]);
  expect(await check({ at: then + 1000, grantStatus: "every" })).toMatchObject({ reason: "unavailable" });   // asked for by name
});
