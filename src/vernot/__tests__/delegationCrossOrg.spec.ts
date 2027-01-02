import { describe, expect, it } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { StaticKeyResolver } from "../verifier";
import { issueGrant, verifyDelegation, MemoryGrantLedger, ARCHIVE_LEDGER, ledgerKey, type DelegatedAction, type GrantLedger } from "../delegation";
import {
  revokeGrant, verifyGrantRevocation, signGrantStatus, readGrantStatus, registryGrantStatus, staticGrantStatus,
  GRANT_STATUS_FRESH_MS,
} from "../grantRevocation";
import { acceptanceMessage, checkAcceptance, parseAcceptance, ACCEPT_META_KEY } from "../acceptance";
import { jcs } from "../jcs";
import type { VernotJ } from "../core";

const T0 = Date.parse("2027-01-15T14:00:00.000Z");
const at = (ms = 0) => T0 + ms;
const clock = (ms = 0) => () => at(ms);

async function cast() {
  const alice = await createIdentity();   // a person at Acme
  const bot = await createIdentity();     // Acme's procurement agent
  const sub = await createIdentity();     // a sub-agent
  const vendor = await createIdentity();  // VendorCorp's gateway
  const recs = [publicRecord(alice, "alice", "acme"), publicRecord(bot, "bot", "acme"), publicRecord(sub, "sub", "acme"), publicRecord(vendor, "gw", "vendorcorp")];
  return { alice, bot, sub, vendor, resolver: new StaticKeyResolver(recs) };
}
const po = (amount: number, recipient?: string): DelegatedAction => ({ action: "a2a:purchase_order", args: { amount, currency: "USD" }, recipient });

