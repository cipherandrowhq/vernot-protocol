/**
 * Red-team regressions for cross-company delegation (spec 12.8.1, 12.8.2, 12.12).
 * Each test is an attack that must fail.
 */
import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { StaticKeyResolver } from "../verifier";
import { issueGrant, verifyDelegation, MemoryGrantLedger, type DelegatedAction, type DelegationGrant } from "../delegation";
import { fromB64url } from "../mcpEnvelope";

const T0 = Date.parse("2027-01-15T14:00:00.000Z");
const clock = () => T0;
const po = (amount: number): DelegatedAction => ({ action: "a2a:purchase_order", args: { amount } });

/** Same signature bytes, different base64url text: flips the unused low bits of the last character. */
function reencodeSig(g: DelegationGrant): DelegationGrant[] {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const last = g.sig[g.sig.length - 1];
  const i = A.indexOf(last);
  const spare = { 2: 0b1111, 3: 0b11 }[g.sig.length % 4] ?? 0; // trailing bits atob ignores
  const out: DelegationGrant[] = [];
  for (let b = 1; b <= spare; b++) {
    const sig = g.sig.slice(0, -1) + A[(i & ~spare) | b];
    if (sig !== g.sig && Buffer.from(fromB64url(sig)).equals(Buffer.from(fromB64url(g.sig)))) out.push({ ...g, sig });
  }
  return out;
}

async function setup(caveats: DelegationGrant["caveats"]) {
  const alice = await createIdentity();
  const bot = await createIdentity();
  const resolver = new StaticKeyResolver([publicRecord(alice, "alice", "acme"), publicRecord(bot, "bot", "acme")]);
  const g = await issueGrant(alice, { subject: bot.keyId, scope: ["a2a:*"], caveats, now: clock });
  return { alice, bot, g, opts: { resolver, trustedRoots: [alice.keyId], at: T0 + 1000, ledger: new MemoryGrantLedger(() => T0 + 1000) } };
}

describe("red team: use limits cannot be reset by re-encoding a grant's signature", () => {
  it("once: a second use with the same grant, sig re-encoded, is exhausted", async () => {
    const { bot, g, opts } = await setup([{ type: "once" }]);
    const variants = reencodeSig(g);
    expect(variants.length).toBeGreaterThan(0);
    expect((await verifyDelegation([g], bot.keyId, po(1), opts)).ok).toBe(true);
    for (const v of variants) {
      expect(await verifyDelegation([v], bot.keyId, po(1), opts)).toMatchObject({ ok: false });
    }
  });

  it("budget: re-encoded copies of one grant share one budget", async () => {
    const { bot, g, opts } = await setup([{ type: "budget", field: "/amount", value: 100 }]);
    expect((await verifyDelegation([g], bot.keyId, po(100), opts)).ok).toBe(true);
    for (const v of reencodeSig(g)) {
      expect(await verifyDelegation([v], bot.keyId, po(100), opts)).toMatchObject({ ok: false });
    }
  });
});

import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { registryGrantStatus, signGrantStatus, GRANT_STATUS_MAX_AGE_MS } from "../grantRevocation";

describe("red team: a cached active answer never outlives the 5 minute limit (spec 12.8.1)", () => {
  it("an answer issued 4m59s ago is not served from cache past 5 minutes", async () => {
    const reg = ml_dsa44.keygen(new Uint8Array(32).fill(9));
    const issuer = "c".repeat(64);
    let t = T0;
    let calls = 0;
    // A stale answer (an edge cache, or a replay by anyone on the path), still inside its 5 minutes.
    const old = signGrantStatus({ issuer, grant_id: "grt_1", revoked: false }, reg.secretKey, T0 - GRANT_STATUS_MAX_AGE_MS + 1000);
    const fetch = (async () => { calls++; return calls === 1 ? new Response(JSON.stringify(old)) : new Response("down", { status: 503 }); }) as unknown as typeof globalThis.fetch;
    const check = registryGrantStatus({ baseUrl: "https://r.example", registryPublicKey: reg.publicKey, fetch, now: () => t, cacheMs: 30_000 });
    expect(await check(issuer, "grt_1", { fresh: false })).toBe("active");
    t = T0 + 20_000; // the answer is now 5m19s old
    expect(await check(issuer, "grt_1", { fresh: false })).toBe("unavailable");
  });
});

import { vernot } from "../sdk";
import { acceptanceMessage, checkAcceptance } from "../acceptance";
import type { VernotJ } from "../core";

describe("red team: an acceptance counts only from the party expected to answer (spec 12.12)", () => {
  it("a third party that saw the message cannot accept it in the partner's name", async () => {
    const acme = await createIdentity(); const vendor = await createIdentity(); const mallory = await createIdentity();
    const resolver = new StaticKeyResolver([publicRecord(acme, "a", "acme"), publicRecord(vendor, "v", "vendor"), publicRecord(mallory, "m", "else")]);
    const A = vernot({ identity: acme, peers: resolver, now: () => T0 });
    const offer: VernotJ = { id: "deal_1", type: "deal_proposal", content: "$2.41 per mile", confidence: null, metadata: {}, timestamp: new Date(T0).toISOString(), signature: "" };
    const env = await A.sign(offer, vendor.keyId);
    // Mallory saw the envelope and its text (a forward, a log) and signs an acceptance of it.
    const V = vernot({ identity: vendor, peers: resolver, now: () => T0 });
    const M = vernot({ identity: mallory, peers: resolver, now: () => T0 });
    const got = await V.verify(env, { anySender: true });
    if (!got.verified) throw new Error("setup");
    const forged = await A.verify(await M.sign(await acceptanceMessage({ envelope: env, msg: got.msg, keyId: got.keyId }, "accepted", { now: () => T0 }), acme.keyId), { anySender: true });
    if (!forged.verified) throw new Error("setup");
    expect(await checkAcceptance(forged.msg, env, { signer: acme.keyId, responder: vendor.keyId, replySigner: forged.keyId }))
      .toMatchObject({ ok: false, reason: "acceptance_mismatch", detail: "responder" });
    // Naming a responder without saying who signed the reply is refused, never assumed.
    expect(await checkAcceptance(forged.msg, env, { responder: vendor.keyId })).toMatchObject({ ok: false, reason: "acceptance_mismatch", detail: "responder" });
    // The real partner's acceptance passes.
    const real = await A.verify(await V.sign(await acceptanceMessage({ envelope: env, msg: got.msg, keyId: got.keyId }, "accepted", { now: () => T0 }), acme.keyId), { anySender: true });
    if (!real.verified) throw new Error("setup");
    expect(await checkAcceptance(real.msg, env, { signer: acme.keyId, responder: vendor.keyId, replySigner: real.keyId })).toMatchObject({ ok: true });
  });
});
