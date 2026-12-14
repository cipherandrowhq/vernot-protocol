import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord, vernot, type VernotIdentity } from "../sdk";
import { StaticKeyResolver, type KeyRecord, type KeyResolver } from "../verifier";
import {
  issueGrant, verifyDelegation, encodeChain, parseChain, checkMessageDelegation, grantHash, scopeAllows,
  DELEGATION_META_KEY, MAX_CHAIN, type DelegationGrant,
} from "../delegation";
import type { VernotJ } from "../core";

const T0 = Date.parse("2026-12-06T10:00:00.000Z");
const at = (ms = 0) => T0 + ms;
const clock = (ms = 0) => () => at(ms);

async function cast(opts: { hybridUser?: boolean } = {}) {
  const jane = await createIdentity({ hybrid: opts.hybridUser });
  const bot = await createIdentity();
  const sub = await createIdentity();
  const tool = await createIdentity();
  const recs = [publicRecord(jane, "jane", "acme"), publicRecord(bot, "billing-bot", "acme"), publicRecord(sub, "sub", "acme"), publicRecord(tool, "bank", "bank")];
  return { jane, bot, sub, tool, recs, resolver: new StaticKeyResolver(recs) };
}

const transfer = (amount: number, recipient?: string) => ({ action: "mcp:tool:transfer_funds", args: { amount, currency: "USD" }, recipient });

