/**
 * A validly signed BQE message whose header or plaintext breaks Section 4 is refused,
 * with no message fields (round-2 crypto M1, L7).
 */
import { describe, expect, it } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { encodeVernotBQE, decodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import type { VernotJ } from "../core";

const te = new TextEncoder();
const sha = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));
const cat = (...a: Uint8Array[]) => {
  const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let i = 0;
  for (const x of a) { o.set(x, i); i += x.length; } return o;
};
const msg: VernotJ = {
  id: "req_0123456789ab", type: "deal_proposal", content: "hi", confidence: 0.5,
  metadata: { a: 1 }, timestamp: new Date().toISOString(), signature: "",
};

/** Re-sign a real wire with a chosen header patch and plaintext, as a malicious signer would. */
async function forge(plaintext: string | Uint8Array, patch: (h: Uint8Array) => void = () => {}) {
  const dsa = await generateMLDSA44KeyPair();
  const kem = generateBQERecipientKeyPair();
  const good = await encodeVernotBQE(msg, dsa.secretKey, dsa.publicKey, kem.publicKey, { suite: 0x02 });
  const hdr = good.slice(0, 62); patch(hdr);
  const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(kem.publicKey);
  const A = cat(hdr, cipherText);
  const k = await crypto.subtle.importKey("raw", await sha(cat(sharedSecret, te.encode("vernot-bqe-v2-aes-key"))), { name: "AES-GCM" }, false, ["encrypt"]);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: A }, k, typeof plaintext === "string" ? te.encode(plaintext) : plaintext));
  const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, ct.length - 16);
  const U = cat(A, nonce, len, ct);
  const sg = ml_dsa44.sign(U, dsa.secretKey, { context: te.encode("vernot-bqe-v2") });
  const sl = new Uint8Array(2); new DataView(sl.buffer).setUint16(0, sg.length);
  return { w: cat(U, sl, sg, dsa.publicKey), dsa, kem };
}

const body = (o: Record<string, unknown>) => JSON.stringify({ id: msg.id, content: msg.content, metadata: msg.metadata, timestamp: msg.timestamp, ...o });

async function expectRefused(plaintext: string | Uint8Array, patch?: (h: Uint8Array) => void) {
  const { w, dsa, kem } = await forge(plaintext, patch);
  const r = await decodeVernotBQE(w, dsa.publicKey, kem.secretKey);
  expect(r.verified).toBe(false);
  expect(r.rejectReason).toMatch(/^(invalid_message|unknown_type)$/);
  expect(r.msg.content).toBe("");
}

describe("BQE suite 0x02 strict plaintext", () => {
  it("accepts a well-formed forged wire (control) and returns an empty signature field", async () => {
    const { w, dsa, kem } = await forge(body({}));
    const r = await decodeVernotBQE(w, dsa.publicKey, kem.secretKey);
    expect(r.verified).toBe(true);
    expect(r.msg.signature).toBe("");
  });
  it("refuses an unknown type byte", () => expectRefused(body({}), (h) => { h[1] = 0x7e; }));
  it("refuses confidence above 1", () => expectRefused(body({}), (h) => new DataView(h.buffer).setUint16(2, 60000)));
  it("refuses an extra member", () => expectRefused(body({ extra: "x" })));
  it("refuses an integer that JSON.parse would round", () => expectRefused(body({}).replace('"a":1', '"a":9007199254740993')));
  it("refuses a missing member", () => expectRefused(JSON.stringify({ id: msg.id, content: msg.content, timestamp: msg.timestamp })));
  it("refuses a duplicate member", () => expectRefused(body({}).slice(0, -1) + ',"id":"dup"}'));
  it("refuses whitespace-only content", () => expectRefused(body({ content: "   " })));
  it("refuses an empty id", () => expectRefused(body({ id: "" })));
  it("refuses a bad timestamp", () => expectRefused(body({ timestamp: "garbage" })));
  it("refuses arrays in metadata", () => expectRefused(body({ metadata: { x: [1, 2] } })));
  it("refuses invalid UTF-8", async () => {
    const pt = te.encode(body({ content: "hiX" }));
    pt[pt.indexOf(0x58)] = 0xc3; // a lone UTF-8 lead byte
    await expectRefused(pt);
  });
});
