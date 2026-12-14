// Spec review round 3 (PR #75) highs H1 to H5 and the Section 13 order, code side.
import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../encoderBQE";
import { encodeVernotN, decodeVernotN } from "../encoderN";
import { ReplayGuard, MemoryReplayStore } from "../replayGuard";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../verifier";
import { receiveVernot } from "../receive";
import { parseIJson, isIJsonValue } from "../ijson";
import { toolCallMessage, attachToolCall, bindToolCall, toEnvelope } from "../mcpEnvelope";
import { BQE_PLACEHOLDER_PARTS } from "../a2aEnvelope";
import { KEY_CODEBOOK, VALUE_CODEBOOK, ID_PREFIX, KEY_CODEBOOK_V1, VALUE_CODEBOOK_V1, ID_PREFIX_V1 } from "../codebook";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../receipts/log";
import { verifyReceipt } from "../receipts/attestation";
import { verifyCheckpoint, signCheckpoint } from "../receipts/checkpoint";
import type { VernotJ } from "../core";

const T = Date.parse("2026-12-04T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const rec = (k: { keyId: string; publicKey: Uint8Array }): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null,
});
const msg = (ts = T, id = "req_0123456789ab"): VernotJ => ({
  id, type: "agent_message", content: "hello", confidence: null, metadata: {}, timestamp: iso(ts), signature: "",
});

