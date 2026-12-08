/**
 * BQE suite 0x03: recipient key ID in the signed header, HKDF-SHA256 bound to both
 * key IDs and the nonce, a signed key commitment so the recipient can prove the
 * plaintext to a third party, and padding to 256-byte buckets (round-1 B3, B8;
 * round-2 crypto M3, L1).
 */
import { describe, expect, it } from "vitest";
import { encodeVernotBQE, decodeVernotBQE, generateBQERecipientKeyPair, verifyBQEDisclosure, BQE_SUITE } from "../encoderBQE";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { ReplayGuard } from "../replayGuard";
import type { VernotJ } from "../core";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const sha = async (b: Uint8Array) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
const msg = (content = "Approve PO 1182 for $4,200"): VernotJ => ({
  id: "req_0123456789ab", type: "approval_request", content, confidence: 0.75,
  metadata: { po: "1182" }, timestamp: new Date().toISOString(), signature: "",
});

async function setup(content?: string) {
  const s = await generateMLDSA44KeyPair();
  const r = generateBQERecipientKeyPair();
  const w = await encodeVernotBQE(msg(content), s.secretKey, s.publicKey, r.publicKey);
  return { s, r, w };
}

describe("BQE suite 0x03", () => {
  it("is what new messages use, and carries the recipient key ID", async () => {
    const { r, w } = await setup();
    expect(w[4]).toBe(BQE_SUITE.HYBRID_XWING_V3);
    expect(hex(w.slice(38, 70))).toBe(await sha(r.publicKey));
  });

  it("verifies and decrypts for the recipient", async () => {
    const { s, r, w } = await setup();
    const d = await decodeVernotBQE(w, s.publicKey, r.secretKey, { replayGuard: new ReplayGuard() });
    expect(d).toMatchObject({ verified: true, decrypted: true, suite: 0x03 });
    expect(d.msg).toMatchObject({ type: "approval_request", content: "Approve PO 1182 for $4,200", confidence: 0.75, metadata: { po: "1182" } });
  });

  it("refuses another recipient before decapsulating, without spending the nonce", async () => {
    const { s, r, w } = await setup();
    const other = generateBQERecipientKeyPair();
    const g = new ReplayGuard();
    expect((await decodeVernotBQE(w, s.publicKey, other.secretKey, { replayGuard: g })).rejectReason).toBe("recipient_mismatch");
    expect((await decodeVernotBQE(w, s.publicKey, r.secretKey, { replayGuard: g })).verified).toBe(true);
  });

  it("pads the ciphertext to a 256-byte bucket", async () => {
    const a = await setup("a");
    const b = await setup("ab");
    expect(a.w.length).toBe(b.w.length);
    const E = new DataView(a.w.buffer, a.w.byteOffset).getUint32(1246 + 12);
    expect(E % 256).toBe(0);
  });

  it("detects a changed recipient key ID or key commitment", async () => {
    for (const at of [40, 100]) {
      const { s, r, w } = await setup();
      w[at] ^= 1;
      expect((await decodeVernotBQE(w, s.publicKey, r.secretKey)).verified).toBe(false);
    }
  });

  it("lets the recipient prove the plaintext to a third party", async () => {
    const { s, r, w } = await setup();
    const d = await decodeVernotBQE(w, s.publicKey, r.secretKey);
    expect(d.disclosureKey).toBeInstanceOf(Uint8Array);
    const proof = await verifyBQEDisclosure(w, s.publicKey, d.disclosureKey!);
    expect(proof).toMatchObject({ verified: true });
    expect(proof.msg.content).toBe("Approve PO 1182 for $4,200");
    const wrong = new Uint8Array(d.disclosureKey!); wrong[0] ^= 1;
    expect((await verifyBQEDisclosure(w, s.publicKey, wrong)).verified).toBe(false);
  });

  it("refuses a disclosed key that is not 32 bytes, even when the signed commitment matches it (CRY-06)", async () => {
    const { s, w } = await setup();
    const te = new TextEncoder();
    const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
    // A sender signs a wire whose key commitment and ciphertext use a 16-byte key it chose.
    const k16 = crypto.getRandomValues(new Uint8Array(16));
    const header = w.slice(0, 126);
    header.set(new Uint8Array(await crypto.subtle.digest("SHA-256", cat(te.encode("vernot-bqe-v3-commit"), new Uint8Array([0]), k16))), 94);
    const A = cat(header, w.slice(126, 1246));
    const m = msg();
    const t = te.encode(JSON.stringify({ id: m.id, content: m.content, metadata: m.metadata, timestamp: m.timestamp }));
    const P = new Uint8Array(Math.ceil((4 + t.length) / 256) * 256);
    new DataView(P.buffer).setUint32(0, t.length, false);
    P.set(t, 4);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await crypto.subtle.importKey("raw", k16, { name: "AES-GCM" }, false, ["encrypt"]);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, tagLength: 128, additionalData: A }, key, P));
    const eLen = new Uint8Array(4);
    new DataView(eLen.buffer).setUint32(0, ct.length - 16, false);
    const U = cat(A, iv, eLen, ct);
    const sig = ml_dsa44.sign(U, s.secretKey, { context: te.encode("vernot-bqe-v3") });
    const forged = cat(U, new Uint8Array([2420 >> 8, 2420 & 0xff]), sig, s.publicKey);
    expect(await verifyBQEDisclosure(forged, s.publicKey, k16)).toMatchObject({ verified: false, rejectReason: "invalid_message" });
  });

  it("still decodes suite 0x02 when asked to send it", async () => {
    const s = await generateMLDSA44KeyPair();
    const r = generateBQERecipientKeyPair();
    const w = await encodeVernotBQE(msg(), s.secretKey, s.publicKey, r.publicKey, { suite: 0x02 });
    expect(w[4]).toBe(0x02);
    expect((await decodeVernotBQE(w, s.publicKey, r.secretKey)).verified).toBe(true);
  });
});
