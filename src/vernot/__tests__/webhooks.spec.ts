import { describe, it, expect } from "vitest";
import {
  generateSigningKey, publicEntry, trustKeySet, signWebhook, verifyWebhook, verifyHmacV1,
  signHttpMessage, verifyHttpMessage, webhookReceiptWire, receiptWireMatches, b64,
  type SigningKey, type TrustedKey, type WebhookFacts,
} from "../webhooks";
import { ReplayGuard } from "../replayGuard";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import { LocalAttester } from "../receipts/attester";
import { inspectWire } from "../receipts/attestation";

const seed = (n: number, len = 32) => new Uint8Array(len).fill(n);
const pq = generateSigningKey("ml-dsa-44", seed(1));
const pq2 = generateSigningKey("ml-dsa-44", seed(2));
const ed = generateSigningKey("ed25519", seed(3));
const trust = (...ks: SigningKey[]): TrustedKey[] => trustKeySet({ keys: ks.map((k) => publicEntry(k)) });

const NOW = 1_764_800_000_000;
const now = () => NOW;
const facts: WebhookFacts = { endpointId: "ep_123", msgId: "msg_2Ab9", timestamp: NOW / 1000, body: '{"type":"invoice.paid","amount":4200}' };
const recv = (headers: Record<string, string>, over: Partial<{ endpointId: string; body: string }> = {}) =>
  ({ endpointId: over.endpointId ?? facts.endpointId, headers, body: over.body ?? (facts.body as string) });

