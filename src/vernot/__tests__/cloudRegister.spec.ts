// registerAgentKey: reads the account id, proves possession locally, sends only the public key.
// Stamper.stamp: takes the envelope, its base64url wire, or the bytes.
import { describe, expect, it } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { localKeySigner } from "../kms/mlDsaSigner";
import { custodyChallenge } from "../custodyEvidence";
import { createIdentity, kmsIdentity, newMessage, publicRecord, vernot } from "../sdk";
import { registerAgentKey } from "../cloudRegister";
import { registrationClaimBytes, REGISTER_POP_CONTEXT } from "../registrationProof";
import { Stamper } from "../stampQueue";
import { stampRejectNext } from "../stampRejectHints";

const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function fakeCloud(status = 201) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith("/v1/account/usage")) return new Response(JSON.stringify({ company_id: "co_123", plan: "payg" }), { status: 200 });
    if (url.endsWith("/v1/keys")) return new Response(JSON.stringify(status === 403 ? { error: "scope_required", next: "use a key with keys" } : { key_id: "x" }), { status });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}

describe("registerAgentKey", () => {
  it("answers failed, not an error, when the network is down at either step", async () => {
    const id = await createIdentity(), { f } = fakeCloud();
    const down = (at: string) => (async (url: string, init?: RequestInit) => { if (url.endsWith(at)) throw new TypeError("fetch failed"); return f(url, init); }) as typeof fetch;
    for (const at of ["/v1/account/usage", "/v1/keys"]) {
      const out = await registerAgentKey({ apiUrl: "https://api.test", apiKey: "vn_live_x", identity: id, agentId: "a", fetch: down(at) });
      expect(out).toMatchObject({ status: "failed", httpStatus: 0, error: "could not reach https://api.test: fetch failed" });
      expect(JSON.stringify(out)).not.toContain("vn_live_x");
    }
  });

  it("sends the formats list only when asked, so batches and streams can be stamped", async () => {
    const id = await createIdentity();
    const { f, calls } = fakeCloud();
    const base = { apiUrl: "https://api.test", apiKey: "vn_live_x", identity: id, agentId: "telemetry", fetch: f };
    await registerAgentKey(base);
    expect(JSON.parse(String(calls[1].init?.body))).not.toHaveProperty("formats");
    await registerAgentKey({ ...base, formats: ["NQ2", "SJ1", "NB", "NS"] });
    expect(JSON.parse(String(calls[3].init?.body)).formats).toEqual(["NQ2", "SJ1", "NB", "NS"]);
  });

  it("sends the public key and a proof that names the account", async () => {
    const id = await createIdentity();
    const { f, calls } = fakeCloud();
    const out = await registerAgentKey({ apiUrl: "https://api.test/", apiKey: "vn_live_x", identity: id, agentId: "broker", fetch: f });
    expect(out.status).toBe("registered");
    const body = JSON.parse(String(calls[1].init?.body));
    expect(body.agent_id).toBe("broker");
    expect(body.algorithm).toBe("ML-DSA-44");
    expect(unb64(body.public_key_b64)).toEqual(id.publicKey);
    // The secret key starts with rho, shared with the public key, so check a slice past it.
    expect(JSON.stringify(body)).not.toContain(Buffer.from(id.secretKey.slice(129, 189)).toString("base64"));
    const claim = registrationClaimBytes({ owner: "co_123", agent_id: "broker", key_id: id.keyId, algorithm: "ML-DSA-44", issued_at: body.pop.issued_at });
    expect(ml_dsa44.verify(unb64(body.pop.signature_b64), claim, id.publicKey, { context: REGISTER_POP_CONTEXT })).toBe(true);
    expect((calls[1].init?.headers as Record<string, string>)["X-API-Key"]).toBe("vn_live_x");
  });

  it("registers a KMS key, and gives the custody function the bytes the device must sign", async () => {
    const local = await createIdentity(), id = await kmsIdentity(localKeySigner(local.secretKey, local.publicKey));
    const { f, calls } = fakeCloud();
    let seen: Uint8Array | undefined;
    const out = await registerAgentKey({ apiUrl: "https://api.test", apiKey: "k", identity: id, agentId: "broker", fetch: f,
      custody: (r) => { seen = r.challenge("bound"); return { class: "resident", kind: "kms" }; } });
    expect(out.status).toBe("registered");
    expect(seen).toEqual(custodyChallenge({ class: "bound", owner: "co_123", agent_id: "broker", key_id: id.keyId }));
    const body = JSON.parse(String(calls[1].init?.body));
    expect(body.custody).toEqual({ class: "resident", kind: "kms" });
    const claim = registrationClaimBytes({ owner: "co_123", agent_id: "broker", key_id: id.keyId, algorithm: "ML-DSA-44", issued_at: body.pop.issued_at });
    expect(ml_dsa44.verify(unb64(body.pop.signature_b64), claim, id.publicKey, { context: REGISTER_POP_CONTEXT })).toBe(true);
  });

  it("says so when the service registers the key but does not record the custody it was sent", async () => {
    const id = await createIdentity(), custody = { class: "resident", kind: "hsm" } as const, base = { apiUrl: "https://api.test", apiKey: "k", identity: id, agentId: "a" };
    expect(await registerAgentKey({ ...base, custody, fetch: fakeCloud().f })).toMatchObject({ status: "registered", warning: expect.stringContaining("did not record where it is held") });
    expect(await registerAgentKey({ ...base, fetch: fakeCloud().f })).not.toHaveProperty("warning");
    const { f } = fakeCloud();
    const records = (async (u: string, i?: RequestInit) => (u.endsWith("/v1/keys") ? new Response(JSON.stringify({ key_id: "x", vernot_custody: custody }), { status: 201 }) : f(u, i))) as typeof fetch;
    expect(await registerAgentKey({ ...base, custody, fetch: records })).not.toHaveProperty("warning");
  });

  it("treats an existing registration as done and passes on the server's next step", async () => {
    const id = await createIdentity();
    expect((await registerAgentKey({ apiUrl: "https://api.test", apiKey: "k", identity: id, agentId: "a", fetch: fakeCloud(409).f })).status).toBe("already_registered");
    const denied = await registerAgentKey({ apiUrl: "https://api.test", apiKey: "k", identity: id, agentId: "a", fetch: fakeCloud(403).f });
    expect(denied).toMatchObject({ status: "failed", httpStatus: 403, error: "scope_required", next: "use a key with keys" });
  });

  it("passes on why a proof was refused, and drops a field that is not text", async () => {
    const id = await createIdentity();
    const f = (async (u: string) => String(u).endsWith("/v1/keys")
      ? new Response(JSON.stringify({ error: "custody_invalid", reason: "chain_untrusted", message: "The proof does not chain to the maker.", next: 7 }), { status: 400 })
      : new Response(JSON.stringify({ company_id: "co_123" }))) as typeof fetch;
    expect(await registerAgentKey({ apiUrl: "https://api.test", apiKey: "k", identity: id, agentId: "a", fetch: f })).toEqual(
      { status: "failed", keyId: id.keyId, httpStatus: 400, error: "custody_invalid", reason: "chain_untrusted", message: "The proof does not chain to the maker." });
  });
});

