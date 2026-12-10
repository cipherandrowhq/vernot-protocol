// Blind stamps (spec 10.4.1): the stamp service gets key_id, mu and the signature, never the
// message. Receipts verify against the full wire, and against the blind request itself.
import { describe, expect, it } from "vitest";
import vectors from "../../../test-vectors/vernot-blind.json";
import { encodeVernotNQ2, encodeVernotNQ3, generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import type { KeyRecord, KeyResolver } from "../verifier";
import type { VernotJ } from "../core";
import { ReceiptLog, MemoryLogStore, LocalAttester, CORE_RULE_SET } from "../receipts/log";
import { verifyReceipt, type Receipt, type ReceiptVerifyOptions } from "../receipts/attestation";
import {
  BLIND_REQUEST_SIZE, BLIND_RULE_SET, blindDigestHex, blindStampRequest, isBlindRequest, parseBlindRequest, stampModeRefusal,
  BLIND_DEFAULT_SINCE, defaultStampModeFor,
} from "../receipts/blind";
import { Stamper } from "../stampQueue";
import { bytesToHex, hexToUint8 as hexToBytes } from "../../lib/hex";

const ORIGIN = "blind.test/vernot/v1";
const SECRET = "Ship lane CHI-DAL at $2.10 for ACME";
type Kp = Awaited<ReturnType<typeof generateMLDSA44KeyPair>>;

const rec = (k: Kp, extra: Partial<KeyRecord> = {}): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null, ...extra,
});
const msg = (): VernotJ => ({
  id: `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, type: "agent_message", content: SECRET,
  confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "",
});

class MutableResolver implements KeyResolver {
  constructor(public recs: Map<string, KeyRecord>) {}
  resolve(id: string) { return this.recs.get(id) ?? null; }
}

async function setup() {
  const [sender, recipient, attester, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
  const signers = new MutableResolver(new Map([
    [sender.keyId, rec(sender, { formats: ["NQ", "NQ2", "NQ3", "BQE"] })], [recipient.keyId, rec(recipient)],
  ]));
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, attester: new LocalAttester({ keyPair: attester, resolver: signers }), logKey });
  const attesters = new MutableResolver(new Map([[attester.keyId, rec(attester)]]));
  const verify: ReceiptVerifyOptions = { resolver: attesters, logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }], signerResolver: signers };
  const nq2 = () => encodeVernotNQ2(msg(), sender.secretKey, sender.publicKey, recipient.keyId);
  const nq3 = () => encodeVernotNQ3(msg(), sender.secretKey, sender.publicKey, recipient.keyId);
  return { sender, recipient, attester, logKey, signers, log, verify, nq2, nq3 };
}

const clone = (r: Receipt): Receipt => JSON.parse(JSON.stringify(r));
const contains = (hay: Uint8Array, needle: Uint8Array) => {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
};
const SECRET_BYTES = new TextEncoder().encode(SECRET);

describe("blind request", () => {
  it("is 2518 bytes and holds no message bytes", async () => {
    const s = await setup();
    for (const wire of [await s.nq2(), await s.nq3()]) {
      expect(contains(wire, SECRET_BYTES)).toBe(true);
      const req = blindStampRequest(wire, s.sender.publicKey);
      expect(req.length).toBe(BLIND_REQUEST_SIZE);
      expect(isBlindRequest(req)).toBe(true);
      expect(contains(req, SECRET_BYTES)).toBe(false);
      // Nothing from the signed part of the wire except the key_id goes out.
      const signed = wire.slice(0, wire.length - 2420 - 32);
      for (let i = 0; i + 16 <= signed.length; i += 8) expect(contains(req, signed.slice(i, i + 16))).toBe(false);
      const p = parseBlindRequest(req);
      expect(p.keyId).toBe(s.sender.keyId);
      expect(p.version).toBe(wire[0]);
    }
  });

  it("refuses the wrong public key and formats it cannot blind", async () => {
    const s = await setup();
    const w = await s.nq2();
    expect(() => blindStampRequest(w, s.recipient.publicKey)).toThrow("key_mismatch");
    const bqe = await encodeVernotBQE(msg(), s.sender.secretKey, s.sender.publicKey, generateBQERecipientKeyPair().publicKey);
    expect(() => blindStampRequest(bqe, s.sender.publicKey)).toThrow("blind_unsupported_format");
    expect(() => parseBlindRequest(new Uint8Array(10).fill(0xb1))).toThrow("truncated");
  });
});

describe("blind stamps in the receipt log", () => {
  for (const fmt of ["NQ2", "NQ3"] as const) {
    it(`${fmt}: logs a blind request; the receipt verifies against the wire and the request`, async () => {
      const s = await setup();
      const wire = fmt === "NQ2" ? await s.nq2() : await s.nq3();
      const req = blindStampRequest(wire, s.sender.publicKey);
      const r = await s.log.attest(req);
      expect(r.attestation).toMatchObject({
        message_format: fmt, signer_key_id: s.sender.keyId, recipient_key_id: null, rule_set: BLIND_RULE_SET,
        results: { signature: "pass", key_status: "pass" }, message_sha256: blindDigestHex(parseBlindRequest(req).mu),
      });
      expect(JSON.stringify(r)).not.toContain("CHI-DAL");
      expect(await verifyReceipt(clone(r), wire, s.verify)).toMatchObject({ ok: true, allPassed: true });
      expect(await verifyReceipt(clone(r), req, s.verify)).toMatchObject({ ok: true, allPassed: true });
    });
  }

  it("a blind receipt does not verify against another wire, or without the signer's key", async () => {
    const s = await setup();
    const wire = await s.nq2();
    const r = await s.log.attest(blindStampRequest(wire, s.sender.publicKey));
    expect(await verifyReceipt(clone(r), await s.nq2(), s.verify)).toMatchObject({ ok: false, reason: "message_mismatch" });
    const noSigners: ReceiptVerifyOptions = { resolver: s.verify.resolver, logs: s.verify.logs, skipSignerCheck: true };
    expect((await verifyReceipt(clone(r), wire, noSigners)).ok).toBe(false);
  });

  it("a full receipt is not satisfied by a blind request", async () => {
    const s = await setup();
    const wire = await s.nq2();
    const full = await s.log.attest(wire);
    expect(full.attestation.rule_set).toBe(CORE_RULE_SET);
    expect(await verifyReceipt(clone(full), blindStampRequest(wire, s.sender.publicKey), s.verify)).toMatchObject({ ok: false, reason: "message_mismatch" });
  });

  it("refuses a bad signature, a swapped mu, an unknown or revoked key, and an NQ3 key without NQ3 listed", async () => {
    const s = await setup();
    const wire = await s.nq2();
    const req = blindStampRequest(wire, s.sender.publicKey);
    const badSig = req.slice(); badSig[badSig.length - 5] ^= 1;
    await expect(s.log.attest(badSig)).rejects.toThrow("bad_signature");
    const badMu = req.slice(); badMu[2 + 32 + 3] ^= 1;
    await expect(s.log.attest(badMu)).rejects.toThrow("bad_signature");
    const stranger = await generateMLDSA44KeyPair();
    const sw = await encodeVernotNQ2(msg(), stranger.secretKey, stranger.publicKey, s.recipient.keyId);
    await expect(s.log.attest(blindStampRequest(sw, stranger.publicKey))).rejects.toThrow("key_unknown");
    const nq3 = await s.nq3();
    s.signers.recs.set(s.sender.keyId, rec(s.sender));
    await expect(s.log.attest(blindStampRequest(nq3, s.sender.publicKey))).rejects.toThrow("format_not_allowed");
    s.signers.recs.set(s.sender.keyId, rec(s.sender, { revoked_at: "2026-12-02T00:00:00.000Z" }));
    await expect(s.log.attest(req)).rejects.toThrow("key_revoked");
    expect(s.log.size()).toBe(0);
  });
});

describe("account stamp policy", () => {
  it("unset means hashes only; any allows both; blind_only refuses full wires; full_only refuses blind requests", () => {
    expect(stampModeRefusal(undefined, false)).toBe("blind_required");
    expect(stampModeRefusal(undefined, true)).toBeNull();
    expect(stampModeRefusal("any", false)).toBeNull();
    expect(stampModeRefusal("any", true)).toBeNull();
    expect(stampModeRefusal("blind_only", false)).toBe("blind_required");
    expect(stampModeRefusal("blind_only", true)).toBeNull();
    expect(stampModeRefusal("full_only", true)).toBe("full_required");
    expect(stampModeRefusal("full_only", false)).toBeNull();
  });
});

describe("bridge for accounts made before the blind default", () => {
  it("an older account with no choice accepts both kinds; a newer one is hashes only", () => {
    const before = new Date(Date.parse(BLIND_DEFAULT_SINCE) - 1000).toISOString();
    expect(defaultStampModeFor(before)).toBe("any");
    expect(defaultStampModeFor(BLIND_DEFAULT_SINCE)).toBe("blind_only");
    expect(defaultStampModeFor("2027-01-01T00:00:00Z")).toBe("blind_only");
    expect(defaultStampModeFor(undefined)).toBe("blind_only");
    expect(defaultStampModeFor("not a date")).toBe("blind_only");
  });
});

describe("SDK Stamper in blind mode", () => {
  it("sends only the blind request; a per-call override sends the wire", async () => {
    const s = await setup();
    const bodies: Uint8Array[] = [];
    const fetchFn = (async (_u: string, init?: RequestInit) => {
      const body = new Uint8Array(init!.body as ArrayBuffer);
      bodies.push(body);
      return Response.json({ stamped: true, receipt: await s.log.attest(body) });
    }) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: fetchFn, blind: true, signerPublicKey: s.sender.publicKey });
    const wire = await s.nq2();
    const out = await st.stamp(wire);
    expect(out.status).toBe("stamped");
    expect(bodies[0].length).toBe(BLIND_REQUEST_SIZE);
    expect(contains(bodies[0], SECRET_BYTES)).toBe(false);
    expect(await verifyReceipt(clone((out as { receipt: Receipt }).receipt), wire, s.verify)).toMatchObject({ ok: true });
    await st.stamp(await s.nq2(), { blind: false });
    expect(contains(bodies[1], SECRET_BYTES)).toBe(true);
    await expect(new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: fetchFn, blind: true }).stamp(wire)).rejects.toThrow(/signerPublicKey/);
  });

  it("is blind by default: no option sends the blind request, and a missing key fails before anything is sent", async () => {
    const s = await setup();
    const bodies: Uint8Array[] = [];
    const fetchFn = (async (_u: string, init?: RequestInit) => {
      const body = new Uint8Array(init!.body as ArrayBuffer);
      bodies.push(body);
      return Response.json({ stamped: true, receipt: await s.log.attest(body) });
    }) as unknown as typeof fetch;
    const wire = await s.nq2();
    await expect(new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: fetchFn }).stamp(wire)).rejects.toThrow(/signerPublicKey/);
    expect(bodies).toHaveLength(0);
    const out = await new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: fetchFn }).stamp(wire, { signerPublicKey: s.sender.publicKey });
    expect(out.status).toBe("stamped");
    expect(bodies[0].length).toBe(BLIND_REQUEST_SIZE);
    expect(contains(bodies[0], SECRET_BYTES)).toBe(false);
  });
});

describe("test vectors (test-vectors/vernot-blind.json)", () => {
  it("rebuild the request, mu and message_sha256 from the wire", () => {
    const v = vectors as {
      public_key: string; request_size: number; rule_set: string;
      cases: Array<{ name: string; wire: string; mu: string; request: string; message_sha256: string; tampered_wire_mu: string }>;
    };
    expect(v.request_size).toBe(BLIND_REQUEST_SIZE);
    expect(v.rule_set).toBe(BLIND_RULE_SET);
    const pk = hexToBytes(v.public_key);
    expect(v.cases.map((c) => c.name)).toEqual(["NQ2", "NQ3"]);
    for (const c of v.cases) {
      const req = blindStampRequest(hexToBytes(c.wire), pk);
      expect(bytesToHex(req), c.name).toBe(c.request);
      const p = parseBlindRequest(req);
      expect(bytesToHex(p.mu)).toBe(c.mu);
      expect(blindDigestHex(p.mu)).toBe(c.message_sha256);
      expect(c.tampered_wire_mu).not.toBe(c.mu);
    }
  });
});
