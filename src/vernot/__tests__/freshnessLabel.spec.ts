/** Low-level decoders say when freshness was not checked (R2-A5: no silent old mode). */
import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, decodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, decodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { ReplayGuard } from "../replayGuard";
import type { VernotJ } from "../core";

const msg = (): VernotJ => ({ id: `task_${crypto.randomUUID().slice(0, 8)}`, type: "task_request", content: "Run", confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" });

describe("freshness label", () => {
  it("NQ v2: unchecked without a guard, checked with one", async () => {
    const k = await generateMLDSA44KeyPair();
    const w = await encodeVernotNQ2(msg(), k.secretKey, k.publicKey, k.keyId);
    expect((await decodeVernotNQ2(w, k.publicKey, { recipientKeyIds: [k.keyId] })).freshness).toBe("unchecked");
    expect((await decodeVernotNQ2(w, k.publicKey, { recipientKeyIds: [k.keyId], replayGuard: new ReplayGuard() })).freshness).toBe("checked");
  });

  it("BQE suite 0x03 and 0x02: unchecked without a guard, checked with one", async () => {
    const k = await generateMLDSA44KeyPair();
    const x = generateBQERecipientKeyPair();
    for (const suite of [0x03, 0x02] as const) {
      const w = await encodeVernotBQE(msg(), k.secretKey, k.publicKey, x.publicKey, { suite });
      expect((await decodeVernotBQE(w, k.publicKey, x.secretKey)).freshness).toBe("unchecked");
      expect((await decodeVernotBQE(w, k.publicKey, x.secretKey, { replayGuard: new ReplayGuard() })).freshness).toBe("checked");
    }
  });
});
