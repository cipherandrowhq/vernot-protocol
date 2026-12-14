import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord, vernot, freshId, nowIso } from "../sdk";
import { checkWagCaller, wagTokenHash, WAG_ATH_KEY, type WagClaims } from "../wag";

const ISS = "https://wip.acme.example";
const NOW = Date.parse("2026-12-10T06:00:00Z");

describe("WAG binding", async () => {
  const [refunds, planner, payments] = await Promise.all([1, 2, 3].map(() => createIdentity()));
  const peers = [publicRecord(refunds, "refunds", "acme"), publicRecord(planner, "planner", "acme"), publicRecord(payments, "payments", "acme")];
  const bindings = { [ISS]: { "agt_7f3a": [refunds.keyId], "agt_91c0": [planner.keyId] } };
  const claims = (over: Partial<WagClaims> = {}): WagClaims => ({ iss: ISS, sub: "agt_7f3a", exp: NOW / 1000 + 300, ...over });
  const TOKEN = "eyJ0eXAiOiJhdCtqd3QifQ.eyJzdWIiOiJhZ3RfN2YzYSJ9.sig";

  const send = (from: typeof refunds, content: string, token?: string) => vernot({ identity: from, peers }).sign({
    id: freshId(), type: "task_request", content, confidence: null,
    metadata: token ? { [WAG_ATH_KEY]: wagTokenHash(token) } : {}, timestamp: nowIso(), signature: "",
  }, payments.keyId);
  const receiver = () => vernot({ identity: payments, peers });

  it("accepts a message signed by the key bound to the token's sub", async () => {
    const r = await receiver().verify(await send(refunds, "refund $42.00", TOKEN), { anySender: true });
    expect(checkWagCaller(r, claims(), TOKEN, bindings, { nowMs: NOW }))
      .toEqual({ ok: true, iss: ISS, sub: "agt_7f3a", keyId: refunds.keyId });
  });

  it("refuses a stolen token used with another agent's key", async () => {
    const r = await receiver().verify(await send(planner, "refund $42.00", TOKEN), { anySender: true });
    expect(checkWagCaller(r, claims(), TOKEN, bindings, { nowMs: NOW })).toMatchObject({ ok: false, reason: "signer_not_agent" });
    expect(checkWagCaller(r, claims({ sub: "agt_unknown" }), TOKEN, bindings, { nowMs: NOW })).toMatchObject({ ok: false, reason: "no_binding" });
  });

  it("refuses a signed message moved onto a different token", async () => {
    const r = await receiver().verify(await send(refunds, "refund $42.00", TOKEN), { anySender: true });
    expect(checkWagCaller(r, claims(), TOKEN + "x", bindings, { nowMs: NOW })).toMatchObject({ ok: false, reason: "token_not_bound" });
    const unbound = await receiver().verify(await send(refunds, "refund $42.00"), { anySender: true });
    expect(checkWagCaller(unbound, claims(), TOKEN, bindings, { nowMs: NOW })).toMatchObject({ ok: false, reason: "token_not_bound" });
  });

  it("refuses a replayed message even with a valid token", async () => {
    const rx = receiver();
    const env = await send(refunds, "refund $42.00", TOKEN);
    expect(checkWagCaller(await rx.verify(env, { anySender: true }), claims(), TOKEN, bindings, { nowMs: NOW }).ok).toBe(true);
    expect(checkWagCaller(await rx.verify(env, { anySender: true }), claims(), TOKEN, bindings, { nowMs: NOW }))
      .toMatchObject({ ok: false, reason: "not_verified", rejectReason: "replay" });
  });

  it("checks issuer, expiry and claim shape", async () => {
    const r = await receiver().verify(await send(refunds, "x", TOKEN), { anySender: true });
    expect(checkWagCaller(r, claims({ iss: "https://evil.example" }), TOKEN, bindings, { nowMs: NOW })).toMatchObject({ reason: "no_binding" });
    expect(checkWagCaller(r, claims(), TOKEN, bindings, { trustedIssuers: ["https://other.example"], nowMs: NOW })).toMatchObject({ reason: "untrusted_issuer" });
    expect(checkWagCaller(r, claims({ exp: NOW / 1000 - 1 }), TOKEN, bindings, { nowMs: NOW })).toMatchObject({ reason: "token_expired" });
    expect(checkWagCaller(r, claims({ sub: "" }), TOKEN, bindings, { nowMs: NOW })).toMatchObject({ reason: "bad_claims" });
    expect(checkWagCaller(r, { iss: ISS, sub: "agt_7f3a" } as WagClaims, TOKEN, bindings, { nowMs: NOW })).toMatchObject({ reason: "token_expired" });
    expect(checkWagCaller(r, claims(), "", bindings, { nowMs: NOW })).toMatchObject({ reason: "bad_claims" });
    expect(checkWagCaller(r, claims({ sub: "toString" }), TOKEN, { [ISS]: {} }, { nowMs: NOW })).toMatchObject({ reason: "no_binding" });
  });
});
