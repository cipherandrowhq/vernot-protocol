/** Checks test-vectors/vernot-v1.json (spec Section 19) against the reference code. The file is built without it. */
import { createDecipheriv, createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import fx from "../../../test-vectors/vernot-v1.json";
import { verifyBQEDisclosure } from "../encoderBQE";
import { bindToolResultChecked } from "../mcpEnvelope";
import { receiveVernot, type ReceiveResult } from "../receive";
import { ReplayGuard, type ReplayStore } from "../replayGuard";
import { StaticKeyResolver, type KeyResolver } from "../verifier";
import { jcs } from "../jcs";

const fromB64 = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));
const fromHex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));
const now = () => Date.parse(fx.verifier.now);
const known = new StaticKeyResolver([{
  key_id: fx.keys.signer_key_id_hex, public_key: fromB64(fx.keys.signer_public_key_b64), algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null,
}]);
const down: KeyResolver = { resolve: async () => { throw new Error("registry down"); } };
const noStore: ReplayStore = { addIfAbsent: async () => { throw new Error("store down"); } };
const recipientSecretKey = ml_kem768_x25519.keygen(fromHex(fx.keys.recipient_xwing_seed_hex)).secretKey;

type Policy = { require_signed?: boolean; check_digest?: boolean; registry?: string; replay_store?: string };
const receive = (w: Uint8Array, p: Policy = {}) => receiveVernot(w, {
  mode: "live", now, recipientSecretKey, recipientKeyIds: fx.verifier.own_key_ids,
  resolver: p.registry ? down : known,
  replayGuard: new ReplayGuard({ now, windowMs: fx.verifier.window_ms, maxSkewMs: fx.verifier.skew_ms, ...(p.replay_store ? { store: noStore } : {}) }),
  requireSigned: p.require_signed ?? fx.verifier.require_signed, checkDigest: p.check_digest ?? fx.verifier.check_digest,
});
const code = (r: ReceiveResult) => (r.result === "error" ? r.code : r.result);

describe("vernot-v1.json", () => {
  it("the published keys come from the published seeds", () => {
    expect(Buffer.from(ml_dsa44.keygen(fromHex(fx.keys.signer_seed_hex)).publicKey).toString("base64")).toBe(fx.keys.signer_public_key_b64);
  });

  // Opening the message below runs the whole schedule from the recipient's seed; this pins k and kc themselves.
  it("the listed k opens the message through its commitment, and another k does not", async () => {
    const k = fromHex(fx.bqe3_key_schedule.k_hex), pk = fromB64(fx.keys.signer_public_key_b64), wire = fromB64(fx.bqe3[0].wire_b64);
    expect(Buffer.from(wire.slice(0, 1246)).toString("hex")).toBe(fx.bqe3_key_schedule.A_hex);
    expect(await verifyBQEDisclosure(wire, pk, k)).toMatchObject({ verified: true });
    // Rebuild the wire from the listed parts, and T from C, so no listed value goes unchecked.
    const at = (n: "A_hex" | "gcm_nonce_hex" | "C_hex" | "tag_hex" | "Pt_hex" | "T_hex") => Buffer.from(fx.bqe3_key_schedule[n], "hex");
    const E = Buffer.alloc(4); E.writeUInt32BE(at("C_hex").length);
    const U = Buffer.concat([at("A_hex"), at("gcm_nonce_hex"), E, at("C_hex"), at("tag_hex")]);
    expect(Buffer.compare(U, Buffer.from(wire.slice(0, U.length)))).toBe(0);
    expect(createHash("sha256").update(U).digest("hex")).toBe(fx.bqe3_key_schedule.U_sha256_hex);
    const d = createDecipheriv("aes-256-gcm", k, at("gcm_nonce_hex")).setAAD(at("A_hex")).setAuthTag(at("tag_hex"));
    const Pt = Buffer.concat([d.update(at("C_hex")), d.final()]);
    expect(Pt.toString("hex")).toBe(fx.bqe3_key_schedule.Pt_hex);
    expect(Pt.subarray(4, 4 + Pt.readUInt32BE(0)).toString("hex")).toBe(fx.bqe3_key_schedule.T_hex);
    const enc = ml_kem768_x25519.encapsulate(fromB64(fx.keys.recipient_xwing_public_key_b64), fromHex(fx.bqe3_key_schedule.eseed_hex));
    expect(Buffer.from(enc.cipherText).toString("hex")).toBe(fx.bqe3_key_schedule.ct_hex);
    expect(Buffer.from(enc.sharedSecret).toString("hex")).toBe(fx.bqe3_key_schedule.ss_hex);
    k[0] ^= 1;
    expect(await verifyBQEDisclosure(wire, pk, k)).toMatchObject({ verified: false });
  });

  for (const v of fx.bqe3) it(`BQE 0x03: ${v.description} -> ${v.expect}`, async () => expect(code(await receive(fromB64(v.wire_b64)))).toBe(v.expect));
  for (const v of fx.envelope) it(`envelope: ${v.description} -> ${v.expect}`, async () => expect(code(await receive(new TextEncoder().encode(v.json)))).toBe(v.expect));
  for (const v of fx.policy as { description: string; expect: string; text?: string; bytes_b64?: string; verifier: Policy }[]) {
    it(`policy: ${v.description} -> ${v.expect}`, async () => {
      expect(code(await receive(v.text !== undefined ? new TextEncoder().encode(v.text) : fromB64(v.bytes_b64!), v.verifier))).toBe(v.expect);
    });
  }
  for (const v of fx.reply_signer as { description: string; expect: string; signer: { key_id: string; agent_id: string; owner: string }; expected: { key_ids?: string[]; agent_id?: string; owner?: string } }[]) {
    it(`reply signer: ${v.description} -> ${v.expect}`, async () => {
      const result = { content: [{ type: "text", text: "ok" }] };
      const content = jcs({ content: result.content, isError: false });
      const b = await bindToolResultChecked(result as never, { id: "r", type: "tool_result", content, confidence: null, metadata: { in_reply_to: "q" }, timestamp: fx.verifier.now, signature: "" }, "q", "NQ2", {
        signer: { keyId: v.signer.key_id, agentId: v.signer.agent_id, owner: v.signer.owner },
        expected: { ...(v.expected.key_ids ? { keyIds: v.expected.key_ids } : {}), agentId: v.expected.agent_id, owner: v.expected.owner },
      });
      expect(b.ok ? "ok" : b.reason).toBe(v.expect);
    });
  }
});