describe("grant revocation across companies (spec 12.8.1)", () => {
  it("the receiver refuses a chain once any grant in it is revoked", async () => {
    const { alice, bot, sub, vendor, resolver } = await cast();
    const g1 = await issueGrant(alice, { subject: bot.keyId, scope: ["a2a:*"], now: clock() });
    const g2 = await issueGrant(bot, { subject: sub.keyId, scope: ["a2a:purchase_order"], parent: g1, now: clock() });
    const base = { resolver, trustedRoots: [alice.keyId], at: at(1000) };
    expect((await verifyDelegation([g1, g2], sub.keyId, po(10, vendor.keyId), { ...base, grantStatus: staticGrantStatus([]) })).ok).toBe(true);
    // Revoking the first grant stops the sub-agent too.
    expect(await verifyDelegation([g1, g2], sub.keyId, po(10, vendor.keyId), { ...base, grantStatus: staticGrantStatus([[alice.keyId, g1.id]]) }))
      .toMatchObject({ ok: false, reason: "delegation_revoked", detail: "grant 0" });
    // Same id from another issuer does not count.
    expect((await verifyDelegation([g1, g2], sub.keyId, po(10), { ...base, grantStatus: staticGrantStatus([[vendor.keyId, g1.id]]) })).ok).toBe(true);
    // A status source that cannot answer fails closed.
    expect(await verifyDelegation([g1], bot.keyId, po(10), { ...base, grantStatus: () => "unavailable" })).toMatchObject({ ok: false, reason: "unavailable" });
    expect(await verifyDelegation([g1], bot.keyId, po(10), { ...base, grantStatus: () => { throw new Error("x"); } })).toMatchObject({ ok: false, reason: "unavailable" });
  });

  it("live_status: refused without a status source, asks for a fresh answer with one", async () => {
    const { alice, bot, resolver } = await cast();
    const g = await issueGrant(alice, { subject: bot.keyId, scope: ["a2a:*"], caveats: [{ type: "live_status" }], now: clock() });
    const base = { resolver, trustedRoots: [alice.keyId], at: at(1000) };
    expect(await verifyDelegation([g], bot.keyId, po(1), base)).toMatchObject({ ok: false, reason: "delegation_caveat_unknown" });
    const seen: boolean[] = [];
    expect((await verifyDelegation([g], bot.keyId, po(1), { ...base, grantStatus: (_i, _g, o) => { seen.push(o.fresh); return "active"; } })).ok).toBe(true);
    expect(seen).toEqual([true]);
    const extra = await issueGrant(alice, { subject: bot.keyId, scope: ["a2a:*"], caveats: [{ type: "live_status", x: 1 }], now: clock() });
    expect(await verifyDelegation([extra], bot.keyId, po(1), { ...base, grantStatus: () => "active" })).toMatchObject({ ok: false, reason: "delegation_caveat_unknown" });
  });

  it("a revocation is signed by the issuer, or by another key of the same owner", async () => {
    const { alice, bot, vendor, resolver } = await cast();
    const g = await issueGrant(alice, { subject: bot.keyId, scope: ["*"], now: clock() });
    const rev = await revokeGrant(alice, g, { reason: "agent misbehaved", now: clock(5) });
    expect(rev).toMatchObject({ vernot_grant_revocation: 1, issuer: alice.keyId, grant_id: g.id });
    expect(JSON.stringify(rev)).not.toContain("misbehaved");
    expect(await verifyGrantRevocation(rev, resolver)).toMatchObject({ ok: true });
    // Another Acme key may revoke Alice's grant; it is named in revoked_by.
    expect(await verifyGrantRevocation(await revokeGrant(bot, g), resolver)).toMatchObject({ ok: true });
    // VendorCorp's key may not, even when it names Alice as the issuer.
    expect(await verifyGrantRevocation(await revokeGrant(vendor, g), resolver)).toMatchObject({ ok: false, reason: "not_same_owner" });
    // The bot signs a revocation that claims to be Alice's own: the signature fails.
    const forged = { ...(await revokeGrant(bot, g.id)), issuer: alice.keyId };
    expect(await verifyGrantRevocation(forged, resolver)).toMatchObject({ ok: false, reason: "bad_signature" });
    expect(await verifyGrantRevocation({ ...rev, extra: 1 }, resolver)).toMatchObject({ ok: false, reason: "invalid" });
    const stranger = await createIdentity();
    expect(await verifyGrantRevocation(await revokeGrant(stranger, "grt_x"), resolver)).toMatchObject({ ok: false, reason: "unknown_key" });
  });

  it("signed status answers: pinned key, right grant, fresh enough", async () => {
    const reg = ml_dsa44.keygen(new Uint8Array(32).fill(9));
    const other = ml_dsa44.keygen(new Uint8Array(32).fill(8));
    const issuer = "a".repeat(64);
    const active = signGrantStatus({ issuer, grant_id: "grt_1", revoked: false }, reg.secretKey, at());
    const revoked = signGrantStatus({ issuer, grant_id: "grt_1", revoked: true, revoked_at: new Date(at()).toISOString() }, reg.secretKey, at());
    expect(readGrantStatus(active, reg.publicKey, issuer, "grt_1", at(1000))).toBe("active");
    expect(readGrantStatus(revoked, reg.publicKey, issuer, "grt_1", at(86_400_000))).toBe("revoked");
    expect(readGrantStatus(active, other.publicKey, issuer, "grt_1", at(1000))).toBe("unavailable");
    expect(readGrantStatus(active, reg.publicKey, issuer, "grt_2", at(1000))).toBe("unavailable");
    expect(readGrantStatus(active, reg.publicKey, issuer, "grt_1", at(301_000))).toBe("unavailable");
    expect(readGrantStatus(active, reg.publicKey, issuer, "grt_1", at(GRANT_STATUS_FRESH_MS + 1), GRANT_STATUS_FRESH_MS)).toBe("unavailable");
    expect(readGrantStatus({ ...active, status: { ...active.status, revoked: true } }, reg.publicKey, issuer, "grt_1", at())).toBe("unavailable");
  });

  it("registryGrantStatus caches active briefly, revoked for good, and never for live_status", async () => {
    const reg = ml_dsa44.keygen(new Uint8Array(32).fill(7));
    let revoked = false; let calls = 0; let t = at();
    const fake = (async (url: string) => {
      calls++;
      expect(url).toBe(`https://api.example/api/vernot/grant-revocations/${"b".repeat(64)}/grt_9`);
      return new Response(JSON.stringify(signGrantStatus({ issuer: "b".repeat(64), grant_id: "grt_9", revoked, ...(revoked ? { revoked_at: new Date(t).toISOString() } : {}) }, reg.secretKey, t)));
    }) as unknown as typeof fetch;
    const check = registryGrantStatus({ baseUrl: "https://api.example/", registryPublicKey: reg.publicKey, fetch: fake, now: () => t, cacheMs: 10_000 });
    expect(await check("b".repeat(64), "grt_9", { fresh: false })).toBe("active");
    expect(await check("b".repeat(64), "grt_9", { fresh: false })).toBe("active");
    expect(calls).toBe(1);
    expect(await check("b".repeat(64), "grt_9", { fresh: true })).toBe("active");
    expect(calls).toBe(2);
    revoked = true; t += 11_000;
    expect(await check("b".repeat(64), "grt_9", { fresh: false })).toBe("revoked");
    t += 1_000_000;
    expect(await check("b".repeat(64), "grt_9", { fresh: true })).toBe("revoked");
    expect(calls).toBe(3);
    const down = registryGrantStatus({ baseUrl: "https://x", registryPublicKey: reg.publicKey, fetch: (async () => { throw new Error("down"); }) as unknown as typeof fetch });
    expect(await down("b".repeat(64), "grt_9", { fresh: false })).toBe("unavailable");
  });

  it("registryGrantStatus gives up after 3 seconds, on a silent registry and on an answer that never ends", async () => {
    const reg = ml_dsa44.keygen(new Uint8Array(32).fill(7));
    const silent = (() => new Promise(() => {})) as unknown as typeof fetch;   // does not even stop on the signal
    const endless = (async () => new Response(new ReadableStream({ start() {} }))) as unknown as typeof fetch;
    const began = Date.now();
    const got = await Promise.all([silent, endless].map((fetch) =>
      registryGrantStatus({ baseUrl: "https://x", registryPublicKey: reg.publicKey, fetch })("b".repeat(64), "grt_9", { fresh: true })));
    expect(got).toEqual(["unavailable", "unavailable"]);
    expect(Date.now() - began).toBeGreaterThan(2_500);
    expect(Date.now() - began).toBeLessThan(10_000);
  }, 15_000);
});

