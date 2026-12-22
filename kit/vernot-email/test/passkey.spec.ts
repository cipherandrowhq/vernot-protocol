// SPDX-License-Identifier: Apache-2.0
// Passkey (WebAuthn assertion) approval, attacked with a software authenticator.
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord } from "@vernotprotocol/sdk";
import { verifyAssertion, parseCoseKey, ChallengeStore, passkeyApprovalSigner } from "../src/passkey";
import { SoftAuthenticator } from "./sim/authenticator";
import { EmailTrail, verifyEmail, type Draft } from "../src";

const mk = () => { const a = new SoftAuthenticator(); return { a, key: parseCoseKey(a.coseKey()), o: (challenge: string, extra: object = {}) => ({ publicKey: parseCoseKey(a.coseKey()), rpId: a.rpId, origins: [a.origin], challenge, prevSignCount: 0, ...extra }) }; };
const chal = "Y2hhbGxlbmdlLTE";

describe("passkey assertion", () => {
  it("P1 a good assertion verifies and returns the new signCount", () => {
    const { a, o } = mk(); const r = verifyAssertion(a.assert({ challenge: chal }), o(chal));
    if (!r.ok) throw new Error(r.reason);
    expect(r).toMatchObject({ ok: true, signCount: 1, uv: true });
  });
  it("P2 wrong challenge, wrong origin, wrong rpId are refused", () => {
    const { a, o } = mk();
    expect(verifyAssertion(a.assert({ challenge: "other" }), o(chal)).ok).toBe(false);
    expect(verifyAssertion(a.assert({ challenge: chal, origin: "https://evil.example.com" }), o(chal)).ok).toBe(false);
    expect(verifyAssertion(a.assert({ challenge: chal, origin: "https://approve.example.com.evil.example" }), o(chal)).ok).toBe(false);
    expect(verifyAssertion(a.assert({ challenge: chal, rpId: "evil.example.com" }), o(chal)).ok).toBe(false);
    expect(verifyAssertion(a.assert({ challenge: chal, crossOrigin: true }), o(chal)).ok).toBe(false);
  });
  it("P3 wrong ceremony type (webauthn.create) is refused", () => {
    const { a, o } = mk(); expect(verifyAssertion(a.assert({ challenge: chal, type: "webauthn.create" }), o(chal)).ok).toBe(false);
  });
  it("P4 user-presence missing, or user-verification missing, is refused", () => {
    const { a, o } = mk();
    expect(verifyAssertion(a.assert({ challenge: chal, flags: 0x04 }), o(chal)).ok).toBe(false);
    expect(verifyAssertion(a.assert({ challenge: chal, flags: 0x01 }), o(chal)).ok).toBe(false);
    expect(verifyAssertion(a.assert({ challenge: chal, flags: 0x01 }), o(chal, { requireUV: false })).ok).toBe(true);
  });
  it("P5 signCount rollback or repeat is refused", () => {
    const { a, o } = mk();
    expect(verifyAssertion(a.assert({ challenge: chal, signCount: 5 }), o(chal, { prevSignCount: 5 })).ok).toBe(false);
    expect(verifyAssertion(a.assert({ challenge: chal, signCount: 3 }), o(chal, { prevSignCount: 5 })).ok).toBe(false);
    expect(verifyAssertion(a.assert({ challenge: chal, signCount: 6 }), o(chal, { prevSignCount: 5 })).ok).toBe(true);
  });
  it("P6 a signature from another key, or over other bytes, is refused", () => {
    const { a, o } = mk(); const b = new SoftAuthenticator();
    expect(verifyAssertion(b.assert({ challenge: chal }), o(chal)).ok).toBe(false);
    const x = a.assert({ challenge: chal }); const bad = { ...x, clientDataJSON: Buffer.from(Buffer.from(x.clientDataJSON).toString().replace("webauthn.get", "webauthn.get ")) };
    expect(verifyAssertion(bad, o(chal)).ok).toBe(false);
  });
  it("P7 the (r, n-s) twin of a signature verifies, but cannot be replayed: the challenge and signCount have moved on", () => {
    const { a, o } = mk(); const x = a.assert({ challenge: chal });
    const n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
    const der = Buffer.from(x.signature); const rl = der[3]; const r = der.subarray(4, 4 + rl); const sl = der[5 + rl]; const s = BigInt("0x" + der.subarray(6 + rl, 6 + rl + sl).toString("hex"));
    const sb = Buffer.from((n - s).toString(16).padStart(64, "0"), "hex"); const sbd = sb[0] & 0x80 ? Buffer.concat([Buffer.from([0]), sb]) : sb;
    const twin = { ...x, signature: Buffer.concat([Buffer.from([0x30, 2 + r.length + 2 + sbd.length, 0x02, r.length]), r, Buffer.from([0x02, sbd.length]), sbd]) };
    const first = verifyAssertion(x, o(chal)); expect(first.ok).toBe(true);
    expect(verifyAssertion(twin, o(chal, { prevSignCount: first.ok ? first.signCount : 0 })).ok).toBe(false);
  });
  it("P8 malformed DER and truncated authenticatorData are refused without throwing", () => {
    const { a, o } = mk(); const x = a.assert({ challenge: chal });
    for (const sig of [Buffer.alloc(0), Buffer.from([0x30]), Buffer.from(x.signature).subarray(0, 20), Buffer.concat([Buffer.from(x.signature), Buffer.from([0])]), Buffer.alloc(64, 1)])
      expect(() => verifyAssertion({ ...x, signature: sig }, o(chal))).not.toThrow();
    for (const sig of [Buffer.alloc(0), Buffer.from(x.signature).subarray(0, 20), Buffer.concat([Buffer.from(x.signature), Buffer.from([0])])]) expect(verifyAssertion({ ...x, signature: sig }, o(chal)).ok).toBe(false);
    expect(verifyAssertion({ ...x, authenticatorData: Buffer.from(x.authenticatorData).subarray(0, 36) }, o(chal)).ok).toBe(false);
    expect(verifyAssertion({ ...x, clientDataJSON: Buffer.from("{not json") }, o(chal)).ok).toBe(false);
  });
  it("P9 malformed CBOR public keys are refused without throwing", () => {
    const { a } = mk(); const good = Buffer.from(a.coseKey());
    for (const bad of [Buffer.alloc(0), Buffer.from([0xff]), good.subarray(0, 30), Buffer.concat([good, Buffer.from([0])]), Buffer.from([0xbf, 0xff]), Buffer.from([0xa1, 0x01, 0x02]), Buffer.from("a5010203262001215820" + "00".repeat(32) + "225820" + "00".repeat(32), "hex"), Buffer.from([0x9f, 0xff])])
      expect(() => parseCoseKey(bad)).toThrow();
  });
});

