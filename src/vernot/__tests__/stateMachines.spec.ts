// SPDX-License-Identifier: Apache-2.0
// Walks every arrow of docs/vernot/security/STATE-MACHINES.md against the code. The last test fails
// when the page and this file list different arrows, so neither can change alone.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { MemoryReplayStore, ReplayGuard } from "../replayGuard";
import { createIdentity, publicRecord, type VernotIdentity } from "../sdk";
import { StaticKeyResolver, judgeKey, keyRecordStatus, type KeyRecord, type VerifyOptions } from "../verifier";
import {
  MemoryGrantLedger, checkMessageDelegation, encodeChain, grantHash, issueGrant, signWithContext, verifyDelegation,
  DELEGATION_META_KEY, GRANT_CONTEXT, type Caveat, type DelegationCheckOptions, type DelegationGrant,
} from "../delegation";
import { staticGrantStatus } from "../grantRevocation";
import { SelfRegistry } from "../selfRegistry";
import { b64url } from "../mcpEnvelope";
import { jcs } from "../jcs";
import type { VernotJ } from "../core";

const T0 = Date.parse("2027-01-01T12:00:00.000Z");
const SEC = 1_000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

const walked = new Set<string>();
const arrow = (ids: string, name: string, fn: () => unknown) => {
  for (const id of ids.split(" ")) walked.add(id);
  it(`${ids}: ${name}`, async () => { await fn(); });
};

describe("replay protection", () => {
  const KEY = "a".repeat(64), OTHER = "b".repeat(64);
  const guard = (o: ConstructorParameters<typeof ReplayGuard>[0] = {}) => {
    let t = T0;
    return { g: new ReplayGuard({ now: () => t, ...o }), at: (ms: number) => { t = ms; } };
  };
  const ok = { ok: true }, no = (reason: string) => ({ ok: false, reason });

  arrow("R1 R6", "accepted once at each edge of the window, then replay", async () => {
    const { g } = guard();
    expect(await g.check(KEY, "old", T0 - 5 * MIN)).toEqual(ok);
    expect(await g.check(KEY, "ahead", T0 + 30 * SEC)).toEqual(ok);
    expect(await g.check(KEY, "old", T0 - 5 * MIN)).toEqual(no("replay"));
    expect(await g.check(OTHER, "old", T0 - 5 * MIN)).toEqual(ok); // another sender's pair
  });

  arrow("R2", "too old, or the clock stepped back", async () => {
    const { g, at } = guard();
    expect(await g.check(KEY, "m", T0 - 5 * MIN - 1)).toEqual(no("stale"));
    at(T0 - 30 * SEC);
    expect(await g.check(KEY, "x", T0 - 30 * SEC)).toEqual(ok);
    at(T0 - 30 * SEC - 1);
    expect(await g.check(KEY, "y", T0 - 30 * SEC)).toEqual(no("stale"));
  });

  arrow("R3", "ahead of the clock, and accepted once the clock catches up", async () => {
    const { g, at } = guard();
    expect(await g.check(KEY, "m", T0 + 30 * SEC + 1)).toEqual(no("future"));
    at(T0 + 1);
    expect(await g.check(KEY, "m", T0 + 30 * SEC + 1)).toEqual(ok);
  });

  arrow("R4", "store unreachable, and a retry passes", async () => {
    const mem = new MemoryReplayStore();
    let down = true;
    const { g } = guard({ store: { addIfAbsent: (...a) => { if (down) throw new Error("down"); return mem.addIfAbsent(...a); } } });
    expect(await g.check(KEY, "m", T0)).toEqual(no("unavailable"));
    down = false;
    expect(await g.check(KEY, "m", T0)).toEqual(ok);
  });

  arrow("R5", "a sender at its cap is refused and no pair is dropped for it", async () => {
    const store = new MemoryReplayStore({ perKeyCap: 1 });
    const { g } = guard({ store });
    expect(await g.check(KEY, "one", T0)).toEqual(ok);
    expect(await g.check(KEY, "two", T0)).toEqual(no("replay"));
    expect(await g.check(KEY, "one", T0)).toEqual(no("replay"));
    expect(await g.check(OTHER, "two", T0)).toEqual(ok);
  });

  arrow("R7 R8", "the pair is dropped after 24 hours and 30 seconds, and the message stays stale", async () => {
    const store = new MemoryReplayStore();
    const { g, at } = guard({ store });
    await g.check(KEY, "m", T0);
    at(T0 + 5 * MIN + 1);
    expect(await g.check(KEY, "m", T0)).toEqual(no("stale")); // R6, once the window has passed
    const end = T0 + 24 * HOUR + 30 * SEC;
    at(end);
    await g.check(OTHER, "sweep1", end);
    expect(store.size).toBe(2);
    at(end + MIN);
    await g.check(OTHER, "sweep2", end + MIN);
    expect(store.size).toBe(2); // "m" went, sweep2 came
    expect(await g.check(KEY, "m", T0)).toEqual(no("stale"));
  });

  arrow("R9", "a restart forgets an in-memory store; a kept store closes it, and so do notBeforeMs and aheadLog together", async () => {
    const store = new MemoryReplayStore();
    expect(await guard({ store }).g.check(KEY, "m", T0 - 1)).toEqual(ok);
    expect(await guard().g.check(KEY, "m", T0 - 1)).toEqual(ok);
    expect(await guard({ store }).g.check(KEY, "m", T0 - 1)).toEqual(no("replay"));
    expect(await guard({ notBeforeMs: T0 }).g.check(KEY, "m", T0 - 1)).toEqual(no("stale"));
    const kept = new Map<string, number>(), aheadLog = { loaded: kept, save: (k: string, t: number) => { kept.set(k, t); } };
    expect(await guard({ notBeforeMs: T0, aheadLog: { save: aheadLog.save } }).g.check(KEY, "m", T0 + 20_000)).toEqual(ok);
    expect(await guard({ notBeforeMs: T0, aheadLog }).g.check(KEY, "m", T0 + 20_000)).toEqual(no("stale"));
  });
});

