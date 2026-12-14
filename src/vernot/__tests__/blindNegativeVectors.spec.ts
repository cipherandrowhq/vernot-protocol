// test-vectors/vernot-blind-negative.json (spec 10.4.1, redactable trails, receipt key rotation):
// every case must give the same verdict here as in the Python SDK (tests/test_blind_negative.py).
import { describe, expect, it } from "vitest";
import neg from "../../../test-vectors/vernot-blind-negative.json";
import published from "../../../test-vectors/vernot-blind.json";
import { blindDigestHex, blindRequestOf, blindStampRequest, checkBlindRequest, parseBlindRequest } from "../receipts/blind";
import { checkValueDigest } from "../trail";
import { jcs } from "../jcs";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import { verifyReceipt, type Receipt } from "../receipts/attestation";
import { hexToUint8 as unhex } from "../../lib/hex";
import { createHash } from "node:crypto";

const PK = unhex(published.public_key);
const pkFor = (s: string | undefined) => (s === undefined || s === "published" ? PK : unhex(s));

/** The verdict for one blind case, as a verifier holding the request or the kept wire reaches it. */
function blindVerdict(c: { request?: string; wire?: string; public_key?: string; receipt_message_sha256?: string }): string {
  const pk = pkFor(c.public_key);
  let req: Uint8Array;
  if (c.wire !== undefined) {
    try { req = blindRequestOf(unhex(c.wire), pk); } catch { return "message_mismatch"; }
  } else {
    req = unhex(c.request!);
    const v = checkBlindRequest(req, pk);
    if (v !== "ok") return v;
  }
  if (c.receipt_message_sha256 !== undefined && blindDigestHex(parseBlindRequest(req).mu) !== c.receipt_message_sha256) return "message_mismatch";
  return "ok";
}

describe("blind request negative vectors", () => {
  for (const c of neg.blind_request) {
    it(`${c.name} -> ${c.expect}`, () => expect(blindVerdict(c)).toBe(c.expect));
  }
  it("keeps bad_signature and message_mismatch apart", () => {
    const codes = new Set(neg.blind_request.map((c) => c.expect));
    for (const k of ["ok", "bad_signature", "key_mismatch", "blind_unsupported_format", "unknown_version", "truncated", "message_mismatch"]) expect(codes.has(k)).toBe(true);
  });
});

describe("salted value negative vectors", () => {
  for (const c of neg.salted_value) {
    it(`${c.name} -> ${c.expect}`, async () => {
      const signed = { vernot_digest: "sha256-salted-jcs", sha256: c.signed_sha256 };
      expect(await checkValueDigest(JSON.parse(c.value_json), c.salt, signed)).toBe(c.expect);
    });
  }
  it("JCS of the valid value matches the file", () => {
    expect(jcs(JSON.parse(neg.salted_value[0].value_json))).toBe(neg.jcs_of_valid_value);
  });
});

describe("receipt key rotation vectors", () => {
  const r = neg.receipt_rotation;
  const req = unhex(r.request);
  const keyRec = (pkHex: string, revokedAt: string | null): KeyRecord => {
    const pk = pkFor(pkHex);
    return {
      key_id: createHash("sha256").update(pk).digest("hex"), public_key: pk,
      algorithm: "ML-DSA-44", agent_id: "a", owner: "o", registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: revokedAt, formats: ["NQ2", "NQ3"],
    };
  };
  for (const c of r.cases) {
    it(`${c.name} -> ${c.expect}`, async () => {
      const receipt = (c.pinned ? { ...r.receipt, pinned_inclusion: r.receipt.inclusion } : r.receipt) as unknown as Receipt;
      const v = await verifyReceipt(receipt, req, {
        resolver: new StaticKeyResolver([keyRec(r.attester_public_key, c.attester_revoked_at)]),
        logs: [{ publicKey: unhex(r.log_public_key), origin: r.origin }],
        signerResolver: new StaticKeyResolver([keyRec(r.signer_public_key, null)]),
        ...(c.pinned ? { pinned: [{ ...r.pin, root: Uint8Array.from(Buffer.from(r.pin.root, "base64")) }] } : {}),
      });
      expect(v.ok ? "ok" : v.reason).toBe(c.expect);
    });
  }
});

describe("blind_low_entropy_id", () => {
  it("refuses a compact (48-bit) message id and accepts a 128-bit one", async () => {
    const k = await generateMLDSA44KeyPair();
    const base = { type: "agent_message" as const, content: "x", confidence: null, metadata: {}, timestamp: "2026-12-11T12:00:00.000Z", signature: "" };
    const compact = await encodeVernotNQ2({ ...base, id: "req_0123456789ab" }, k.secretKey, k.publicKey, "ab".repeat(32));
    expect(() => blindStampRequest(compact, k.publicKey)).toThrow(/^blind_low_entropy_id/);
    // Verifiers can still rebuild the request for a receipt issued before the rule.
    expect(blindRequestOf(compact, k.publicKey)).toHaveLength(2518);
    const random = await encodeVernotNQ2({ ...base, id: "req_0123456789abcdef0123456789abcdef" }, k.secretKey, k.publicKey, "ab".repeat(32));
    expect(blindStampRequest(random, k.publicKey)).toHaveLength(2518);
  });
});

describe("one number rule (I-JSON)", () => {
  it("jcs refuses integers beyond 2^53 - 1 with not_ijson instead of rounding", () => {
    expect(jcs(9007199254740991)).toBe("9007199254740991");
    expect(() => jcs(JSON.parse("9007199254740993"))).toThrow(/^not_ijson/);
    expect(() => jcs({ bytes: -9007199254740992 })).toThrow(/^not_ijson/);
    expect(jcs(1.5)).toBe("1.5");
    expect(jcs("9007199254740993")).toBe('"9007199254740993"');
  });
});
