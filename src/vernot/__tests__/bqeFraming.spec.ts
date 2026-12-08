/**
 * BQE suite 0x02 framing is exact: flag bits, signature length and total length (audit K12, L1/L3).
 */
import { describe, expect, it } from "vitest";
import { encodeVernotBQE, decodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import type { VernotJ } from "../core";

const msg: VernotJ = {
  id: "resp_abc123def456", type: "deal_counter", content: "Counter at $1.95/mile",
  confidence: 0.88, metadata: {}, timestamp: new Date().toISOString(), signature: "a".repeat(64),
};

async function setup() {
  const dsa = await generateMLDSA44KeyPair();
  const kem = generateBQERecipientKeyPair();
  const w = await encodeVernotBQE(msg, dsa.secretKey, dsa.publicKey, kem.publicKey, { suite: 0x02 });
  return { dsa, kem, w };
}

describe("BQE suite 0x02 framing", () => {
  it("accepts the wire as encoded", async () => {
    const { dsa, kem, w } = await setup();
    expect((await decodeVernotBQE(w, dsa.publicKey, kem.secretKey)).verified).toBe(true);
  });

  it("rejects reserved flag bits", async () => {
    const { dsa, kem, w } = await setup();
    w[5] |= 0x02;
    await expect(decodeVernotBQE(w, dsa.publicKey, kem.secretKey)).rejects.toThrow(/invalid_message.*flag/);
  });

  it("rejects trailing bytes", async () => {
    const { dsa, kem, w } = await setup();
    const longer = new Uint8Array(w.length + 1);
    longer.set(w);
    await expect(decodeVernotBQE(longer, dsa.publicKey, kem.secretKey)).rejects.toThrow(/invalid_message.*length/);
  });

  it("rejects a missing carried key when the flag says it is present", async () => {
    const { dsa, kem, w } = await setup();
    await expect(decodeVernotBQE(w.slice(0, w.length - 1312), dsa.publicKey, kem.secretKey)).rejects.toThrow(/invalid_message.*length|truncated/);
  });

  it("rejects a signature length other than 2420", async () => {
    const { dsa, kem, w } = await setup();
    const sAt = w.length - 1312 - 2420 - 2;
    new DataView(w.buffer).setUint16(sAt, 2419, false);
    await expect(decodeVernotBQE(w, dsa.publicKey, kem.secretKey)).rejects.toThrow(/invalid_message.*signature length/);
  });
});

describe("BQE suite 0x02 size cap (audit R2-A10): E <= 1,048,576", () => {
  it("the encoder refuses a plaintext over 1 MiB", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const metadata: Record<string, string> = {};
    for (let i = 0; i < 17; i++) metadata[`k${i}`] = "x".repeat(65_000);
    await expect(
      encodeVernotBQE({ ...msg, metadata }, dsa.secretKey, dsa.publicKey, kem.publicKey, { suite: 0x02 }),
    ).rejects.toThrow(/invalid_message.*1048576/);
  });

  it("the decoder refuses E over 1 MiB before verifying", async () => {
    const { dsa, kem, w } = await setup();
    const E = 1_048_577;
    const eAt = 62 + 1120 + 12;
    const wire = new Uint8Array(eAt + 4 + E + 16 + 2 + 2420);
    wire.set(w.subarray(0, eAt));
    wire[5] = 0x00;
    const dv = new DataView(wire.buffer);
    dv.setUint32(eAt, E, false);
    dv.setUint16(eAt + 4 + E + 16, 2420, false);
    await expect(decodeVernotBQE(wire, dsa.publicKey, kem.secretKey)).rejects.toThrow(/invalid_message: E 1048577/);
  });
});
