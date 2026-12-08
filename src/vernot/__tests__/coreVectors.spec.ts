/**
 * Checks the reference code against test-vectors/vernot-core.json
 * (docs/spec/VERNOT-SPEC.md, Section 18).
 */
import { describe, expect, it } from "vitest";
import fixtureJson from "../../../test-vectors/vernot-core.json";
import { signMessage, type VernotJ } from "../core";
import { encodeVernotN, decodeVernotN } from "../encoderN";
import { decodeVernotNQ, decodeVernotNQ2 } from "../encoderNQ";
import { decodeVernotBQE } from "../encoderBQE";
import { ReplayGuard } from "../replayGuard";

const fx = fixtureJson as unknown as {
  keys: Record<string, string>;
  core: Array<{ message: VernotJ; j_digest_hex: string; n_wire_hex: string }>;
  nq: Array<{ message: VernotJ; wire_b64: string }>;
  bqe: Array<{ message: VernotJ; sent_at_ms: number; wire_b64: string }>;
  bqe_negative: Array<{ description: string; byte_offset: number; xor?: number; set?: number; expect: string }>;
  nq2: Array<{ message: VernotJ; to_hex: string; wire_b64: string }>;
  nq2_negative: Array<{ description: string; from_end?: number; byte_offset?: number; xor: number; expect: string }>;
  bqe3: Array<{ message: VernotJ; sent_at_ms: number; wire_b64: string }>;
  bqe3_negative: Array<{ description: string; byte_offset: number; xor?: number; set?: number; expect: string }>;
};

const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const signerPk = fromB64(fx.keys.signer_public_key_b64);
const recipientSk = fromB64(fx.keys.recipient_secret_key_b64);

describe("VERNOT-J digests and VERNOT-N wire bytes", () => {
  for (const v of fx.core) {
    it(`J digest: ${v.message.id}`, async () => {
      const m = v.message;
      expect(await signMessage(m.id, m.type, m.content, m.timestamp)).toBe(v.j_digest_hex);
    });

    it(`N encodes byte-identically: ${v.message.id}`, async () => {
      expect(toHex(await encodeVernotN(v.message))).toBe(v.n_wire_hex);
    });

    it(`N decodes back: ${v.message.id}`, () => {
      const bytes = Uint8Array.from(v.n_wire_hex.match(/../g)!.map((h) => parseInt(h, 16)));
      const d = decodeVernotN(bytes);
      expect(d.id).toBe(v.message.id);
      expect(d.content).toBe(v.message.content);
      expect(d.metadata).toEqual(v.message.metadata);
      expect(d.timestamp).toBe(v.message.timestamp);
      expect(d.signature).toBe(v.j_digest_hex);
    });
  }
});

describe("VERNOT-NQ vectors", () => {
  for (const v of fx.nq) {
    it(`verifies: ${v.message.id}`, async () => {
      const r = await decodeVernotNQ(fromB64(v.wire_b64), signerPk);
      expect(r.verified).toBe(true);
      expect(r.keyId).toBe(fx.keys.signer_key_id_hex);
      expect(r.msg.content).toBe(v.message.content);
    });

    it(`rejects a changed content byte: ${v.message.id}`, async () => {
      const w = fromB64(v.wire_b64);
      w[20] ^= 0x01;
      let verified = false;
      try { verified = (await decodeVernotNQ(w, signerPk)).verified; } catch { verified = false; }
      expect(verified).toBe(false);
    });
  }
});

describe("VERNOT-BQE suite 0x02 vectors", () => {
  for (const v of fx.bqe) {
    it(`verifies and decrypts: ${v.message.id}`, async () => {
      const guard = new ReplayGuard({ now: () => v.sent_at_ms });
      const r = await decodeVernotBQE(fromB64(v.wire_b64), signerPk, recipientSk, { replayGuard: guard });
      expect(r.verified).toBe(true);
      expect(r.decrypted).toBe(true);
      expect(r.sentAtMs).toBe(v.sent_at_ms);
      expect(r.msg.content).toBe(v.message.content);
      expect(r.msg.metadata).toEqual(v.message.metadata);

      const again = await decodeVernotBQE(fromB64(v.wire_b64), signerPk, recipientSk, { replayGuard: guard });
      expect(again.rejectReason).toBe("replay");
    });
  }

  for (const n of fx.bqe_negative) {
    it(`rejects: ${n.description}`, async () => {
      const w = fromB64(fx.bqe[0].wire_b64);
      if (n.set !== undefined) w[n.byte_offset] = n.set;
      else w[n.byte_offset] ^= n.xor!;
      if (n.expect === "unknown_suite") {
        await expect(decodeVernotBQE(w, signerPk, recipientSk)).rejects.toThrow(/unknown suite/);
        return;
      }
      const r = await decodeVernotBQE(w, signerPk, recipientSk);
      expect(r.verified).toBe(false);
      expect(r.rejectReason).toBe(n.expect);
    });
  }
});

describe("VERNOT-NQ version 2 vectors", () => {
  const me = fx.keys.recipient_signing_key_id_hex;
  for (const v of fx.nq2) {
    it(`verifies at its recipient: ${v.message.id}`, async () => {
      const r = await decodeVernotNQ2(fromB64(v.wire_b64), signerPk, { recipientKeyIds: [me] });
      expect(r).toMatchObject({ verified: true, to: v.to_hex, keyId: fx.keys.signer_key_id_hex });
      expect(r.msg.content).toBe(v.message.content);
      expect(r.msg.metadata).toEqual(v.message.metadata);
    });
  }
  it("is refused elsewhere", async () => {
    const r = await decodeVernotNQ2(fromB64(fx.nq2[0].wire_b64), signerPk, { recipientKeyIds: ["11".repeat(32)] });
    expect(r.rejectReason).toBe("recipient_mismatch");
  });
  for (const n of fx.nq2_negative) {
    it(`rejects: ${n.description}`, async () => {
      const w = fromB64(fx.nq2[0].wire_b64);
      const at = n.from_end !== undefined ? w.length - n.from_end : n.byte_offset!;
      w[at] ^= n.xor;
      const r = await decodeVernotNQ2(w, signerPk, { recipientKeyIds: [me] });
      expect(r.rejectReason).toBe(n.expect);
    });
  }
});

describe("VERNOT-BQE suite 0x03 vectors", () => {
  for (const v of fx.bqe3) {
    it(`verifies and decrypts: ${v.message.id}`, async () => {
      const guard = new ReplayGuard({ now: () => v.sent_at_ms });
      const r = await decodeVernotBQE(fromB64(v.wire_b64), signerPk, recipientSk, { replayGuard: guard });
      expect(r).toMatchObject({ verified: true, decrypted: true, suite: 3, sentAtMs: v.sent_at_ms });
      expect(r.msg.content).toBe(v.message.content);
      expect(r.msg.metadata).toEqual(v.message.metadata);
    });
  }
  for (const n of fx.bqe3_negative) {
    it(`rejects: ${n.description}`, async () => {
      const w = fromB64(fx.bqe3[0].wire_b64);
      if (n.set !== undefined) w[n.byte_offset] = n.set;
      else w[n.byte_offset] ^= n.xor!;
      const r = await decodeVernotBQE(w, signerPk, recipientSk);
      expect(r.verified).toBe(false);
      expect(r.rejectReason).toBe(n.expect);
    });
  }
});