describe("once and budget caveats (spec 12.8.2)", () => {
  it("once: the second use is refused, and a refused message spends nothing", async () => {
    const { alice, bot, vendor, resolver } = await cast();
    const g = await issueGrant(alice, { subject: bot.keyId, scope: ["a2a:purchase_order"], caveats: [{ type: "once" }, { type: "max", field: "/amount", value: 5000 }], now: clock() });
    const base = { resolver, trustedRoots: [alice.keyId], at: at(1000) };
    expect(await verifyDelegation([g], bot.keyId, po(10), base)).toMatchObject({ ok: false, reason: "delegation_caveat_unknown" });
    const ledger = new MemoryGrantLedger(clock(1000));
    expect(await verifyDelegation([g], bot.keyId, po(9000, vendor.keyId), { ...base, ledger })).toMatchObject({ ok: false, reason: "delegation_caveat" });
    expect((await verifyDelegation([g], bot.keyId, po(4900, vendor.keyId), { ...base, ledger })).ok).toBe(true);
    expect(await verifyDelegation([g], bot.keyId, po(4900, vendor.keyId), { ...base, ledger })).toMatchObject({ ok: false, reason: "delegation_exhausted" });
    // A revoked grant spends nothing either.
    const g2 = await issueGrant(alice, { subject: bot.keyId, scope: ["a2a:*"], caveats: [{ type: "once" }], now: clock() });
    expect(await verifyDelegation([g2], bot.keyId, po(1), { ...base, ledger, grantStatus: staticGrantStatus([[alice.keyId, g2.id]]) })).toMatchObject({ reason: "delegation_revoked" });
    expect((await verifyDelegation([g2], bot.keyId, po(1), { ...base, ledger })).ok).toBe(true);
  });

  it("budget: ten parallel $4,900 orders against a $5,000 budget, one goes through", async () => {
    const { alice, bot, vendor, resolver } = await cast();
    const g = await issueGrant(alice, { subject: bot.keyId, scope: ["a2a:purchase_order"], caveats: [{ type: "budget", field: "/amount", value: 5000 }, { type: "to", key_ids: [vendor.keyId] }], now: clock() });
    const ledger = new MemoryGrantLedger(clock(1000));
    const opts = { resolver, trustedRoots: [alice.keyId], at: at(1000), ledger };
    const rs = await Promise.all(Array.from({ length: 10 }, () => verifyDelegation([g], bot.keyId, po(4900, vendor.keyId), opts)));
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.filter((r) => !r.ok && r.reason === "delegation_exhausted")).toHaveLength(9);
    expect((await verifyDelegation([g], bot.keyId, po(100, vendor.keyId), opts)).ok).toBe(true);
    expect(await verifyDelegation([g], bot.keyId, po(0.01, vendor.keyId), opts)).toMatchObject({ reason: "delegation_exhausted" });
    expect(await verifyDelegation([g], bot.keyId, po(-5, vendor.keyId), opts)).toMatchObject({ reason: "delegation_caveat" });
    const bad = await issueGrant(alice, { subject: bot.keyId, scope: ["a2a:*"], caveats: [{ type: "budget", field: "/amount", value: -1 }], now: clock() });
    expect(await verifyDelegation([bad], bot.keyId, po(1), opts)).toMatchObject({ reason: "delegation_caveat_unknown" });
  });

  it("a sub-agent's uses count against the budget its parent set", async () => {
    const { alice, bot, sub, resolver } = await cast();
    const g1 = await issueGrant(alice, { subject: bot.keyId, scope: ["a2a:*"], caveats: [{ type: "budget", field: "/amount", value: 1000 }], now: clock() });
    const g2 = await issueGrant(bot, { subject: sub.keyId, scope: ["a2a:*"], parent: g1, now: clock() });
    const ledger = new MemoryGrantLedger(clock(1000));
    const opts = { resolver, trustedRoots: [alice.keyId], at: at(1000), ledger };
    expect((await verifyDelegation([g1], bot.keyId, po(600), opts)).ok).toBe(true);
    expect(await verifyDelegation([g1, g2], sub.keyId, po(600), opts)).toMatchObject({ reason: "delegation_exhausted" });
    expect((await verifyDelegation([g1, g2], sub.keyId, po(400), opts)).ok).toBe(true);
  });

  it("the ledger is atomic and forgets ended grants; archive checks do not spend", async () => {
    const { alice, bot, resolver } = await cast();
    const g = await issueGrant(alice, { subject: bot.keyId, scope: ["a2a:*"], caveats: [{ type: "once" }], ttlMs: 60_000, now: clock() });
    let t = at(1000);
    const ledger = new MemoryGrantLedger(() => t);
    const key = await ledgerKey(g, 0);
    expect(ledger.reserve([{ key, kind: "once", expiresAt: at(60_000) }, { key: "b", kind: "budget", limit: 5, amount: 6, expiresAt: at(60_000) }])).toBe("exhausted");
    expect(ledger.reserve([{ key, kind: "once", expiresAt: at(60_000) }])).toBe("ok");
    t = at(61_000);
    expect(ledger.reserve([{ key, kind: "once", expiresAt: at(60_000) }])).toBe("ok");
    const opts = { resolver, trustedRoots: [alice.keyId], at: at(1000), ledger: ARCHIVE_LEDGER };
    expect((await verifyDelegation([g], bot.keyId, po(1), opts)).ok).toBe(true);
    expect((await verifyDelegation([g], bot.keyId, po(1), opts)).ok).toBe(true);
    const failing: GrantLedger = { reserve: async () => { throw new Error("db down"); } };
    expect(await verifyDelegation([g], bot.keyId, po(1), { ...opts, ledger: failing })).toMatchObject({ ok: false, reason: "unavailable" });
  });
});

