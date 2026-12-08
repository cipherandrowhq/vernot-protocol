/** ML-DSA-44 signatures on A2A Agent Cards (spec 12.5, A2A 1.0 section 8.4). */
import { describe, it, expect } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { createIdentity, publicRecord, kmsIdentity } from "../sdk";
import { StaticKeyResolver, type KeyResolver } from "../verifier";
import { signAgentCard, verifyAgentCard, cardPayload, type SignedAgentCard } from "../a2aCard";
import { localKeySigner } from "../kms/mlDsaSigner";
import { jcs } from "../jcs";

const card = (): SignedAgentCard => ({
  name: "Acme billing agent", description: "Invoices and refunds", version: "1.2.0",
  supportedInterfaces: [{ url: "https://agents.acme.example/a2a", protocolBinding: "JSONRPC" }],
  capabilities: { streaming: true, extensions: [{ uri: "urn:vernot:ext:sign:v1", required: true }] },
  skills: [{ id: "refund", name: "Refund", description: "Issue a refund", tags: ["billing"] }],
});

describe("signed Agent Cards", () => {
  it("signs and verifies, and keeps other signatures", async () => {
    const me = await createIdentity();
    const other = { protected: Buffer.from('{"alg":"ES256","kid":"k1"}').toString("base64url"), signature: "AAAA" };
    const signed = await signAgentCard({ ...card(), signatures: [other] }, me);
    expect(signed.signatures).toHaveLength(2);
    expect(signed.signatures![0]).toEqual(other);
    const r = await verifyAgentCard(signed, new StaticKeyResolver([publicRecord(me, "billing", "acme")]), { keyIds: [me.keyId] });
    expect(r).toEqual({ ok: true, keyId: me.keyId, agentId: "billing", owner: "acme" });
  });

  it("is a plain JWS: any ML-DSA-44 JOSE verifier can check it", async () => {
    const me = await createIdentity();
    const signed = await signAgentCard(card(), me);
    const s = signed.signatures![0];
    expect(JSON.parse(Buffer.from(s.protected, "base64url").toString())).toEqual({ alg: "ML-DSA-44", kid: me.keyId, typ: "JOSE" });
    // RFC 7515 signing input, built here without the module: protected "." base64url(JCS(card without signatures)).
    const { signatures: _s, ...rest } = signed;
    const input = new TextEncoder().encode(`${s.protected}.${Buffer.from(jcs(rest)).toString("base64url")}`);
    expect(ml_dsa44.verify(Buffer.from(s.signature, "base64url"), input, me.publicKey)).toBe(true);
    expect(cardPayload(signed)).toBe(jcs(card()));
  });

  it("refuses an edited card", async () => {
    const me = await createIdentity();
    const signed = await signAgentCard(card(), me);
    const res = new StaticKeyResolver([publicRecord(me)]);
    const moved = { ...signed, supportedInterfaces: [{ url: "https://evil.example/a2a", protocolBinding: "JSONRPC" }] };
    expect(await verifyAgentCard(moved, res, { keyIds: [me.keyId] })).toEqual({ ok: false, reason: "bad_signature" });
    const noSkill = { ...signed, capabilities: { streaming: true } };
    expect((await verifyAgentCard(noSkill, res, { keyIds: [me.keyId] })).ok).toBe(false);
  });

  it("needs a known, active key", async () => {
    const me = await createIdentity();
    const signed = await signAgentCard(card(), me);
    expect(await verifyAgentCard(signed, new StaticKeyResolver([]), { keyIds: [me.keyId] })).toEqual({ ok: false, reason: "key_unknown" });
    const revoked = { ...publicRecord(me), revoked_at: "2026-12-01T00:00:00Z" };
    expect(await verifyAgentCard(signed, new StaticKeyResolver([revoked]), { keyIds: [me.keyId] })).toEqual({ ok: false, reason: "key_revoked" });
    const down: KeyResolver = { resolve: () => { throw new Error("down"); } };
    expect(await verifyAgentCard(signed, down, { keyIds: [me.keyId] })).toEqual({ ok: false, reason: "unavailable" });
    expect(await verifyAgentCard(card(), new StaticKeyResolver([publicRecord(me)]), { keyIds: [me.keyId] })).toEqual({ ok: false, reason: "signature_required" });
  });

  it("refuses a kid swapped to another known key", async () => {
    const me = await createIdentity(), them = await createIdentity();
    const signed = await signAgentCard(card(), me);
    const s = signed.signatures![0];
    const forged = Buffer.from(JSON.stringify({ alg: "ML-DSA-44", typ: "JOSE", kid: them.keyId })).toString("base64url");
    const r = await verifyAgentCard({ ...signed, signatures: [{ ...s, protected: forged }] }, new StaticKeyResolver([publicRecord(me), publicRecord(them)]), { keyIds: [me.keyId, them.keyId] });
    expect(r).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("signs with a KMS-held key", async () => {
    const local = await createIdentity();
    const kms = await kmsIdentity(localKeySigner(local.secretKey, local.publicKey));
    const signed = await signAgentCard(card(), kms);
    expect((await verifyAgentCard(signed, new StaticKeyResolver([publicRecord(kms)]), { owner: "" })).ok).toBe(true);
  });

  it("refuses a card signed by a known key that is not the expected signer", async () => {
    const me = await createIdentity(), them = await createIdentity();
    const signed = await signAgentCard(card(), them);
    const res = new StaticKeyResolver([publicRecord(me, "billing", "acme"), publicRecord(them, "other", "mallory")]);
    expect(await verifyAgentCard(signed, res, { keyIds: [me.keyId] })).toEqual({ ok: false, reason: "wrong_signer" });
    expect(await verifyAgentCard(signed, res, { owner: "acme" })).toEqual({ ok: false, reason: "wrong_signer" });
    expect((await verifyAgentCard(signed, res, { agentId: "other", owner: "mallory" })).ok).toBe(true);
    await expect(verifyAgentCard(signed, res, {})).rejects.toThrow(/expect/);
  });

  it("refuses a protected header with duplicate members", async () => {
    const me = await createIdentity(), them = await createIdentity();
    const signed = await signAgentCard(card(), me);
    const dup = Buffer.from(`{"alg":"ML-DSA-44","typ":"JOSE","kid":"${them.keyId}","kid":"${me.keyId}"}`).toString("base64url");
    const r = await verifyAgentCard({ ...signed, signatures: [{ ...signed.signatures![0], protected: dup }] }, new StaticKeyResolver([publicRecord(me)]), { keyIds: [me.keyId] });
    expect(r).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("a hybrid identity cannot sign a card yet", async () => {
    await expect(signAgentCard(card(), await createIdentity({ hybrid: true }))).rejects.toThrow(/ML-DSA-44/);
  });
});
