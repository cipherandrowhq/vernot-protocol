// A registry a self-hoster runs (selfRegistry.ts): the hosted clients (SignedRegistryResolver,
// RevocationFeedClient) work against it unchanged, and the rotation and revocation rules hold.
import { describe, it, expect } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { SelfRegistry, SelfRegistryError, type SelfRegistryState, type SelfRegistryKeys } from "../selfRegistry";
import { SignedRegistryResolver, RevocationFeedClient, type FeedResponse, type SignedRecord } from "../registryAuthority";
import { keyRecordStatus } from "../verifier";
import { fromB64url } from "../transparencyLog";

const T0 = Date.parse("2026-12-20T00:00:00.000Z");
const DAY = 86_400_000;
const pk = (n: number) => ml_dsa44.keygen(new Uint8Array(32).fill(n)).publicKey;

function setup() {
  let clock = T0;
  const { state, keys } = SelfRegistry.create("example.com", "example.com/revocations");
  const reg = new SelfRegistry(state, keys, () => clock);
  const get = async (path: string) => reg.handle(new Request(`https://keys.example.com${path}`));
  const resolver = new SignedRegistryResolver(async (id) => {
    const r = await get(`/api/vernot/public-keys/${id}?signed=1`);
    return r!.status === 200 ? (await r!.json()) as SignedRecord : null;
  }, reg.registryPublicKey, { now: () => clock, cacheMs: 0 });
  const feedClient = () => new RevocationFeedClient(reg.logPublicKey, "example.com/revocations", { now: () => clock });
  const pullFeed = async (c: RevocationFeedClient) => {
    const r = await get(`/api/vernot/revocations?since=${c.size}`);
    return c.apply((await r!.json()) as FeedResponse);
  };
  return { reg, state, keys, get, resolver, feedClient, pullFeed, tick: (ms: number) => { clock += ms; }, now: () => clock };
}

