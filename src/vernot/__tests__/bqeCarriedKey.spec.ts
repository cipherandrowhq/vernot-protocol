// Regression: the sender public key carried after the BQE signature (flags bit 0)
// must equal the resolved key. Before, its bytes could change and the wire still
// verified, so one message had many wires (harness finding 2).
import { describe, expect, it } from "vitest";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import {
  encodeVernotBQE, encodeVernotBQELegacyArchivalOnly, decodeVernotBQE, verifyBQEDisclosure, generateBQERecipientKeyPair,
} from "../encoderBQE";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import type { VernotJ } from "../core";

const msg = (): VernotJ => ({
  id: "resp_abc123def456", type: "deal_counter", content: "Counter at $1.95/mile",
  confidence: 0.88, metadata: {}, timestamp: new Date().toISOString(), signature: "",
});

describe("BQE carried sender key", () => {
  for (const suite of [0x02, 0x03] as const) {
    it(`suite 0x0${suite}: flipping any byte of the carried key is rejected`, async () => {
      const dsa = await generateMLDSA44KeyPair();
      const kem = generateBQERecipientKeyPair();
      const w = await encodeVernotBQE(msg(), dsa.secretKey, dsa.publicKey, kem.publicKey, { suite });
      expect((await decodeVernotBQE(w, dsa.publicKey, kem.secretKey)).verified).toBe(true);
      const start = w.length - dsa.publicKey.length;
      for (const i of [start, start + 1, start + 600, w.length - 1]) {
        const m = w.slice();
        m[i] ^= 0x01;
        const r = await decodeVernotBQE(m, dsa.publicKey, kem.secretKey);
        expect(r.verified).toBe(false);
        expect(r.rejectReason).toBe("key_mismatch");
      }
    });
  }

  it("suite 0x03 disclosure check also binds the carried key", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const w = await encodeVernotBQE(msg(), dsa.secretKey, dsa.publicKey, kem.publicKey);
    const r = await decodeVernotBQE(w, dsa.publicKey, kem.secretKey);
    expect((await verifyBQEDisclosure(w, dsa.publicKey, r.disclosureKey!)).verified).toBe(true);
    const m = w.slice();
    m[m.length - 1] ^= 0x80;
    const d = await verifyBQEDisclosure(m, dsa.publicKey, r.disclosureKey!);
    expect(d.verified).toBe(false);
    expect(d.rejectReason).toBe("key_mismatch");
  });

  it("legacy 0x01: carried key must match and nothing else may trail", async () => {
    const dsa = await generateMLDSA44KeyPair();
    const kem = ml_kem768.keygen();
    const w = await encodeVernotBQELegacyArchivalOnly(msg(), dsa.secretKey, dsa.publicKey, kem.publicKey);
    const o = { allowLegacy: true };
    expect((await decodeVernotBQE(w, dsa.publicKey, kem.secretKey, o)).verified).toBe(true);
    const m = w.slice();
    m[m.length - 5] ^= 0x01;
    expect((await decodeVernotBQE(m, dsa.publicKey, kem.secretKey, o)).rejectReason).toBe("key_mismatch");
    const longer = new Uint8Array(w.length + 1);
    longer.set(w);
    expect((await decodeVernotBQE(longer, dsa.publicKey, kem.secretKey, o)).verified).toBe(false);
  });
});