describe("delegation grants (spec 12.8)", () => {
  it("a person lets an agent call one tool, up to a limit", async () => {
    const { jane, bot, resolver } = await cast();
    const g = await issueGrant(jane, {
      subject: bot.keyId, principal: "did:web:acme.com:users:jane", scope: ["mcp:tool:transfer_funds"],
      caveats: [{ type: "max", field: "/amount", value: 1000 }], now: clock(),
    });
    const opts = { resolver, trustedRoots: [jane.keyId], at: at(60_000) };
    const ok = await verifyDelegation([g], bot.keyId, transfer(500), opts);
    expect(ok).toMatchObject({ ok: true, principal: "did:web:acme.com:users:jane", rootKeyId: jane.keyId, grantIds: [g.id] });
    expect(await verifyDelegation([g], bot.keyId, transfer(1500), opts)).toMatchObject({ ok: false, reason: "delegation_caveat" });
    expect(await verifyDelegation([g], bot.keyId, { action: "mcp:tool:delete_account", args: {} }, opts)).toMatchObject({ ok: false, reason: "delegation_scope" });
    // A missing field fails closed.
    expect(await verifyDelegation([g], bot.keyId, { action: "mcp:tool:transfer_funds", args: {} }, opts)).toMatchObject({ ok: false, reason: "delegation_caveat" });
  });

  it("works with a hybrid (ML-DSA-44 + Ed25519) person key", async () => {
    const { jane, bot, resolver } = await cast({ hybridUser: true });
    const g = await issueGrant(jane, { subject: bot.keyId, scope: ["mcp:tool:*"], now: clock() });
    expect((await verifyDelegation([g], bot.keyId, transfer(1), { resolver, trustedRoots: [jane.keyId], at: at() })).ok).toBe(true);
  });

  it("needs a trusted root, a known key and the right signer", async () => {
    const { jane, bot, sub, resolver } = await cast();
    const g = await issueGrant(jane, { subject: bot.keyId, scope: ["*"], now: clock() });
    expect(await verifyDelegation([g], bot.keyId, transfer(1), { resolver, trustedRoots: [], at: at() })).toMatchObject({ ok: false, reason: "delegation_untrusted" });
    expect(await verifyDelegation([g], sub.keyId, transfer(1), { resolver, trustedRoots: [jane.keyId], at: at() })).toMatchObject({ ok: false, reason: "delegation_invalid" });
    const stranger = await createIdentity();
    const g2 = await issueGrant(stranger, { subject: bot.keyId, scope: ["*"], now: clock() });
    expect(await verifyDelegation([g2], bot.keyId, transfer(1), { resolver, trustedRoots: [stranger.keyId], at: at() })).toMatchObject({ ok: false, reason: "delegation_untrusted" });
    // A predicate works too.
    expect((await verifyDelegation([g], bot.keyId, transfer(1), { resolver, trustedRoots: (r) => r.owner === "acme" && r.agent_id === "jane", at: at() })).ok).toBe(true);
  });

  it("refuses a resolver that answers with a record for another key", async () => {
    const { jane, bot, recs } = await cast();
    const mallory = await createIdentity();
    const g = await issueGrant(mallory, { subject: bot.keyId, scope: ["*"], now: clock() });
    // A faulty resolver returns Jane's record, relabelled, for Mallory's key id.
    const janeRec = recs[0];
    const liar = { resolve: (id: string) => (id === mallory.keyId ? { ...publicRecord(mallory, "jane", "acme"), key_id: jane.keyId } : recs.find((r) => r.key_id === id) ?? null) };
    expect(await verifyDelegation([g], bot.keyId, transfer(1), { resolver: liar, trustedRoots: [jane.keyId], at: at() }))
      .toMatchObject({ ok: false, reason: "delegation_untrusted" });
    const swapped = { resolve: (id: string) => (id === mallory.keyId ? { ...janeRec, key_id: mallory.keyId } : null) };
    expect(await verifyDelegation([g], bot.keyId, transfer(1), { resolver: swapped, trustedRoots: () => true, at: at() }))
      .toMatchObject({ ok: false, reason: "delegation_untrusted" });
  });

  it("refuses an edited or forged grant", async () => {
    const { jane, bot, resolver } = await cast();
    const g = await issueGrant(jane, { subject: bot.keyId, scope: ["mcp:tool:transfer_funds"], caveats: [{ type: "max", field: "/amount", value: 1000 }], now: clock() });
    const opts = { resolver, trustedRoots: [jane.keyId], at: at() };
    const widened: DelegationGrant = { ...g, caveats: [{ type: "max", field: "/amount", value: 1_000_000 }] };
    expect(await verifyDelegation([widened], bot.keyId, transfer(5000), opts)).toMatchObject({ ok: false, reason: "delegation_signature" });
    const longer: DelegationGrant = { ...g, expires_at: "2026-12-06T12:00:00.000Z" };
    expect(await verifyDelegation([longer], bot.keyId, transfer(1), opts)).toMatchObject({ ok: false, reason: "delegation_signature" });
    const selfSigned = await issueGrant(bot, { subject: bot.keyId, scope: ["*"], now: clock() });
    expect(await verifyDelegation([{ ...selfSigned, issuer: jane.keyId }], bot.keyId, transfer(1), opts)).toMatchObject({ ok: false, reason: "delegation_signature" });
  });

  it("is in force only between not_before and expires_at", async () => {
    const { jane, bot, resolver } = await cast();
    const g = await issueGrant(jane, { subject: bot.keyId, scope: ["*"], ttlMs: 3600_000, now: clock() });
    const opts = (ms: number) => ({ resolver, trustedRoots: [jane.keyId], at: at(ms) });
    expect((await verifyDelegation([g], bot.keyId, transfer(1), opts(3599_999))).ok).toBe(true);
    expect(await verifyDelegation([g], bot.keyId, transfer(1), opts(3600_000))).toMatchObject({ ok: false, reason: "delegation_expired" });
    expect(await verifyDelegation([g], bot.keyId, transfer(1), opts(-60_000))).toMatchObject({ ok: false, reason: "delegation_expired" });
    await expect(issueGrant(jane, { subject: bot.keyId, scope: ["*"], ttlMs: 8 * 24 * 3600_000, now: clock() })).rejects.toThrow(/lifetime/);
  });

  it("stops working when the person's key is revoked", async () => {
    const { jane, bot, recs } = await cast();
    const g = await issueGrant(jane, { subject: bot.keyId, scope: ["*"], now: clock() });
    const revoked: KeyRecord[] = recs.map((r) => (r.key_id === jane.keyId ? { ...r, revoked_at: new Date(at(1000)).toISOString() } : r));
    const r = await verifyDelegation([g], bot.keyId, transfer(1), { resolver: new StaticKeyResolver(revoked), trustedRoots: [jane.keyId], at: at(2000) });
    expect(r).toMatchObject({ ok: false, reason: "delegation_untrusted" });
  });

  it("reports an unreachable registry as unavailable", async () => {
    const { jane, bot } = await cast();
    const g = await issueGrant(jane, { subject: bot.keyId, scope: ["*"], now: clock() });
    const down: KeyResolver = { resolve: () => { throw new Error("down"); } };
    expect(await verifyDelegation([g], bot.keyId, transfer(1), { resolver: down, trustedRoots: [jane.keyId], at: at() })).toMatchObject({ ok: false, reason: "unavailable" });
  });

  describe("chains (delegation_chain)", () => {
    it("person -> agent -> sub-agent, each link narrower", async () => {
      const { jane, bot, sub, resolver } = await cast();
      const g1 = await issueGrant(jane, { subject: bot.keyId, scope: ["mcp:tool:*"], caveats: [{ type: "max", field: "/amount", value: 1000 }], now: clock() });
      const g2 = await issueGrant(bot, { subject: sub.keyId, parent: g1, scope: ["mcp:tool:transfer_funds"], caveats: [{ type: "max", field: "/amount", value: 200 }], ttlMs: 600_000, now: clock() });
      expect(g2.parent).toBe(await grantHash(g1));
      const opts = { resolver, trustedRoots: [jane.keyId], at: at(1000) };
      expect(await verifyDelegation([g1, g2], sub.keyId, transfer(150), opts)).toMatchObject({ ok: true, grantIds: [g1.id, g2.id], expiresAt: g2.expires_at });
      // Both grants' caveats apply.
      expect(await verifyDelegation([g1, g2], sub.keyId, transfer(500), opts)).toMatchObject({ ok: false, reason: "delegation_caveat" });
      // The sub-agent cannot act on the bot's grant alone.
      expect(await verifyDelegation([g1], sub.keyId, transfer(1), opts)).toMatchObject({ ok: false, reason: "delegation_invalid" });
    });

    it("refuses a child that widens scope or outlives its parent", async () => {
      const { jane, bot, sub, resolver } = await cast();
      const opts = { resolver, trustedRoots: [jane.keyId], at: at(1000) };
      const g1 = await issueGrant(jane, { subject: bot.keyId, scope: ["mcp:tool:transfer_funds"], ttlMs: 600_000, now: clock() });
      const wide = await issueGrant(bot, { subject: sub.keyId, parent: g1, scope: ["mcp:tool:*"], ttlMs: 60_000, now: clock() });
      expect(await verifyDelegation([g1, wide], sub.keyId, transfer(1), opts)).toMatchObject({ ok: false, reason: "delegation_invalid", detail: expect.stringMatching(/widens/) });
      const long = await issueGrant(bot, { subject: sub.keyId, parent: g1, scope: ["mcp:tool:transfer_funds"], ttlMs: 3600_000, now: clock() });
      expect(await verifyDelegation([g1, long], sub.keyId, transfer(1), opts)).toMatchObject({ ok: false, reason: "delegation_invalid", detail: expect.stringMatching(/outlives/) });
    });

    it("refuses a reordered, spliced or overlong chain", async () => {
      const { jane, bot, sub, resolver } = await cast();
      const opts = { resolver, trustedRoots: [jane.keyId], at: at(1000) };
      const g1 = await issueGrant(jane, { subject: bot.keyId, scope: ["*"], now: clock() });
      const other = await issueGrant(jane, { subject: bot.keyId, scope: ["*"], now: clock() });
      const g2 = await issueGrant(bot, { subject: sub.keyId, parent: g1, scope: ["*"], ttlMs: 60_000, now: clock() });
      expect(await verifyDelegation([g2, g1], sub.keyId, transfer(1), opts)).toMatchObject({ ok: false, reason: "delegation_invalid" });
      expect(await verifyDelegation([other, g2], sub.keyId, transfer(1), opts)).toMatchObject({ ok: false, reason: "delegation_invalid", detail: expect.stringMatching(/parent hash/) });
      expect(parseChain(encodeChain(Array(MAX_CHAIN + 1).fill(g1)))).toBeNull();
    });
  });

  describe("caveats", () => {
    it("eq, in, min and to", async () => {
      const { jane, bot, tool, resolver } = await cast();
      const g = await issueGrant(jane, {
        subject: bot.keyId, scope: ["mcp:tool:transfer_funds"], now: clock(),
        caveats: [{ type: "eq", field: "/currency", value: "USD" }, { type: "in", field: "/amount", values: [10, 20] }, { type: "min", field: "/amount", value: 10 }, { type: "to", key_ids: [tool.keyId] }],
      });
      const opts = { resolver, trustedRoots: [jane.keyId], at: at() };
      expect((await verifyDelegation([g], bot.keyId, transfer(20, tool.keyId), opts)).ok).toBe(true);
      expect((await verifyDelegation([g], bot.keyId, transfer(30, tool.keyId), opts)).ok).toBe(false);
      expect((await verifyDelegation([g], bot.keyId, transfer(20, bot.keyId), opts)).ok).toBe(false);
      expect((await verifyDelegation([g], bot.keyId, { action: "mcp:tool:transfer_funds", args: { amount: 20, currency: "EUR" }, recipient: tool.keyId }, opts)).ok).toBe(false);
    });

    it("an unknown caveat type fails closed", async () => {
      const { jane, bot, resolver } = await cast();
      const g = await issueGrant(jane, { subject: bot.keyId, scope: ["*"], caveats: [{ type: "geo_fence", region: "eu" }], now: clock() });
      expect(await verifyDelegation([g], bot.keyId, transfer(1), { resolver, trustedRoots: [jane.keyId], at: at() })).toMatchObject({ ok: false, reason: "delegation_caveat_unknown" });
    });

    it("scope patterns", () => {
      expect(scopeAllows(["mcp:tool:*"], "mcp:tool:x")).toBe(true);
      expect(scopeAllows(["mcp:tool:*"], "mcp:resource:x")).toBe(false);
      expect(scopeAllows(["mcp:tool:x"], "mcp:tool:xy")).toBe(false);
      expect(scopeAllows(["*"], "a2a:task_request")).toBe(true);
    });
  });

  describe("carried in a signed message", () => {
    async function signed(sender: VernotIdentity, to: VernotIdentity, chain: DelegationGrant[] | undefined, resolver: KeyResolver) {
      const s = vernot({ identity: sender, peers: resolver, delegation: chain, now: clock(1000) });
      const r = vernot({ identity: to, peers: resolver, now: clock(1000) });
      const msg: VernotJ = { id: `call_${"ab".repeat(16)}`, type: "tool_call", content: "{}", confidence: null, metadata: {}, timestamp: new Date(at(1000)).toISOString(), signature: "" };
      for (const format of ["json", "binary"] as const) {
        const s2 = vernot({ ...s.config, format });
        const v = await r.verify(await s2.sign({ ...msg, id: `call_${format === "binary" ? "ab" : "cd"}${"00".repeat(15)}` }, to.keyId), { anySender: true });
        expect(v.verified).toBe(true);
        if (format === "binary") return v;
      }
      throw new Error("unreachable");
    }

    it("the agent's signature covers the chain, and the receiver checks it", async () => {
      const { jane, bot, tool, resolver } = await cast();
      const g = await issueGrant(jane, { subject: bot.keyId, scope: ["mcp:tool:transfer_funds"], caveats: [{ type: "max", field: "/amount", value: 1000 }], now: clock() });
      const v = await signed(bot, tool, [g], resolver);
      expect(typeof v.msg.metadata[DELEGATION_META_KEY]).toBe("string");
      const opts = { resolver, trustedRoots: [jane.keyId], at: at(1000), required: true };
      expect(await checkMessageDelegation(v.msg, v.keyId, transfer(999, tool.keyId), opts)).toMatchObject({ ok: true, rootKeyId: jane.keyId });
      expect(await checkMessageDelegation(v.msg, v.keyId, transfer(1001, tool.keyId), opts)).toMatchObject({ ok: false });
    });

    it("required: a message with no chain is refused", async () => {
      const { jane, bot, tool, resolver } = await cast();
      const v = await signed(bot, tool, undefined, resolver);
      expect(await checkMessageDelegation(v.msg, v.keyId, transfer(1), { resolver, trustedRoots: [jane.keyId], required: true })).toMatchObject({ ok: false, reason: "delegation_required" });
      expect(await checkMessageDelegation(v.msg, v.keyId, transfer(1), { resolver, trustedRoots: [jane.keyId] })).toMatchObject({ ok: true, none: true });
    });

    it("a stolen chain is useless to another key", async () => {
      const { jane, bot, sub, tool, resolver } = await cast();
      const g = await issueGrant(jane, { subject: bot.keyId, scope: ["*"], now: clock() });
      const v = await signed(sub, tool, [g], resolver);
      expect(await checkMessageDelegation(v.msg, v.keyId, transfer(1), { resolver, trustedRoots: [jane.keyId], at: at(1000) })).toMatchObject({ ok: false, reason: "delegation_invalid" });
    });
  });
});