describe("signed webhooks (Standard Webhooks layout, vn1 token)", () => {
  it("verifies a quantum-safe delivery", async () => {
    const h = signWebhook(facts, [pq]);
    expect(h["webhook-signature"]).toMatch(/^vn1,/);
    const v = await verifyWebhook(recv(h), { keys: trust(pq), now });
    expect(v).toMatchObject({ ok: true, msgId: "msg_2Ab9", pqKeyIds: [pq.keyId] });
  });

  it("refuses a changed body, another endpoint, or an untrusted key", async () => {
    const h = signWebhook(facts, [pq]);
    expect(await verifyWebhook(recv(h, { body: '{"type":"invoice.paid","amount":9999}' }), { keys: trust(pq), now })).toEqual({ ok: false, reason: "no_valid_signature" });
    expect(await verifyWebhook(recv(h, { endpointId: "ep_other" }), { keys: trust(pq), now })).toEqual({ ok: false, reason: "no_valid_signature" });
    expect(await verifyWebhook(recv(h), { keys: trust(pq2), now })).toEqual({ ok: false, reason: "no_valid_signature" });
  });

  it("refuses stale and future timestamps and a changed timestamp", async () => {
    const h = signWebhook(facts, [pq]);
    expect(await verifyWebhook(recv(h), { keys: trust(pq), now: () => NOW + 301_000 })).toEqual({ ok: false, reason: "stale" });
    expect(await verifyWebhook(recv(h), { keys: trust(pq), now: () => NOW - 301_000 })).toEqual({ ok: false, reason: "future" });
    const moved = { ...h, "webhook-timestamp": String(facts.timestamp + 1) };
    expect(await verifyWebhook(recv(moved), { keys: trust(pq), now })).toEqual({ ok: false, reason: "no_valid_signature" });
  });

  it("does not accept an Ed25519 or HMAC signature alone", async () => {
    const h = signWebhook(facts, [pq, ed], { hmacSecret: "whsec_" + b64(seed(9)) });
    const classicalOnly = { ...h, "webhook-signature": h["webhook-signature"].split(" ").filter((t) => !t.startsWith("vn1,")).join(" ") };
    expect(await verifyWebhook(recv(classicalOnly), { keys: trust(pq, ed), now })).toEqual({ ok: false, reason: "no_valid_signature" });
  });

  it("hybrid policy needs both vn1 and v2a", async () => {
    const both = signWebhook(facts, [pq, ed]);
    expect(await verifyWebhook(recv(both), { keys: trust(pq, ed), policy: "hybrid", now })).toMatchObject({ ok: true, classicalKeyIds: [ed.keyId] });
    const pqOnly = signWebhook(facts, [pq]);
    expect(await verifyWebhook(recv(pqOnly), { keys: trust(pq, ed), policy: "hybrid", now })).toEqual({ ok: false, reason: "hybrid_required" });
  });

  it("keeps Standard Webhooks v1 receivers working", () => {
    const secret = "whsec_" + b64(seed(9));
    const h = signWebhook(facts, [pq], { hmacSecret: secret });
    expect(verifyHmacV1(facts, h["webhook-signature"], secret)).toBe(true);
    expect(verifyHmacV1({ ...facts, body: "x" }, h["webhook-signature"], secret)).toBe(false);
  });

  it("rotates keys: both sign during overlap, a revoked key is dropped", async () => {
    const h = signWebhook(facts, [pq, pq2]);
    const set = { keys: [publicEntry(pq, { status: "revoked" }), publicEntry(pq2)] };
    expect(await verifyWebhook(recv(h), { keys: trustKeySet(set), now })).toMatchObject({ ok: true, pqKeyIds: [pq2.keyId] });
    const oldOnly = signWebhook(facts, [pq]);
    expect(await verifyWebhook(recv(oldOnly), { keys: trustKeySet(set), now })).toEqual({ ok: false, reason: "no_valid_signature" });
    const expired = { keys: [publicEntry(pq, { not_after: new Date(NOW - 1000).toISOString() })] };
    expect(await verifyWebhook(recv(oldOnly), { keys: trustKeySet(expired), now })).toEqual({ ok: false, reason: "no_valid_signature" });
  });

  it("refuses a key set whose kid does not match its key", () => {
    const bad = { ...publicEntry(pq), kid: pq2.keyId };
    expect(() => trustKeySet({ keys: [bad] })).toThrow(/kid/);
  });

  it("refuses a replay of the same delivery", async () => {
    const guard = new ReplayGuard({ now });
    const h = signWebhook(facts, [pq]);
    expect(await verifyWebhook(recv(h), { keys: trust(pq), replayGuard: guard, now })).toMatchObject({ ok: true, replay: "checked" });
    expect(await verifyWebhook(recv(h), { keys: trust(pq), replayGuard: guard, now })).toEqual({ ok: false, reason: "replay" });
  });

  it("refuses ids that would make the signed content ambiguous", () => {
    expect(() => signWebhook({ ...facts, endpointId: "ep.1" }, [pq])).toThrow(/endpoint_id/);
    expect(() => signWebhook({ ...facts, msgId: "a.b" }, [pq])).toThrow(/msg_id/);
  });

  it("needs an ml-dsa-44 key to sign", () => {
    expect(() => signWebhook(facts, [ed])).toThrow(/ml-dsa-44/);
  });
});

