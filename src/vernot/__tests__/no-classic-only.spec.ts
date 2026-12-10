/**
 * No classic-only path: every VERNOT signature a verifier accepts must include ML-DSA.
 * Hybrid (ML-DSA + Ed25519) is fine; Ed25519 alone is a downgrade and must be refused.
 */
import { describe, it, expect } from "vitest";
import { compositeKeygen, compositeSign, compositeVerify } from "../composite";
import { signJ } from "../signedJ";
import { createIdentity } from "../sdk";
import { keyAllowsFormat, keyRecordProblem } from "../verifier";
import {
  generateSigningKey, publicEntry, trustKeySet, signWebhook, verifyWebhook,
  signHttpMessage, verifyHttpMessage, type SigningKey,
} from "../webhooks";

const seed = (n: number) => new Uint8Array(32).fill(n);
const MLDSA44_SIG = 2420;
const NOW = 1_764_800_000_000;
const now = () => NOW;
const pq = generateSigningKey("ml-dsa-44", seed(1));
const ed = generateSigningKey("ed25519", seed(3));
const trust = (...ks: SigningKey[]) => trustKeySet({ keys: ks.map((k) => publicEntry(k)) });

describe("no classic-only signing or verifying", () => {
  it("composite verify fails when the ML-DSA half is missing or wrong", () => {
    const { publicKey, secretKey } = compositeKeygen(new Uint8Array(64).fill(7));
    const msg = new TextEncoder().encode("pay 4200");
    const sig = compositeSign(msg, secretKey);
    expect(compositeVerify(sig, msg, publicKey)).toBe(true);
    const noPq = sig.slice(); noPq.fill(0, 0, MLDSA44_SIG);
    expect(compositeVerify(noPq, msg, publicKey)).toBe(false);
    expect(compositeVerify(sig.slice(MLDSA44_SIG), msg, publicKey)).toBe(false);
    const noEd = sig.slice(); noEd.fill(0, MLDSA44_SIG);
    expect(compositeVerify(noEd, msg, publicKey)).toBe(false);
  });

  it("an Ed25519-only key record is refused, and no message format accepts one", () => {
    expect(keyRecordProblem({ key_id: "k", public_key: ed.publicKey, algorithm: "Ed25519", expires_at: null, revoked_at: null })).toMatch(/algorithm/);
    for (const fmt of ["NQ", "NQ2", "NQ3", "NQ4", "NQ5", "NQ6", "BQE2", "BQE3", "BQE4", "BQE5", "SJ1"]) {
      expect(keyAllowsFormat({ algorithm: "Ed25519" }, fmt)).toBe(false);
    }
  });

  it("SJ1 refuses to sign with a classic-only algorithm", async () => {
    const msg = { id: "m1", type: "task_request", content: "x", confidence: 1, metadata: {}, timestamp: "2026-12-10T00:00:00Z" };
    await expect(signJ(msg as never, { alg: "Ed25519" as never, secretKey: ed.secretKey, publicKey: ed.publicKey } as never, "a".repeat(64))).rejects.toThrow();
  });

  it("new identities are ML-DSA or hybrid, never classic only", async () => {
    expect((await createIdentity()).alg).toBe("ML-DSA-44");
    expect((await createIdentity({ hybrid: true })).alg).toBe("MLDSA44-Ed25519");
    await expect(createIdentity({ alg: "Ed25519" as never })).rejects.toThrow();
  });

  it("webhooks: an Ed25519-only key cannot sign, and an Ed25519-only delivery is refused", async () => {
    const facts = { endpointId: "ep_123", msgId: "msg_1", timestamp: NOW / 1000, body: "{}" };
    expect(() => signWebhook(facts, [ed])).toThrow(/ml-dsa-44/);
    const h = signWebhook(facts, [pq, ed]);
    const edOnly = { ...h, "webhook-signature": h["webhook-signature"].split(" ").filter((t) => !t.startsWith("vn1,")).join(" ") };
    expect(await verifyWebhook({ endpointId: facts.endpointId, headers: edOnly, body: facts.body }, { keys: trust(pq, ed), now }))
      .toEqual({ ok: false, reason: "no_valid_signature" });
    expect(await verifyWebhook({ endpointId: facts.endpointId, headers: edOnly, body: facts.body }, { keys: trust(pq, ed), policy: "hybrid", now }))
      .toMatchObject({ ok: false });
  });

  it("signed HTTP calls: an Ed25519-only key cannot sign, and the classic label alone is refused", async () => {
    const req = { method: "POST", url: "https://api.example.com/v1/pay", headers: { "content-type": "application/json" }, body: "{}" };
    expect(() => signHttpMessage(req, [ed], { created: NOW / 1000, nonce: "n" })).toThrow(/ml-dsa-44/);
    const add = signHttpMessage(req, [pq, ed], { created: NOW / 1000, nonce: "n" });
    // Keep only the classic label in both headers.
    const only = (v: string) => v.split(/,\s*(?=vnc=)/).find((p) => p.startsWith("vnc=")) ?? "";
    const edOnly = { ...req, headers: { ...req.headers, ...add, "signature-input": only(add["signature-input"]), signature: only(add["signature"]) } };
    expect(edOnly.headers["signature-input"]).toMatch(/^vnc=/);
    for (const policy of ["pq", "hybrid"] as const) {
      expect(await verifyHttpMessage(edOnly, { keys: trust(pq, ed), policy, now })).toMatchObject({ ok: false });
    }
  });
});