describe("delegation grants", () => {
  let jane: VernotIdentity, bot: VernotIdentity, sub: VernotIdentity, recs: KeyRecord[];
  const pay = (amount: number) => ({ action: "mcp:tool:pay", args: { amount } });
  const opts = (o: Partial<DelegationCheckOptions> = {}): DelegationCheckOptions =>
    ({ resolver: new StaticKeyResolver(recs), trustedRoots: [jane.keyId], at: T0, ...o });
  const grant = (o: { caveats?: Caveat[]; notBefore?: number; ttlMs?: number } = {}) =>
    issueGrant(jane, { subject: bot.keyId, scope: ["mcp:tool:pay"], now: () => T0, ...o });
  const check = (chain: DelegationGrant[], o?: Partial<DelegationCheckOptions>, amount = 1, signer = chain[chain.length - 1].subject) =>
    verifyDelegation(chain, signer, pay(amount), opts(o));
  const reason = async (p: ReturnType<typeof check>) => { const r = await p; return r.ok ? "ok" : r.reason; };
  /** A child signed as given: issueGrant does not refuse a child that widens, the receiver does. */
  const child = async (parent: DelegationGrant, change: Partial<DelegationGrant> = {}, by = bot) => {
    const { sig: _s, ...body } = { ...parent, id: "grt_child", issuer: bot.keyId, subject: sub.keyId, caveats: [] as Caveat[], parent: await grantHash(parent), ...change };
    return { ...body, sig: b64url(await signWithContext(by, new TextEncoder().encode(jcs(body)), GRANT_CONTEXT)) } as DelegationGrant;
  };
  const endKey = (patch: Partial<KeyRecord>) => ({ resolver: new StaticKeyResolver(recs.map((r) => (r.key_id === jane.keyId ? { ...r, ...patch } : r))) });

  beforeAll(async () => {
    [jane, bot, sub] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
    recs = [publicRecord(jane, "jane", "acme"), publicRecord(bot, "bot", "acme"), publicRecord(sub, "sub", "acme")];
  });

  arrow("G1 G3", "waits for its start, less 30 seconds", async () => {
    const g = await grant({ notBefore: T0 + HOUR });
    expect(await reason(check([g]))).toBe("delegation_expired");
    expect(await reason(check([g], { at: T0 + HOUR - 30 * SEC - 1 }))).toBe("delegation_expired");
    expect(await reason(check([g], { at: T0 + HOUR - 30 * SEC }))).toBe("ok");
  });

  arrow("G2", "usable at once, for 7 days at most", async () => {
    expect(await reason(check([await grant({ ttlMs: 7 * DAY })]))).toBe("ok");
    await expect(grant({ ttlMs: 7 * DAY + 1 })).rejects.toThrow(/7 days/);
  });

  arrow("G4 G5", "uses inside the limits pass; one past a limit is refused and records nothing", async () => {
    const g = await grant({ caveats: [{ type: "max", field: "/amount", value: 60 }, { type: "budget", field: "/amount", value: 100 }] });
    const o = { ledger: new MemoryGrantLedger(() => T0) };
    expect(await reason(check([g], o, 60))).toBe("ok");
    expect(await reason(check([g], o, 41))).toBe("delegation_exhausted");
    expect(await reason(check([g], o, 61))).toBe("delegation_caveat");
    expect(await reason(verifyDelegation([g], bot.keyId, { action: "mcp:tool:other" }, opts(o)))).toBe("delegation_scope");
    expect(await reason(check([g], o, 40))).toBe("ok");
    const once = await grant({ caveats: [{ type: "once" }] });
    expect(await reason(check([once], o))).toBe("ok");
    expect(await reason(check([once], o))).toBe("delegation_exhausted");
    expect(await reason(check([once], { ledger: new MemoryGrantLedger(() => T0) }))).toBe("ok"); // another receiver, or a restart
  });

  arrow("G6", "ends exactly at expires_at", async () => {
    const g = await grant({ ttlMs: HOUR });
    expect(await reason(check([g], { at: T0 + HOUR - 1 }))).toBe("ok");
    expect(await reason(check([g], { at: T0 + HOUR }))).toBe("delegation_expired");
  });

  arrow("G7", "revoked, for a receiver with a status source, also before it starts", async () => {
    const g = await grant(), later = await grant({ notBefore: T0 + HOUR });
    const revoked = { grantStatus: staticGrantStatus([[jane.keyId, g.id], [jane.keyId, later.id]]) };
    expect(await reason(check([g], revoked))).toBe("delegation_revoked");
    expect(await reason(check([later], { ...revoked, at: T0 + HOUR }))).toBe("delegation_revoked");
    expect(await reason(check([g]))).toBe("ok");
  });

  arrow("G8", "the issuer's key ending ends its grants, also before they start", async () => {
    const g = await grant(), later = await grant({ notBefore: T0 + HOUR });
    for (const patch of [{ revoked_at: iso(T0) }, { expires_at: iso(T0) }]) {
      expect(await reason(check([g], endKey(patch)))).toBe("delegation_untrusted");
      expect(await reason(check([later], { ...endKey(patch), at: T0 + HOUR }))).toBe("delegation_untrusted");
    }
  });

  arrow("C1 C5", "every link rule of the narrowing table", async () => {
    const g = await grant({ ttlMs: HOUR });
    expect(await reason(check([g, await child(g)]))).toBe("ok");
    const broken: Partial<DelegationGrant>[] = [
      { parent: "0".repeat(64) },
      { issuer: sub.keyId },
      { scope: ["mcp:tool:*"] },
      { not_before: iso(T0 - 1) },
      { expires_at: iso(T0 + HOUR + 1) },
    ];
    for (const b of broken) expect(await reason(check([g, await child(g, b)]))).toBe("delegation_invalid");
    expect(await reason(check([g], {}, 1, sub.keyId))).toBe("delegation_invalid");
    const long = [g];
    while (long.length < 9) long.push(await child(long[long.length - 1], { issuer: bot.keyId, subject: bot.keyId }));
    expect(await reason(check(long.slice(0, 8)))).toBe("ok");
    expect(await reason(check(long))).toBe("delegation_invalid");
    const msg = (metadata: VernotJ["metadata"]) => ({ metadata }) as VernotJ;
    expect(await checkMessageDelegation(msg({}), bot.keyId, pay(1), { ...opts(), required: true })).toMatchObject({ ok: false, reason: "delegation_required" });
    expect(await checkMessageDelegation(msg({ [DELEGATION_META_KEY]: encodeChain([g]) }), bot.keyId, pay(1), { ...opts(), required: true })).toMatchObject({ ok: true });
  });

  arrow("C2 C6", "each check on each grant, and a parent's limit that the child left out", async () => {
    const g = await grant({ caveats: [{ type: "max", field: "/amount", value: 10 }] });
    const kid = await child(g, { caveats: [{ type: "max", field: "/amount", value: 1000 }] });
    expect(await reason(check([g, kid], {}, 10))).toBe("ok");
    expect(await reason(check([g, kid], {}, 11))).toBe("delegation_caveat");
    expect(await reason(check([g, await child(g)], {}, 11))).toBe("delegation_caveat");
    expect(await reason(check([g, await child(g, {}, sub)]))).toBe("delegation_signature");
    expect(await reason(check([g], { trustedRoots: [] }))).toBe("delegation_untrusted");
    expect(await reason(check([g], { resolver: new StaticKeyResolver([]) }))).toBe("delegation_untrusted");
    expect(await reason(check([g], { resolver: { resolve: () => { throw new Error("down"); } } }))).toBe("unavailable");
    for (const type of ["new_kind", "once", "live_status"]) expect(await reason(check([await grant({ caveats: [{ type }] })]))).toBe("delegation_caveat_unknown");
  });

  arrow("C3 C7", "every grant's status is asked for, freshly when the chain says so", async () => {
    const g = await grant({ caveats: [{ type: "live_status" }] }), kid = await child(g);
    const asked: [string, boolean][] = [];
    expect(await reason(check([g, kid], { grantStatus: (_i, id, { fresh }) => { asked.push([id, fresh]); return "active"; } }))).toBe("ok");
    expect(asked).toEqual([[g.id, true], [kid.id, true]]);
    expect(await reason(check([g, kid], { grantStatus: staticGrantStatus([[bot.keyId, kid.id]]) }))).toBe("delegation_revoked");
    expect(await reason(check([g, kid], { grantStatus: () => { throw new Error("down"); } }))).toBe("unavailable");
  });

  arrow("C4 C8", "uses are recorded last, and all or none", async () => {
    const g = await grant({ caveats: [{ type: "budget", field: "/amount", value: 100 }] });
    const kid = await child(g, { caveats: [{ type: "budget", field: "/amount", value: 50 }] });
    const ledger = new MemoryGrantLedger(() => T0);
    expect(await reason(check([g, kid], { ledger, grantStatus: () => "revoked" }, 50))).toBe("delegation_revoked");
    expect(await reason(check([g, kid], { ledger }, 50))).toBe("ok");
    expect(await reason(check([g, kid], { ledger }, 1))).toBe("delegation_exhausted");
    expect(await reason(check([g], { ledger }, 51))).toBe("delegation_exhausted"); // the child's 50 counts here
    expect(await reason(check([g], { ledger }, 50))).toBe("ok");
    expect(await reason(check([g], { ledger: { reserve: () => { throw new Error("down"); } } }))).toBe("unavailable");
  });
});