describe("H1: plain MCP and A2A JSON must be I-JSON", () => {
  it("parseIJson refuses duplicate members, big integers and unpaired surrogates", () => {
    expect(parseIJson('{"a":1,"b":[2,{"c":"x"}]}')).toEqual({ a: 1, b: [2, { c: "x" }] });
    expect(() => parseIJson('{"amount":1,"amount":1000}')).toThrow(/binding_mismatch: duplicate/);
    expect(() => parseIJson('{"a":{"x":1,"x":2}}')).toThrow(/duplicate/);
    expect(() => parseIJson('{"n":9007199254740993}')).toThrow(/2\^53/);
    expect(() => parseIJson('{"n":1e300}')).toThrow(/2\^53/);
    expect(parseIJson('{"n":9007199254740991}')).toEqual({ n: 9007199254740991 });
    expect(() => parseIJson('{"s":"\\ud800"}')).toThrow(/surrogate/);
    expect(() => parseIJson('{"\\udc00":1}')).toThrow(/surrogate/);
    expect(parseIJson('{"s":"\\ud83d\\ude00"}')).toEqual({ s: "\u{1F600}" });
    expect(() => parseIJson('{"a":1} x')).toThrow(/trailing/);
    expect(() => parseIJson("[1,]")).toThrow();
    const p = parseIJson('{"__proto__":{"polluted":1}}') as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(p, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("isIJsonValue refuses unsafe integers and unpaired surrogates that survive JSON.parse", () => {
    expect(isIJsonValue(JSON.parse('{"n":9007199254740993}'))).toBe(false);
    expect(isIJsonValue(JSON.parse('{"s":"\\ud800"}'))).toBe(false);
    expect(isIJsonValue({ ok: [1, 2.5, -3, "x", null, true] })).toBe(true);
  });

  it("bindToolCall refuses plain arguments a tool's own parser could read differently", async () => {
    const client = await generateMLDSA44KeyPair();
    const server = await generateMLDSA44KeyPair();
    const resolver = new StaticKeyResolver([rec(client), rec(server)]);
    // The sender cannot sign 2^53: JCS refuses integers beyond 2^53 - 1 (one number rule, blind-stamping hardening).
    await expect(toolCallMessage("pay", { amount: 9007199254740992 }, "call_0123456789ab")).rejects.toThrow(/^not_ijson/);
    // A path attacker sends 2^53 + 1 in the plain arguments, which JS reads as 2^53 but a big-int parser does not.
    const signedArgs = { amount: 9007199254740991 };
    const w = await encodeVernotNQ2(await toolCallMessage("pay", signedArgs, "call_0123456789ab"), client.secretKey, client.publicKey, server.keyId);
    const tampered = attachToolCall({ name: "pay", arguments: JSON.parse('{"amount":9007199254740993}') }, w);
    const v = await verifyVernot(w, { resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [server.keyId] });
    expect(v.verified).toBe(true);
    expect(await bindToolCall(tampered, v.msg, "NQ2")).toEqual({ ok: false, reason: "binding_mismatch" });
    // A safe value still binds.
    const w2 = await encodeVernotNQ2(await toolCallMessage("pay", { amount: 10 }, "call_0123456789ac"), client.secretKey, client.publicKey, server.keyId);
    const v2 = await verifyVernot(w2, { resolver, mode: "live", replayGuard: new ReplayGuard(), recipientKeyIds: [server.keyId] });
    expect(await bindToolCall(attachToolCall({ name: "pay", arguments: { amount: 10 } }, w2), v2.msg, "NQ2")).toMatchObject({ ok: true });
  });

  it("the A2A BQE placeholder part is application/json", () => {
    expect(BQE_PLACEHOLDER_PARTS).toEqual([{ data: { vernot: "encrypted" }, mediaType: "application/json" }]);
  });
});

describe("H2: attested_at cannot be backdated past the MMD", () => {
  async function logWithClock(now: () => number) {
    const [sender, recipient, attester, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin: "t/v1", attester: new LocalAttester({ keyPair: attester, resolver: new StaticKeyResolver([rec(sender), rec(recipient)]), now }), logKey, now });
    const verify = { resolver: new StaticKeyResolver([rec(attester)]), logs: [{ publicKey: logKey.publicKey, origin: "t/v1" }], signerResolver: new StaticKeyResolver([rec(sender)]) };
    const wire = await encodeVernotNQ2(msg(Date.now()), sender.secretKey, sender.publicKey, recipient.keyId);
    return { log, verify, wire, logKey, sender };
  }

  it("accepts a receipt checkpointed promptly and reports the checkpoint as the trusted time", async () => {
    const s = await logWithClock(Date.now);
    const r = await s.log.attest(s.wire);
    const v = await verifyReceipt(r, s.wire, s.verify);
    expect(v).toMatchObject({ ok: true });
    if (v.ok) expect(Date.parse(v.trustedTime)).toBeGreaterThanOrEqual(Date.parse(v.attestedAt));
  });

  it("refuses a receipt whose attested_at is more than 24 h before its checkpoint", async () => {
    // The operator holds both keys: it signs an attestation dated 25 h ago, then a checkpoint dated now.
    const real = Date.now();
    const recut = async (back: number, mmdMs?: number) => {
      const s = await logWithClock(() => real - back);
      const r = await s.log.attest(s.wire);
      const cp = verifyCheckpoint(r.checkpoint, s.logKey.publicKey, "t/v1")!;
      const late = { ...r, checkpoint: signCheckpoint({ ...cp, time: iso(real) }, s.logKey.secretKey, s.logKey.publicKey) };
      return verifyReceipt(late, s.wire, mmdMs === undefined ? s.verify : { ...s.verify, mmdMs });
    };
    expect(await recut(25 * 3600_000)).toEqual({ ok: false, reason: "bad_timestamp" });
    expect((await recut(2 * 3600_000)).ok).toBe(true);
    // A log that declares a shorter MMD is held to it; a longer one is capped at 24 h.
    expect(await recut(2 * 3600_000, 3600_000)).toEqual({ ok: false, reason: "bad_timestamp" });
    expect(await recut(25 * 3600_000, 48 * 3600_000)).toEqual({ ok: false, reason: "bad_timestamp" });
  });
});

describe("H2: the signer key is judged at the checkpoint time, not attested_at", () => {
  it("refuses a receipt whose signer key was compromised between attested_at and the checkpoint", async () => {
    const [sender, recipient, attester, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
    const real = Date.now();
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin: "t/v1", attester: new LocalAttester({ keyPair: attester, resolver: new StaticKeyResolver([rec(sender), rec(recipient)]), now: () => real - 2 * 3600_000 }), logKey, now: () => real - 2 * 3600_000 });
    const wire = await encodeVernotNQ2(msg(real - 2 * 3600_000), sender.secretKey, sender.publicKey, recipient.keyId);
    const r = await log.attest(wire);
    // The operator signs a checkpoint now; the signer key was compromised an hour ago.
    const cp = verifyCheckpoint(r.checkpoint, logKey.publicKey, "t/v1")!;
    const late = { ...r, checkpoint: signCheckpoint({ ...cp, time: iso(real) }, logKey.secretKey, logKey.publicKey) };
    const base = { resolver: new StaticKeyResolver([rec(attester)]), logs: [{ publicKey: logKey.publicKey, origin: "t/v1" }] };
    const compromised = { ...rec(sender), revoked_at: iso(real - 3600_000), compromised_since: iso(real - 3600_000) };
    expect(await verifyReceipt(late, wire, { ...base, signerResolver: new StaticKeyResolver([compromised]) }))
      .toEqual({ ok: false, reason: "signer_key_revoked" });
    // Compromise after the checkpoint leaves the receipt valid.
    const later = { ...rec(sender), revoked_at: iso(real + 3600_000), compromised_since: iso(real + 3600_000) };
    expect((await verifyReceipt(late, wire, { ...base, signerResolver: new StaticKeyResolver([later]) })).ok).toBe(true);
  });
});

describe("H3: replay protection across channels with different windows", () => {
  it("a pair seen on a 5-minute channel is still a replay on a 24-hour channel sharing the store", async () => {
    const store = new MemoryReplayStore();
    let now = T;
    const short = new ReplayGuard({ store, windowMs: 300_000, now: () => now });
    const long = new ReplayGuard({ store, windowMs: 24 * 3600_000, now: () => now });
    expect(await short.check("k", "m1", T)).toEqual({ ok: true });
    now = T + 3600_000; // past the short channel's W
    expect(await long.check("k", "m1", T)).toEqual({ ok: false, reason: "replay" });
  });

  it("refuses everything after the clock steps back by more than K, until it passes the latest time", async () => {
    let now = T;
    const g = new ReplayGuard({ now: () => now });
    expect((await g.check("k", "a", T)).ok).toBe(true);
    now = T - 60_000;
    expect(await g.check("k", "b", now)).toEqual({ ok: false, reason: "stale" });
    now = T - 10_000; // within K of the latest time: fine
    expect((await g.check("k", "c", now)).ok).toBe(true);
    now = T + 1;
    expect((await g.check("k", "d", now)).ok).toBe(true);
  });

  it("after Wmax is raised, messages older than the change minus the old Wmax are stale", async () => {
    const at = T;
    const g = new ReplayGuard({ windowMs: 3600_000, maxWindowMs: 3600_000, windowRaised: { atMs: at - 600_000, previousMaxWindowMs: 300_000 }, now: () => at });
    expect(await g.check("k", "old", at - 1200_000)).toEqual({ ok: false, reason: "stale" });
    expect((await g.check("k", "new", at - 600_000)).ok).toBe(true);
    expect(() => new ReplayGuard({ windowMs: 600_000, maxWindowMs: 300_000 })).toThrow(RangeError);
  });
});

describe("H4: the signature requirement comes from the channel, never the message", () => {
  it("refuses stripped J and N by default and dispatches the 6.3 envelope", async () => {
    const sender = await generateMLDSA44KeyPair();
    const me = await generateMLDSA44KeyPair();
    const opts = { resolver: new StaticKeyResolver([rec(sender), rec(me)]), mode: "live" as const, replayGuard: new ReplayGuard({ now: () => T }), recipientKeyIds: [me.keyId], now: () => T };
    const m = msg();
    const j = new TextEncoder().encode(JSON.stringify(m));
    const n = await encodeVernotN(m);
    expect(await receiveVernot(j, opts)).toEqual({ result: "error", code: "signature_required" });
    expect(await receiveVernot(n, opts)).toEqual({ result: "error", code: "signature_required" });
    // Whatever type the stripped message claims, the channel decides.
    const j2 = new TextEncoder().encode(JSON.stringify({ ...m, type: "error" }));
    expect(await receiveVernot(j2, opts)).toEqual({ result: "error", code: "signature_required" });
    // A channel that allows unsigned input gets an unverified result.
    expect(await receiveVernot(n, { ...opts, requireSigned: false })).toMatchObject({ result: "unverified", format: "N" });
    const nd = decodeVernotN(n);
    expect(await receiveVernot(new TextEncoder().encode(JSON.stringify(nd)), { ...opts, requireSigned: false, checkDigest: true }))
      .toMatchObject({ result: "unverified", format: "J" });
    expect(await receiveVernot(new TextEncoder().encode(JSON.stringify({ ...nd, content: "changed" })), { ...opts, requireSigned: false, checkDigest: true }))
      .toEqual({ result: "error", code: "bad_digest" });
    expect(await receiveVernot(new TextEncoder().encode('{"id":"a","id":"b"}'), { ...opts, requireSigned: false }))
      .toEqual({ result: "error", code: "invalid_message" });
    // The JSON envelope is unwrapped and its wire verified.
    const w = await encodeVernotNQ2(m, sender.secretKey, sender.publicKey, me.keyId);
    const env = new TextEncoder().encode(JSON.stringify(toEnvelope(w)));
    const r = await receiveVernot(env, opts);
    expect(r.result).toBe("verified");
  });
});

describe("H5: codebook version 1 is frozen; later entries are literal-safe", () => {
  it("version 1 sets equal today's codebook, so any new entry is a deliberate version 2 change", () => {
    expect([...KEY_CODEBOOK_V1].sort()).toEqual(Object.keys(KEY_CODEBOOK).sort());
    expect([...VALUE_CODEBOOK_V1].sort()).toEqual(Object.keys(VALUE_CODEBOOK).sort());
    expect([...ID_PREFIX_V1].sort()).toEqual(Object.keys(ID_PREFIX).sort());
  });

});

describe("Section 13 step 4.1: BQE framing before key lookup", () => {
  it("a bad flags byte from an unknown key is invalid_message, not key_unknown", async () => {
    const sender = await generateMLDSA44KeyPair();
    const kem = generateBQERecipientKeyPair();
    const w = await encodeVernotBQE(msg(), sender.secretKey, sender.publicKey, kem.publicKey);
    const bad = w.slice(); bad[5] |= 0x02;
    const opts = { resolver: new StaticKeyResolver([]), mode: "archive" as const, recipientSecretKey: kem.secretKey };
    expect((await verifyVernot(bad, opts)).rejectReason).toBe("invalid_message");
    expect((await verifyVernot(w.slice(0, 200), opts)).rejectReason).toBe("truncated");
    expect((await verifyVernot(w, opts)).rejectReason).toBe("key_unknown");
  });
});
