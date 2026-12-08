import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../verifier";
import { ReplayGuard } from "../replayGuard";
import { checkSpiffeCaller, parseSpiffeId } from "../spiffe";

const REFUNDS = "spiffe://acme.example/ns/prod/sa/refunds";
const PLANNER = "spiffe://acme.example/ns/prod/sa/planner";

describe("SPIFFE binding", async () => {
  const [refunds, planner, payments] = await Promise.all([1, 2, 3].map(() => generateMLDSA44KeyPair()));
  const rec = (a: typeof refunds, agent_id: string): KeyRecord => ({ key_id: a.keyId, public_key: a.publicKey, algorithm: "ML-DSA-44",
    agent_id, owner: "acme", registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null });
  const resolver = new StaticKeyResolver([rec(refunds, "refunds"), rec(planner, "planner"), rec(payments, "payments")]);
  const bindings = { [REFUNDS]: [refunds.keyId], [PLANNER]: [planner.keyId] };
  let n = 0;
  const send = (from: typeof refunds, content: string) => encodeVernotNQ2({ id: `msg_${(++n).toString(16).padStart(12, "0")}`, type: "task_request",
    content, confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" } as any, from.secretKey, from.publicKey, payments.keyId);
  const recv = (w: Uint8Array) => verifyVernot(w, { resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [payments.keyId] });

  it("accepts the workload that signed", async () => {
    const r = await recv(await send(refunds, "refund $42.00"));
    expect(checkSpiffeCaller(r, REFUNDS, bindings, { trustDomains: ["acme.example"] })).toEqual({ ok: true, spiffeId: REFUNDS, keyId: refunds.keyId });
  });

  it("refuses a valid signature from a key bound to another workload (stolen key or relay)", async () => {
    const r = await recv(await send(refunds, "refund $42.00"));
    expect(checkSpiffeCaller(r, PLANNER, bindings)).toMatchObject({ ok: false, reason: "signer_not_caller" });
    expect(checkSpiffeCaller(r, "spiffe://acme.example/ns/dev/sa/test", bindings)).toMatchObject({ ok: false, reason: "no_binding" });
  });

  it("refuses altered text from a real workload", async () => {
    const w = Buffer.from(await send(refunds, "refund $42.00"));
    Buffer.from("$92.00").copy(w, w.indexOf(Buffer.from("$42.00")));
    expect(checkSpiffeCaller(await recv(w), REFUNDS, bindings)).toMatchObject({ ok: false, reason: "not_verified", rejectReason: "bad_signature" });
  });

  it("checks the trust domain and the ID shape", async () => {
    const r = await recv(await send(refunds, "x"));
    expect(checkSpiffeCaller(r, REFUNDS, bindings, { trustDomains: ["other.example"] })).toMatchObject({ reason: "untrusted_domain" });
    for (const bad of ["https://acme.example/x", "spiffe://ACME/x", "spiffe://a.example:443/x", "spiffe://a.example/../x", "spiffe://a.example//x", "spiffe://u@a.example/x"]) {
      expect(parseSpiffeId(bad)).toBeNull();
    }
    expect(parseSpiffeId(REFUNDS)).toEqual({ trustDomain: "acme.example", path: "/ns/prod/sa/refunds" });
    expect(checkSpiffeCaller(r, "toString", bindings)).toMatchObject({ reason: "bad_spiffe_id" });
  });
});