describe("signing keys", () => {
  const pk = (n: number) => ml_dsa44.keygen(new Uint8Array(32).fill(n)).publicKey;
  const setup = async () => {
    let t = T0;
    const { state, keys } = SelfRegistry.create("example.com", "example.com/revocations");
    const reg = new SelfRegistry(state, keys, () => t);
    const id = (await reg.add({ public_key: pk(1), agent_id: "planner" })).key_id;
    const rec = () => reg.get(id) as unknown as KeyRecord;
    const live = () => { const r = judgeKey(rec(), { mode: "live" } as VerifyOptions, () => t); return "reason" in r ? r.reason : "ok"; };
    const archive = (trustedTime?: number) => { const r = judgeKey(rec(), { mode: "archive", trustedTime } as VerifyOptions, () => t); return "reason" in r ? r.reason : "ok"; };
    return { reg, state, id, rec, live, archive, at: (ms: number) => { t = ms; } };
  };

  arrow("K1", "180 days at most, and a key_id only once", async () => {
    const s = await setup();
    expect(s.live()).toBe("ok");
    expect(s.rec().expires_at).toBe(iso(T0 + 180 * DAY));
    await expect(s.reg.add({ public_key: pk(2), agent_id: "planner", lifetime_days: 181 })).rejects.toThrow(/180/);
    await expect(s.reg.add({ public_key: pk(1), agent_id: "planner" })).rejects.toMatchObject({ code: "exists" });
    await s.reg.revoke(s.id);
    await expect(s.reg.add({ public_key: pk(1), agent_id: "planner" })).rejects.toMatchObject({ code: "exists" });
  });

  arrow("K2", "both keys verify for 7 days; adding a key without rotating leaves the old date", async () => {
    const s = await setup();
    await s.reg.add({ public_key: pk(2), agent_id: "planner" });
    expect(s.rec().expires_at).toBe(iso(T0 + 180 * DAY));
    const { added } = await s.reg.rotate(s.id, { public_key: pk(3) });
    await expect(s.reg.rotate(s.id, { public_key: pk(4), overlap_days: 8 })).rejects.toThrow(/7/);
    s.at(T0 + 7 * DAY - 1);
    expect(s.live()).toBe("ok");
    expect(keyRecordStatus(added, T0 + 7 * DAY - 1)).toBe("active");
    s.at(T0 + 7 * DAY);
    expect(s.live()).toBe("key_expired");
  });

  arrow("K3", "expired now, still good for a trusted time before the end", async () => {
    const s = await setup();
    const end = T0 + 180 * DAY;
    s.at(end);
    expect(s.live()).toBe("key_expired");
    expect(s.archive(end - 1)).toBe("ok");
    expect(s.archive(end)).toBe("key_expired");
    expect(s.archive()).toBe("key_expired");
  });

  arrow("K4", "revoked from active, ending and expired; the first time stays; one feed entry", async () => {
    for (const before of ["active", "ending", "expired"]) {
      const s = await setup();
      if (before === "ending") await s.reg.rotate(s.id, { public_key: pk(3) });
      const at = before === "expired" ? T0 + 181 * DAY : T0 + DAY;
      s.at(at);
      await s.reg.revoke(s.id);
      s.at(at + HOUR);
      await s.reg.revoke(s.id);
      expect(s.rec().revoked_at).toBe(iso(at));
      expect(s.state.feed).toHaveLength(1);
      expect(s.live()).toBe("key_revoked");
      expect(s.archive(T0 + DAY - 1)).toBe("ok");
      expect(s.archive(at)).toBe("key_revoked");
      expect(s.archive()).toBe("key_revoked");
    }
  });

  arrow("K5", "the compromise time moves earlier only, 3 times, within 7 days", async () => {
    const s = await setup();
    const at = T0 + 10 * DAY;
    s.at(at);
    await s.reg.revoke(s.id);
    const move = (ms: number) => s.reg.revoke(s.id, { compromised_since: iso(ms) });
    await expect(move(T0 - 1)).rejects.toThrow(/registered_at/);
    for (const d of [3, 2, 1]) expect((await move(at - DAY - (3 - d) * HOUR)).logged).toBe(true);
    expect(s.state.feed).toHaveLength(4);
    await expect(move(at)).rejects.toThrow(/only move earlier/);
    expect((await move(at - DAY - 2 * HOUR)).logged).toBe(false); // the same time again: nothing to do
    expect(s.rec().compromised_since).toBe(iso(at - DAY - 2 * HOUR));
    expect(s.rec().revoked_at).toBe(iso(at));
    await expect(move(T0)).rejects.toThrow(/no longer/);
    expect(s.archive(at - DAY)).toBe("key_revoked");
    expect(s.archive(at - 2 * DAY)).toBe("ok");
    const late = await setup();
    late.at(at);
    await late.reg.revoke(late.id);
    late.at(at + 7 * DAY);
    await late.reg.revoke(late.id, { compromised_since: iso(at - DAY) });
    late.at(at + 7 * DAY + 1);
    await expect(late.reg.revoke(late.id, { compromised_since: iso(T0) })).rejects.toThrow(/no longer/);
  });
});

describe("the page", () => {
  const page = readFileSync(fileURLToPath(new URL("../../../docs/vernot/security/STATE-MACHINES.md", import.meta.url).href), "utf8");
  const ids = (re: RegExp) => [...new Set([...page.matchAll(re)].map((m) => m[1]))].sort();
  it("lists exactly the arrows walked here, in its diagrams and in its tables", () => {
    const here = [...walked].sort();
    const drawn = [...page.matchAll(/-->.*?: (.*)/g)].flatMap((m) => m[1].match(/\b[RGCK]\d+\b/g) ?? []);
    expect([...new Set(drawn)].sort()).toEqual(here);
    expect(ids(/^\| ([RGCK]\d+) \|/gm)).toEqual(here);
  });
});
