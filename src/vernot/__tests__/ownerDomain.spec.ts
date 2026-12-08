// Key owners are account ids; a domain file is what ties a key to an organisation.
import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../verifier";
import { ReplayGuard } from "../replayGuard";
import { OwnerDomainChecker, ownerDocument, parseOwnerDoc, normalizeOwnerDomain, OWNER_DOC_PATH } from "../ownerDomain";

const record = (a: { keyId: string; publicKey: Uint8Array }, agent_id: string, owner: string): KeyRecord => ({
  key_id: a.keyId, public_key: a.publicKey, algorithm: "ML-DSA-44", agent_id, owner,
  registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null });
const served = (files: Record<string, unknown>) => {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    const host = new URL(url).hostname;
    return host in files ? new Response(JSON.stringify(files[host]), { status: 200 }) : new Response("no", { status: 404 });
  };
  return { fetch, calls };
};

describe("owner domain", () => {
  it("refuses the Acme forgery: a valid signature from a key acme.com does not list", async () => {
    const [planner, refunds, outsider] = await Promise.all([1, 2, 3].map(() => generateMLDSA44KeyPair()));
    // The outsider's registry label says "acme", as in the crossover demo.
    const keys = new StaticKeyResolver([record(planner, "planner", "acme"), record(refunds, "refunds", "acme"), record(outsider, "planner", "acme")]);
    const sign = (from: typeof planner, id: string) => encodeVernotNQ2({ id, type: "handoff", content: "{\"amount\":4200}",
      confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" } as any, from.secretKey, from.publicKey, refunds.keyId);
    const verify = (w: Uint8Array) => verifyVernot(w, { resolver: keys, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [refunds.keyId] });
    const { fetch } = served({ "acme.com": ownerDocument("acme.com", [{ key_id: planner.keyId, agent_id: "planner" }]) });
    const owners = new OwnerDomainChecker({ fetch });

    const real = await verify(await sign(planner, "msg_000000000001"));
    const forged = await verify(await sign(outsider, "msg_000000000002"));
    expect(real.verified && forged.verified).toBe(true);           // both signatures are valid
    expect(forged.owner).toBe("acme");                             // and both carry the same label
    expect(await owners.check("acme.com", { keyId: real.keyId, agentId: real.agentId })).toEqual({ owner_verified: true, owner_domain: "acme.com" });
    expect(await owners.check("acme.com", { keyId: forged.keyId, agentId: forged.agentId }))
      .toEqual({ owner_verified: false, owner_domain: "acme.com", reason: "key_not_listed" });
  });

  it("checks the agent id when the entry names one", async () => {
    const kid = "ab".repeat(32);
    const { fetch } = served({ "acme.com": ownerDocument("acme.com", [{ key_id: kid, agent_id: "planner" }]) });
    const c = new OwnerDomainChecker({ fetch });
    expect((await c.check("acme.com", { keyId: kid, agentId: "payments" })).owner_verified).toBe(false);
  });

  it("fails closed on a missing file, a file for another domain, a redirect and a bad domain", async () => {
    const kid = "cd".repeat(32);
    const { fetch, calls } = served({ "evil.com": ownerDocument("acme.com", [{ key_id: kid }]) });
    const c = new OwnerDomainChecker({ fetch });
    expect(await c.check("acme.com", { keyId: kid })).toMatchObject({ owner_verified: false, reason: "fetch_failed" });
    expect(await c.check("evil.com", { keyId: kid })).toMatchObject({ owner_verified: false, reason: "domain_mismatch" });
    const redirect = new OwnerDomainChecker({ fetch: async () => new Response(null, { status: 302, headers: { location: "https://x.com/" } }) });
    expect(await redirect.check("acme.com", { keyId: kid })).toMatchObject({ reason: "fetch_failed" });
    for (const d of ["10.0.0.1", "localhost", "acme.com:8443", "acme.com/x", ""]) {
      expect(await c.check(d, { keyId: kid })).toMatchObject({ owner_verified: false, reason: "bad_domain" });
    }
    expect(calls.every((u) => u.startsWith("https://") && u.endsWith(OWNER_DOC_PATH))).toBe(true);
  });

  it("stops reading an oversized body early, even without content-length", async () => {
    const kid = "cd".repeat(32);
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({ pull(c) { pulled++; c.enqueue(new Uint8Array(16 * 1024)); } });
    const c = new OwnerDomainChecker({ fetch: async () => new Response(endless, { status: 200 }) });
    expect(await c.check("acme.com", { keyId: kid })).toMatchObject({ owner_verified: false, reason: "fetch_failed" });
    expect(pulled).toBeLessThan(10);
    const declared = new OwnerDomainChecker({ fetch: async () => new Response("{}", { status: 200, headers: { "content-length": String(10 * 1024 * 1024) } }) });
    expect(await declared.check("acme.com", { keyId: kid })).toMatchObject({ reason: "fetch_failed" });
  });

  it("parses strictly", () => {
    expect(parseOwnerDoc("{}")).toBeNull();
    expect(parseOwnerDoc(JSON.stringify({ domain: "acme.com", keys: [{ key_id: "short" }] }))).toBeNull();
    expect(parseOwnerDoc(JSON.stringify({ domain: "ACME.com.", keys: [] }))).toEqual({ domain: "acme.com", keys: [] });
    expect(normalizeOwnerDomain("Sub.Acme.COM")).toBe("sub.acme.com");
  });

  it("caches a good file and rechecks after a failure", async () => {
    const kid = "ef".repeat(32);
    let up = false, n = 0;
    const fetch = async () => { n++; return up ? new Response(JSON.stringify(ownerDocument("acme.com", [{ key_id: kid }]))) : new Response("", { status: 503 }); };
    const c = new OwnerDomainChecker({ fetch });
    expect((await c.check("acme.com", { keyId: kid })).owner_verified).toBe(false);
    up = true;
    expect((await c.check("acme.com", { keyId: kid })).owner_verified).toBe(true);
    expect((await c.check("acme.com", { keyId: kid })).owner_verified).toBe(true);
    expect(n).toBe(2);
  });
});