describe("challenge store", () => {
  it("P10 a challenge works once, only for its binding, and expires", () => {
    const s = new ChallengeStore(); const c = s.issue("trail|review|abc", 1000, 0);
    expect(s.consume(s.issue("trail|review|abc", 1000, 0), "trail|review|OTHER", 10)).toBe(false); // a wrong binding burns it
    expect(s.consume(c, "trail|review|abc", 10)).toBe(true);
    expect(s.consume(c, "trail|review|abc", 20)).toBe(false);
    const d = s.issue("b", 1000, 0); expect(s.consume(d, "b", 5000)).toBe(false);
    expect(s.consume("never-issued", "b", 1)).toBe(false);
  });
});

describe("passkey-gated approval of an email", () => {
  const d: Draft = { subject: "s", text: "Refund approved." };
  async function setup() {
    const agent = await createIdentity(), jane = await createIdentity(); const auth = new SoftAuthenticator(); const store = new ChallengeStore();
    const cred = { publicKey: parseCoseKey(auth.coseKey()), signCount: 0 };
    const seen: string[] = [];
    const sign = passkeyApprovalSigner({ approver: jane, store, credential: cred, rpId: auth.rpId, origins: [auth.origin], getAssertion: async (c) => { seen.push(c); return auth.assert({ challenge: c }); } });
    const t = EmailTrail.start({ agent }); await t.drafted(d);
    return { agent, jane, auth, store, cred, sign, seen, t, peers: [publicRecord(agent), publicRecord(jane)] };
  }
  it("P11 the passkey approval is recorded with method passkey and verifies", async () => {
    const s = await setup();
    await s.t.reviewed({ approver: s.jane, decision: "approved", draft: d, final: d, sign: s.sign });
    const c = await s.t.close();
    expect(c.records.find((x) => x.approval)!.approval!.method).toBe("passkey");
    expect((await verifyEmail(c.records, s.peers, { approvers: [s.jane.keyId] })).problems.join()).not.toMatch(/approval/);
    expect(s.cred.signCount).toBe(1);
  });
  it("P12 an assertion captured for approval A cannot be reused for approval B (other target)", async () => {
    const s = await setup();
    let first: any; let calls = 0;
    const sign = passkeyApprovalSigner({ approver: s.jane, store: s.store, credential: s.cred, rpId: s.auth.rpId, origins: [s.auth.origin], getAssertion: async (c) => (calls++ === 0 ? (first = s.auth.assert({ challenge: c })) : first) });
    await s.t.reviewed({ approver: s.jane, decision: "approved", draft: d, final: d, sign });
    const t2 = EmailTrail.start({ agent: s.agent }); await t2.drafted({ subject: "s", text: "Wire $9,000." });
    await expect(t2.reviewed({ approver: s.jane, decision: "approved", draft: { subject: "s", text: "Wire $9,000." }, final: { subject: "s", text: "Wire $9,000." }, sign })).rejects.toThrow();
  });
  it("P13 an assertion whose challenge was issued for another ceremony is refused, and the approval is not signed", async () => {
    const s = await setup(); const other = s.store.issue("some|other|ceremony", 60_000);
    const sign = passkeyApprovalSigner({ approver: s.jane, store: s.store, credential: s.cred, rpId: s.auth.rpId, origins: [s.auth.origin], getAssertion: async () => s.auth.assert({ challenge: other }) });
    await expect(s.t.reviewed({ approver: s.jane, decision: "approved", draft: d, final: d, sign })).rejects.toThrow();
    expect(s.t.trail.records.filter((r) => r.approval).length).toBe(0);
  });
  it("P14 a replayed assertion (same bytes, second review attempt) fails on signCount", async () => {
    const s = await setup(); let x: any;
    const sign = passkeyApprovalSigner({ approver: s.jane, store: s.store, credential: s.cred, rpId: s.auth.rpId, origins: [s.auth.origin], getAssertion: async (c) => (x ??= s.auth.assert({ challenge: c })) });
    await s.t.reviewed({ approver: s.jane, decision: "approved", draft: d, final: d, sign });
    const t2 = EmailTrail.start({ agent: s.agent }); await t2.drafted(d);
    await expect(t2.reviewed({ approver: s.jane, decision: "approved", draft: d, final: d, sign })).rejects.toThrow();
  });
  it("P15 UV missing at the authenticator means no approval", async () => {
    const s = await setup();
    const sign = passkeyApprovalSigner({ approver: s.jane, store: s.store, credential: s.cred, rpId: s.auth.rpId, origins: [s.auth.origin], getAssertion: async (c) => s.auth.assert({ challenge: c, flags: 0x01 }) });
    await expect(s.t.reviewed({ approver: s.jane, decision: "approved", draft: d, final: d, sign })).rejects.toThrow();
  });
});
