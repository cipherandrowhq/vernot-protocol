import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { Trail, verifyTrail, parseTrail, redactTrail, type TrailRecord } from "../trail";
import { Stamper } from "../stampQueue";
import { vernotCallbacks } from "../wrap/langchain";
import { withVernotAgents } from "../wrap/openaiAgents";

const me = await createIdentity();
const peers = [publicRecord(me)];

function stampService(status = 200, blind = false) {
  const wires: Uint8Array[] = [];
  const f = async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/api/vernot/agent/stopped")) return new Response("{}", { status: 404 });
    if (status !== 200) return new Response(JSON.stringify({ stamped: false, reject_reason: "key_unknown" }), { status });
    const w = new Uint8Array(init!.body as ArrayBuffer);
    wires.push(w);
    const h = [...new Uint8Array(await crypto.subtle.digest("SHA-256", w))].map((x) => x.toString(16).padStart(2, "0")).join("");
    return new Response(JSON.stringify({ stamped: true, receipt: { message_sha256: h, log_index: wires.length - 1 } }), { status: 200 });
  };
  return { wires, stamper: new Stamper({ apiUrl: "https://stamp.test", apiKey: "k", fetch: f as typeof fetch, ...(blind ? {} : { blind: false }) }) };
}

async function sample(t: Trail): Promise<TrailRecord[]> {
  await t.call("k1", "quote", { lane: "CHI-DAL", miles: 1000 });
  await t.result("k1", "CHI-DAL: $2150.00");
  await t.handoff("triage", "pricing");
  await t.output({ answer: "Quoted" }, "pricing");
  await t.flush();
  return t.records;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe("Trail", () => {
  it("verifies and pairs calls, also through JSONL", async () => {
    const rs = await sample(new Trail({ identity: me, peers }));
    const rep = await verifyTrail(parseTrail(rs.map((r) => JSON.stringify(r)).join("\n")), peers);
    expect(rep.problems).toEqual([]);
    expect(rep.ok && rep.records === 4 && rep.signer === me.keyId).toBe(true);
    expect(rs.map((r) => r.kind)).toEqual(["tool_call", "tool_result", "handoff", "agent_output"]);
  });

  it("catches a missing, reordered, edited or spliced record", async () => {
    const rs = await sample(new Trail({ identity: me, peers }));
    const other = await sample(new Trail({ identity: me, peers }));
    const missing = clone(rs); missing.splice(1, 1);
    const reordered = clone(rs); [reordered[1], reordered[2]] = [reordered[2], reordered[1]]; reordered[1].seq = 1; reordered[2].seq = 2;
    const edited = clone(rs); edited[0].signed_at = "2020-01-01T00:00:00.000Z";
    const spliced = clone(rs); spliced[2] = clone(other[2]);
    const wire = clone(rs); const e = wire[0].envelope as { wire: string };
    e.wire = e.wire.slice(0, 40) + (e.wire[40] === "A" ? "B" : "A") + e.wire.slice(41);
    for (const bad of [missing, reordered, edited, spliced, wire]) expect((await verifyTrail(bad, peers)).ok).toBe(false);
  });

  it("refuses another signer and a revoked key", async () => {
    const other = await createIdentity();
    const rs = await sample(new Trail({ identity: other, peers: [] }));
    expect((await verifyTrail(rs, peers)).ok).toBe(false);
    const mine = await sample(new Trail({ identity: me, peers }));
    expect((await verifyTrail(mine, [{ ...peers[0], revoked_at: "2026-01-01T00:00:00.000Z" }])).ok).toBe(false);
  });

  it("an old trail still verifies (no replay window)", async () => {
    const rs = await sample(new Trail({ identity: me, peers, now: () => 1_700_000_000_000 }));
    expect((await verifyTrail(rs, peers)).ok).toBe(true);
  });

  it("keeps one chain when calls run in parallel, and digests large results", async () => {
    const t = new Trail({ identity: me, peers, format: "json" });
    await Promise.all(Array.from({ length: 8 }, async (_, i) => { await t.call(i, "tool", { i }); await t.result(i, "x".repeat(i === 3 ? 70_000 : 1)); }));
    const rep = await verifyTrail(t.records, peers);
    expect(rep.ok && rep.records === 16 && rep.unansweredCalls.length === 0).toBe(true);
  });

  it("stamps every record in best-effort mode, and required mode throws on refusal", async () => {
    const s = stampService();
    const rs = await sample(new Trail({ identity: me, peers }, { stamper: s.stamper }));
    expect(s.wires.length).toBe(4);
    expect(rs.every((r) => r.stamp?.status === "stamped" && (r.stamp.receipt as { message_sha256: string }).message_sha256 === r.wire_sha256)).toBe(true);
    const bad = new Trail({ identity: me, peers }, { stamper: stampService(403).stamper, stamp: "required" });
    await expect(bad.call("k", "pay", { amount: 10 })).rejects.toThrow(/stamp_failed/);
    expect(() => new Trail({ identity: me, peers, format: "json" }, { stamper: s.stamper })).toThrow(/binary/);
  });

  it("stamps blind by default: the trail supplies its key, and no record content is sent", async () => {
    const s = stampService(200, true);
    const rs = await sample(new Trail({ identity: me, peers }, { stamper: s.stamper }));
    expect(s.wires.length).toBe(4);
    expect(s.wires.every((w) => w[0] === 0xb1)).toBe(true);
    expect(s.wires.some((w) => new TextDecoder("latin1").decode(w).includes("CHI-DAL"))).toBe(false);
    expect(rs.every((r) => r.stamp?.status === "stamped")).toBe(true);
  });
});

describe("LangChain.js handler", () => {
  it("records tool start, end, error and the top-level answer", async () => {
    const h = vernotCallbacks(vernot({ identity: me, peers, format: "json" }));
    await h.handleToolStart({ name: "quote" }, JSON.stringify({ lane: "CHI-DAL" }), "r1", "p");
    await h.handleToolEnd({ content: "CHI-DAL: $2150.00", status: "success" }, "r1");
    await h.handleToolStart({ name: "fails" }, "plain text", "r2", "p");
    await h.handleToolError(new Error("no rate"), "r2");
    await h.handleChainEnd({ messages: [{ content: "inner" }] }, "c1", "p");
    await h.handleChainEnd({ messages: [{ content: "CHI-DAL is $2150.00" }] }, "root");
    const rs = h.trail.records;
    expect((await verifyTrail(rs, peers)).ok).toBe(true);
    const c = rs.map((r) => JSON.parse((r.envelope as { message: { content: string } }).message.content));
    expect(c).toEqual([
      { name: "quote", arguments: { lane: "CHI-DAL" } }, { output: "CHI-DAL: $2150.00", isError: false },
      { name: "fails", arguments: { input: "plain text" } }, { output: "Error: no rate", isError: true },
      { output: "CHI-DAL is $2150.00" },
    ]);
    expect(h.awaitHandlers).toBe(true);
    expect(h.raiseError).toBe(false);
  });
});

/** Enough of the Agents SDK Runner's event emitter for the wrapper. */
class FakeRunner {
  private ls = new Map<string, ((...a: any[]) => void)[]>();
  on(e: string, f: (...a: any[]) => void) { this.ls.set(e, [...(this.ls.get(e) ?? []), f]); return this; }
  emit(e: string, ...a: unknown[]) { for (const f of this.ls.get(e) ?? []) f(...a); }
}

describe("OpenAI Agents JS", () => {
  it("records tool calls, handoffs and answers from Runner events", async () => {
    const runner = new FakeRunner();
    const trail = withVernotAgents(runner, { identity: me, peers, format: "json" });
    const tc = { callId: "c1", name: "quote", arguments: JSON.stringify({ lane: "CHI-DAL" }) };
    runner.emit("agent_handoff", {}, { name: "triage" }, { name: "pricing" });
    runner.emit("agent_tool_start", {}, { name: "pricing" }, { name: "quote" }, { toolCall: tc });
    runner.emit("agent_tool_end", {}, { name: "pricing" }, { name: "quote" }, "CHI-DAL: $2150.00", { toolCall: tc });
    runner.emit("agent_end", {}, { name: "pricing" }, "CHI-DAL is $2150.00");
    await trail.flush();
    const rep = await verifyTrail(trail.records, peers);
    expect(rep.ok && rep.unansweredCalls.length === 0).toBe(true);
    expect(trail.records.map((r) => r.kind)).toEqual(["handoff", "tool_call", "tool_result", "agent_output"]);
    expect(() => withVernotAgents(runner, { identity: me, peers }, { stamp: "required" })).toThrow(/not supported/);
  });
});

describe("redactable trail", () => {
  it("signs digests, keeps values beside them, and still verifies with the values removed", async () => {
    const t = new Trail({ identity: me, peers }, { redactable: true });
    await t.call("k1", "pay", { to: "acct 1182", usd: 500 }, { vernot_check: { signed: false } });
    await t.result("k1", { ok: true, ref: "tx-77" });
    await t.flush();
    const rs = t.records;
    expect(rs[0].values).toEqual({ arguments: { to: "acct 1182", usd: 500 } });
    expect(rs[0].salts!.arguments).toMatch(/^[0-9a-f]{32}$/);
    const wire = JSON.stringify(rs[0].envelope);
    expect(wire.includes("acct 1182")).toBe(false);
    expect((await verifyTrail(rs, peers)).problems).toEqual([]);
    const shared = redactTrail(rs);
    expect(JSON.stringify(shared).includes("acct 1182")).toBe(false);
    expect(shared[0].salts).toBeUndefined();
    expect((await verifyTrail(shared, peers)).ok).toBe(true);
  });

  it("catches an edited value", async () => {
    const t = new Trail({ identity: me, peers }, { redactable: true });
    await t.call("k1", "pay", { usd: 500 });
    await t.result("k1", "done");
    await t.flush();
    const rs = clone(t.records);
    (rs[0].values as { arguments: { usd: number } }).arguments.usd = 50000;
    const rep = await verifyTrail(rs, peers);
    expect(rep.ok).toBe(false);
    expect(rep.problems).toEqual(["record 0: values.arguments digest_mismatch: does not match its signed digest"]);
  });

  it("salts each digest, so the same value never gives the same digest", async () => {
    const t = new Trail({ identity: me, peers }, { redactable: true });
    await t.call("a", "pay", { usd: 500 });
    await t.call("b", "pay", { usd: 500 });
    await t.flush();
    expect(t.records[0].salts!.arguments).not.toBe(t.records[1].salts!.arguments);
    const rs = clone(t.records);
    rs[0].salts = { arguments: rs[1].salts!.arguments };
    expect((await verifyTrail(rs, peers)).problems).toEqual(["record 0: values.arguments digest_mismatch: does not match its signed digest"]);
  });

  it("refuses values on a record that signed them in the clear", async () => {
    const t = new Trail({ identity: me, peers });
    await t.call("k1", "pay", { usd: 500 });
    await t.flush();
    const rs = clone(t.records);
    rs[0].values = { arguments: { usd: 500 } };
    expect((await verifyTrail(rs, peers)).problems).toEqual(["record 0: values.arguments is not signed as a digest"]);
  });
});

describe("SDK exports for redactable trails", () => {
  it("redactTrail from the package entry drops values and the copy still verifies", async () => {
    const sdk = await import("../index");
    const t = new sdk.Trail({ identity: me, peers }, { redactable: true });
    await t.call("k", "pay", { to: "ACME & Co" });
    await t.seal();
    const shared = sdk.redactTrail(t.records);
    expect(JSON.stringify(shared)).not.toContain("ACME & Co");
    expect((await sdk.verifyTrail(shared, peers, { requireSealed: true })).ok).toBe(true);
    expect(sdk.SALTED_DIGEST).toBe("sha256-salted-jcs");
  });
});