describe("Stamper.stamp input", () => {
  it("accepts the envelope, its wire string or the bytes, and sends the same blind request", async () => {
    const me = await createIdentity(), them = await createIdentity();
    const peers = [publicRecord(me, "a", "o"), publicRecord(them, "b", "o")];
    const env = (await vernot({ identity: me, peers }).sign(newMessage("task_request", "x"), them.keyId)) as { wire: string };
    const bodies: string[] = [];
    const f = (async (_u: string, init?: RequestInit) => {
      bodies.push(Buffer.from(init!.body as Uint8Array).toString("hex"));
      return new Response(JSON.stringify({ stamped: true, receipt: {} }), { status: 200 });
    }) as typeof fetch;
    const s = new Stamper({ apiUrl: "https://api.test", apiKey: "k", signerPublicKey: me.publicKey, fetch: f });
    for (const input of [env, env.wire, Buffer.from(env.wire, "base64url")]) expect((await s.stamp(input)).status).toBe("stamped");
    expect(new Set(bodies).size).toBe(1);
    await expect(s.stamp("not base64!")).rejects.toThrow(TypeError);
  });
});

describe("stamp reject hints", () => {
  it("points key_unknown at registration and has a default", () => {
    expect(stampRejectNext("key_unknown")).toContain("registerAgentKey");
    expect(stampRejectNext("something_new")).toContain("errors.html");
  });
});