describe("signed API calls (RFC 9421, alg ml-dsa-44)", () => {
  const req = { method: "POST", url: "https://api.example.com/v1/payments?x=1", headers: { "content-type": "application/json" }, body: '{"amount":4200}' };
  const signed = (keys: SigningKey[], extra = {}) => {
    const add = signHttpMessage(req, keys, { created: NOW / 1000, nonce: "n-1", ...extra });
    return { ...req, headers: { ...req.headers, ...add } as Record<string, string> };
  };

  it("signs and verifies", async () => {
    const m = signed([pq]);
    expect(m.headers["signature-input"]).toContain('alg="ml-dsa-44"');
    expect(m.headers["signature-input"]).toContain('("@method" "@target-uri" "content-digest")');
    expect(await verifyHttpMessage(m, { keys: trust(pq), now })).toMatchObject({ ok: true, keyId: pq.keyId });
  });

  it("refuses a changed body, method or URL", async () => {
    const m = signed([pq]);
    expect(await verifyHttpMessage({ ...m, body: '{"amount":1}' }, { keys: trust(pq), now })).toEqual({ ok: false, reason: "digest_mismatch" });
    expect(await verifyHttpMessage({ ...m, method: "PUT" }, { keys: trust(pq), now })).toEqual({ ok: false, reason: "bad_signature" });
    expect(await verifyHttpMessage({ ...m, url: "https://api.example.com/v1/refunds?x=1" }, { keys: trust(pq), now })).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("checks age, expiry, tag and key", async () => {
    const m = signed([pq]);
    expect(await verifyHttpMessage(m, { keys: trust(pq), now: () => NOW + 301_000 })).toMatchObject({ ok: false });
    expect(await verifyHttpMessage(m, { keys: trust(pq), tag: "other", now })).toEqual({ ok: false, reason: "wrong_tag" });
    expect(await verifyHttpMessage(m, { keys: trust(pq2), now })).toEqual({ ok: false, reason: "unknown_key" });
    expect(await verifyHttpMessage(m, { keys: trust(pq), requireHeaders: ["content-type"], now })).toEqual({ ok: false, reason: "missing_component" });
  });

  it("hybrid: two labels over the same components", async () => {
    const m = signed([pq, ed]);
    expect(await verifyHttpMessage(m, { keys: trust(pq, ed), policy: "hybrid", now })).toMatchObject({ ok: true, classicalKeyId: ed.keyId });
    expect(await verifyHttpMessage(signed([pq]), { keys: trust(pq, ed), policy: "hybrid", now })).toEqual({ ok: false, reason: "hybrid_required" });
  });

  it("refuses a reused nonce", async () => {
    const guard = new ReplayGuard({ now });
    const m = signed([pq]);
    expect(await verifyHttpMessage(m, { keys: trust(pq), replayGuard: guard, now })).toMatchObject({ ok: true, replay: "checked" });
    expect(await verifyHttpMessage(m, { keys: trust(pq), replayGuard: guard, now })).toEqual({ ok: false, reason: "replay" });
  });

  it("refuses malformed signature fields", async () => {
    const m = signed([pq]);
    for (const bad of ['vn=("@method";created=1', "vn=(\"@method\");created=1;created=2", "vn=x"]) {
      expect(await verifyHttpMessage({ ...m, headers: { ...m.headers, "signature-input": bad } }, { keys: trust(pq), now })).toEqual({ ok: false, reason: "invalid_message" });
    }
  });
});

describe("webhook receipts", () => {
  it("builds an NQ2 wire the attester accepts and that binds the delivery", async () => {
    const wire = await webhookReceiptWire(facts, pq);
    expect(await receiptWireMatches(wire, facts, pq.publicKey)).toBe(true);
    expect(await receiptWireMatches(wire, { ...facts, body: "other" }, pq.publicKey)).toBe(false);
    expect(inspectWire(wire)).toMatchObject({ format: "NQ2", signerKeyId: pq.keyId });

    const rec: KeyRecord = {
      key_id: pq.keyId, public_key: pq.publicKey, algorithm: "ML-DSA-44", agent_id: "webhooks", owner: "acme.example",
      registered_at: new Date(NOW - 86_400_000).toISOString(), expires_at: null, revoked_at: null, formats: ["NQ2"],
    };
    const attesterKey = generateSigningKey("ml-dsa-44", seed(7));
    const attester = new LocalAttester({ keyPair: attesterKey, resolver: new StaticKeyResolver([rec]), now });
    const signedAtt = await attester.attest(wire, { logId: "0".repeat(64), logIndex: 0, notBefore: null });
    expect(signedAtt.attestation.signer_key_id).toBe(pq.keyId);
    expect(Object.values(signedAtt.attestation.results).every((r) => r === "pass")).toBe(true);
  });
});