describe("signed acceptance (spec 12.12)", () => {
  it("company B's signed reply binds the exact message it accepted", async () => {
    const { bot, vendor, resolver } = await cast();
    const a = vernot({ identity: bot, peers: resolver, now: clock(1000) });
    const b = vernot({ identity: vendor, peers: resolver, now: clock(2000) });
    const offer: VernotJ = { id: "deal_01", type: "deal_proposal", content: "CHI to DAL, dry van, $2.41 per mile", confidence: null, metadata: { rate_per_mile: 2.41 }, timestamp: new Date(at(1000)).toISOString(), signature: "" };
    for (const format of ["json", "binary"] as const) {
      const env = await vernot({ ...a.config, format }).sign({ ...offer, id: `deal_0${format.length}` }, vendor.keyId);
      const got = await b.verify(env, { anySender: true });
      expect(got.verified).toBe(true);
      if (!got.verified) return;
      const reply = await acceptanceMessage({ envelope: env, msg: got.msg, keyId: got.keyId }, "accepted", { type: "deal_accept", receipt: "rcpt_42", now: clock(2000) });
      const back = await a.verify(await b.sign(reply, bot.keyId), { anySender: true });
      expect(back.verified).toBe(true);
      if (!back.verified) return;
      expect(back.msg.metadata.in_reply_to).toBe(got.msg.id);
      expect(await checkAcceptance(back.msg, env, { signer: bot.keyId, decision: "accepted" })).toMatchObject({ ok: true, acceptance: { decision: "accepted", receipt: "rcpt_42" } });
      expect(await checkAcceptance(back.msg, env, { signer: vendor.keyId })).toMatchObject({ ok: false, reason: "acceptance_mismatch" });
      expect(await checkAcceptance(back.msg, env, { decision: "rejected" })).toMatchObject({ ok: false, reason: "acceptance_mismatch" });
      // A different message (same id, other price) does not match.
      const other = await vernot({ ...a.config, format }).sign({ ...offer, id: `deal_0${format.length}`, content: "$2.49 per mile" }, vendor.keyId);
      expect(await checkAcceptance(back.msg, other)).toMatchObject({ ok: false, reason: "acceptance_mismatch", detail: "wire_sha256" });
    }
  });

  it("parses one encoding only", () => {
    const a = { v: 1, wire_sha256: "c".repeat(64), signer: "d".repeat(64), message_id: "m", decision: "rejected" };
    expect(parseAcceptance(jcs(a))).toEqual(a);
    expect(parseAcceptance(JSON.stringify(a, null, 1))).toBeNull();
    expect(parseAcceptance(jcs({ ...a, decision: "maybe" }))).toBeNull();
    expect(parseAcceptance(jcs({ ...a, x: 1 }))).toBeNull();
    expect(ACCEPT_META_KEY).toBe("vernot.accepts");
  });
});