describe("self-hosted registry", () => {
  it("serves records the hosted SignedRegistryResolver accepts", async () => {
    const s = setup();
    const rec = await s.reg.add({ public_key: pk(1), agent_id: "planner" });
    expect(rec.expires_at).toBe(new Date(T0 + 180 * DAY).toISOString());
    const got = await s.resolver.resolve(rec.key_id);
    expect(got?.agent_id).toBe("planner");
    expect(got?.owner).toBe("example.com");
    expect(keyRecordStatus(got!, s.now())).toBe("active");
    expect(await s.resolver.resolve("0".repeat(64))).toBeNull();
  });

  it("a record signed by another registry key is refused", async () => {
    const s = setup();
    const rec = await s.reg.add({ public_key: pk(1), agent_id: "planner" });
    const other = SelfRegistry.create("evil.example", "evil.example/revocations");
    const r = new SignedRegistryResolver(async (id) => s.reg.signedRecord(id), new SelfRegistry(other.state, other.keys).registryPublicKey, { now: s.now });
    expect(await r.resolve(rec.key_id)).toBeNull();
  });

  it("revocation: the record reads revoked and the feed carries exactly one entry", async () => {
    const s = setup();
    const rec = await s.reg.add({ public_key: pk(1), agent_id: "planner" });
    s.tick(DAY);
    const out = await s.reg.revoke(rec.key_id, { reason: "compromised" });
    expect(out.logged).toBe(true);
    expect(keyRecordStatus((await s.resolver.resolve(rec.key_id))!, s.now())).toBe("revoked");
    // Repeating it changes nothing and logs nothing.
    expect((await s.reg.revoke(rec.key_id)).logged).toBe(false);
    const c = s.feedClient();
    expect(await s.pullFeed(c)).toEqual({ ok: true, added: 1 });
    expect(c.revoked.get(rec.key_id)).toBe(new Date(T0 + DAY).toISOString());
  });

  it("compromised_since moves only earlier, at most 3 times, within 7 days", async () => {
    const s = setup();
    const rec = await s.reg.add({ public_key: pk(1), agent_id: "planner" });
    s.tick(10 * DAY);
    await s.reg.revoke(rec.key_id);
    const at = (d: number) => new Date(T0 + d * DAY).toISOString();
    expect((await s.reg.revoke(rec.key_id, { compromised_since: at(9) })).logged).toBe(true);
    await expect(s.reg.revoke(rec.key_id, { compromised_since: at(9.5) })).rejects.toThrow(/only move earlier/);
    expect((await s.reg.revoke(rec.key_id, { compromised_since: at(9) })).logged).toBe(false); // the same again
    await s.reg.revoke(rec.key_id, { compromised_since: at(8) });
    await s.reg.revoke(rec.key_id, { compromised_since: at(7) });
    await expect(s.reg.revoke(rec.key_id, { compromised_since: at(6) })).rejects.toThrow(/no longer be corrected/);
    await expect(s.reg.revoke(rec.key_id, { compromised_since: at(11) })).rejects.toThrow(/future/);
    await expect(s.reg.revoke(rec.key_id, { compromised_since: new Date(T0 - DAY).toISOString() })).rejects.toThrow(/registered_at/);
    const c = s.feedClient();
    expect(await s.pullFeed(c)).toEqual({ ok: true, added: 4 });
    expect(c.compromised.get(rec.key_id)).toBe(at(7));
  });

  it("two revocations at once: one after the other, and the earlier compromise time stays", async () => {
    const s = setup();
    const rec = await s.reg.add({ public_key: pk(1), agent_id: "planner" });
    s.tick(10 * DAY);
    const since = new Date(T0 + 2 * DAY).toISOString();
    const r = await Promise.all([s.reg.revoke(rec.key_id, { compromised_since: since, reason: "compromised" }), s.reg.revoke(rec.key_id)]);
    expect(r.map((x) => x.logged)).toEqual([true, false]);
    expect(s.reg.get(rec.key_id)).toMatchObject({ compromised_since: since, revocation_reason: "compromised" });
  });

  it("a refused revocation does not block the next one", async () => {
    const s = setup();
    const rec = await s.reg.add({ public_key: pk(1), agent_id: "planner" });
    await expect(s.reg.revoke("nope")).rejects.toThrow(/unknown key/);
    expect((await s.reg.revoke(rec.key_id)).logged).toBe(true);
  });

  it("the window to correct compromised_since closes after 7 days", async () => {
    const s = setup();
    const rec = await s.reg.add({ public_key: pk(1), agent_id: "planner" });
    s.tick(10 * DAY);
    await s.reg.revoke(rec.key_id);
    s.tick(8 * DAY);
    await expect(s.reg.revoke(rec.key_id, { compromised_since: new Date(T0 + DAY).toISOString() })).rejects.toThrow(/no longer be corrected/);
  });

  it("rotation adds the new key for the same agent and ends the old one within 7 days, unrevoked", async () => {
    const s = setup();
    const old = await s.reg.add({ public_key: pk(1), agent_id: "planner" });
    s.tick(DAY);
    const { added, old: after } = await s.reg.rotate(old.key_id, { public_key: pk(2), overlap_days: 2 });
    expect(added.agent_id).toBe("planner");
    expect(after.expires_at).toBe(new Date(T0 + 3 * DAY).toISOString());
    expect(after.revoked_at).toBeNull();
    s.tick(2 * DAY + 1);
    expect(keyRecordStatus((await s.resolver.resolve(old.key_id))!, s.now())).toBe("expired");
    expect(keyRecordStatus((await s.resolver.resolve(added.key_id))!, s.now())).toBe("active");
    await expect(s.reg.rotate(old.key_id, { public_key: pk(3), overlap_days: 8 })).rejects.toThrow(/overlap/);
  });

  it("refuses bad input", async () => {
    const s = setup();
    await expect(s.reg.add({ public_key: new Uint8Array(10), agent_id: "a" })).rejects.toThrow(/1312 bytes/);
    await expect(s.reg.add({ public_key: pk(1), agent_id: "a", lifetime_days: 181 })).rejects.toThrow(/180/);
    await expect(s.reg.add({ public_key: pk(1), agent_id: "bad name" })).rejects.toThrow(/agent_id/);
    await s.reg.add({ public_key: pk(1), agent_id: "a" });
    await expect(s.reg.add({ public_key: pk(1), agent_id: "b" })).rejects.toBeInstanceOf(SelfRegistryError);
    expect(() => SelfRegistry.create("x", "no-slash")).toThrow(/origin/);
  });

  it("state and seeds round-trip through JSON: the feed and keys stay the same", async () => {
    const s = setup();
    const rec = await s.reg.add({ public_key: pk(1), agent_id: "planner" });
    await s.reg.revoke(rec.key_id);
    const state = JSON.parse(JSON.stringify(s.state)) as SelfRegistryState;
    const keys = JSON.parse(JSON.stringify(s.keys)) as SelfRegistryKeys;
    const again = new SelfRegistry(state, keys, s.now);
    expect(again.trustKeys()).toEqual(s.reg.trustKeys());
    const c = new RevocationFeedClient(again.logPublicKey, "example.com/revocations", { now: s.now });
    expect(await c.apply(await again.feed(0))).toEqual({ ok: true, added: 1 });
    // Feed grows consistently after reload.
    const second = await again.add({ public_key: pk(2), agent_id: "planner" });
    await again.revoke(second.key_id);
    expect(await c.apply(await again.feed(c.size))).toEqual({ ok: true, added: 1 });
  });

  it("trust-keys, snapshot and consistency routes", async () => {
    const s = setup();
    const a = await s.reg.add({ public_key: pk(1), agent_id: "planner" });
    await s.reg.revoke(a.key_id);
    const tk = await (await s.get("/api/vernot/trust-keys"))!.json() as { registry: { public_key: string }; revocation_log: { origin: string } };
    expect(fromB64url(tk.registry.public_key)).toEqual(s.reg.registryPublicKey);
    expect(tk.revocation_log.origin).toBe("example.com/revocations");
    const snap = await (await s.get("/api/vernot/snapshot"))!.json() as { v: number; signers: SignedRecord[]; revocation_feed: FeedResponse[] };
    expect(snap.v).toBe(1);
    expect(snap.signers.map((x) => x.record.key_id)).toEqual([a.key_id]);
    const c = s.feedClient();
    for (const p of snap.revocation_feed) expect((await c.apply(p)).ok).toBe(true);
    expect(c.revoked.has(a.key_id)).toBe(true);
    expect((await s.get("/api/vernot/revocations/consistency?from=0&to=1"))!.status).toBe(200);
    expect((await s.get("/api/vernot/revocations/consistency?from=2"))!.status).toBe(400);
    expect((await s.reg.handle(new Request("https://k/api/vernot/trust-keys", { method: "POST" })))!.status).toBe(405);
    expect(await s.get("/elsewhere")).toBeNull();
  });
});
