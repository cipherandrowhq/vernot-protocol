// Signed policy in receipts (stamp rules v2): the rules' fingerprint rides in the signed attestation's ext.
import { describe, expect, it } from "vitest";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import type { KeyRecord, KeyResolver } from "../verifier";
import type { VernotJ } from "../core";
import { b64url } from "../mcpEnvelope";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../../lib/hex";
import { ReceiptLog, MemoryLogStore, LocalAttester, type Attester } from "../receipts/log";
import { verifyReceipt, type Receipt } from "../receipts/attestation";
import { blindStampRequest } from "../receipts/blind";
import { handleAttestBatchRequest, handleAttestRequest, ServiceAttester, type AttesterWorkerEnv } from "../receipts/attesterService";
import { signRecord } from "../registryAuthority";
import { policyDocument, policyExt, policyHash, checkReceiptPolicy, POLICY_HASH_MEMBER } from "../receipts/stampPolicy";
import type { StampRules } from "../receipts/stampRules";

const ORIGIN = "receipts.test/vernot/v1";
type Kp = Awaited<ReturnType<typeof generateMLDSA44KeyPair>>;
const rec = (k: Kp): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null,
});
const msg = (): VernotJ => ({
  id: `req_${crypto.randomUUID().replace(/-/g, "")}`, type: "agent_message", content: "Ship lane CHI-DAL at $2.10",
  confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "",
});

async function setup(batch?: { windowMs: number; maxSize: number }, attesterFor?: (a: LocalAttester) => Attester) {
  const [sender, recipient, attester, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
  const signers: KeyResolver = { resolve: (id) => (id === sender.keyId ? rec(sender) : null) };
  const local = new LocalAttester({ keyPair: attester, resolver: signers });
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, logKey, attester: attesterFor ? attesterFor(local) : local, signerResolver: signers, ...(batch ? { batch } : {}) });
  const wire = () => encodeVernotNQ2(msg(), sender.secretKey, sender.publicKey, recipient.keyId);
  const verify = (r: Receipt, w: Uint8Array) => verifyReceipt(r, w, {
    resolver: { resolve: (id: string) => (id === attester.keyId ? rec(attester) : null) },
    logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }], signerResolver: signers,
  });
  return { sender, recipient, attester, logKey, log, wire, verify, local, signers };
}

const RULES: StampRules = { signer_keys: ["b".repeat(64), "a".repeat(64)], formats: ["NQ2", "NQ"], max_bytes: 9000 };

describe("policy fingerprint", () => {
  it("is the same for the same rules whatever the order of lists or keys, and differs when a rule changes", () => {
    const a = policyHash({ signer_keys: ["b".repeat(64), "a".repeat(64)], max_bytes: 9000 });
    expect(policyHash({ max_bytes: 9000, signer_keys: ["a".repeat(64), "b".repeat(64)] })).toBe(a);
    expect(policyHash({ signer_keys: ["a".repeat(64), "b".repeat(64)], max_bytes: 9001 })).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(policyDocument({ max_bytes: 5, formats: null }).rules).toEqual({ max_bytes: 5 });
    // The Python kit hashes the same bytes (tests/test_offline_verify.py).
    expect(policyHash({ max_bytes: 5 })).toBe(bytesToHex(sha256(new TextEncoder().encode('{"rules":{"max_bytes":5},"v":1}'))));
  });
  it("gives no ext for an account without rules", () => {
    expect(policyExt(null)).toBeUndefined();
    expect(policyExt(undefined)).toBeUndefined();
    expect(policyExt({})).toBeUndefined();
    expect(policyExt({ formats: null })).toBeUndefined();
    expect(policyExt(RULES)).toEqual({ [POLICY_HASH_MEMBER]: policyHash(RULES), "vernot.policy_v": 1 });
  });
});

describe("receipts that carry the policy", () => {
  it("a single (unbatched) receipt carries it, signed, and verifies", async () => {
    const t = await setup();
    const w = await t.wire();
    const r = await t.log.attest(w, { ext: policyExt(RULES) });
    expect(r.attestation.ext).toEqual(policyExt(RULES));
    expect(await t.verify(r, w)).toMatchObject({ ok: true });
  });

  it("a batch can mix stamps with and without rules; each receipt carries only its own", async () => {
    const t = await setup({ windowMs: 20, maxSize: 8 });
    const wires = await Promise.all([1, 2, 3].map(() => t.wire()));
    const other: StampRules = { max_bytes: 4000 };
    const rs = await Promise.all([t.log.attest(wires[0], { ext: policyExt(RULES) }), t.log.attest(wires[1]), t.log.attest(wires[2], { ext: policyExt(other) })]);
    expect(new Set(rs.map((r) => r.batch!.signature)).size).toBe(1);
    expect(rs[0].attestation.ext).toEqual(policyExt(RULES));
    expect(rs[1].attestation.ext).toBeUndefined();
    expect(rs[2].attestation.ext).toEqual(policyExt(other));
    for (const [i, r] of rs.entries()) expect(await t.verify(r, wires[i])).toMatchObject({ ok: true });
  });

  it("works on a blind stamp too", async () => {
    const t = await setup();
    const full = await t.wire();
    const blind = blindStampRequest(full, t.sender.publicKey);
    const r = await t.log.attest(blind, { ext: policyExt(RULES) });
    expect(r.attestation.ext?.[POLICY_HASH_MEMBER]).toBe(policyHash(RULES));
  });

  it("changing the fingerprint breaks the attester signature, in both receipt forms", async () => {
    for (const batch of [undefined, { windowMs: 10, maxSize: 4 }]) {
      const t = await setup(batch);
      const w = await t.wire();
      const r = await t.log.attest(w, { ext: policyExt(RULES) });
      const forged: Receipt = { ...r, attestation: { ...r.attestation, ext: { ...r.attestation.ext!, [POLICY_HASH_MEMBER]: policyHash({ max_bytes: 1 }) } } };
      expect(await t.verify(forged, w)).toEqual({ ok: false, reason: "bad_signature" });
      const stripped: Receipt = { ...r, attestation: (({ ext: _e, ...rest }) => rest)(r.attestation) };
      expect(await t.verify(stripped, w)).toEqual({ ok: false, reason: "bad_signature" });
    }
  });

  it("the log refuses an attester that drops or changes the ext it asked for, or adds one it did not", async () => {
    const dropping = (a: LocalAttester): Attester => ({ publicKey: a.publicKey, signerResolver: a.signerResolver, attest: (w, c) => a.attest(w, c) });
    const t1 = await setup(undefined, dropping);
    await expect(t1.log.attest(await t1.wire(), { ext: policyExt(RULES) })).rejects.toThrow("attester_bad_attestation");
    expect(t1.log.size()).toBe(0);
    const adding = (a: LocalAttester): Attester => ({ publicKey: a.publicKey, signerResolver: a.signerResolver, attest: (w, c) => a.attest(w, c, { "vernot.policy_sha256": "c".repeat(64) }) });
    const t2 = await setup(undefined, adding);
    await expect(t2.log.attest(await t2.wire())).rejects.toThrow("attester_bad_attestation");
    const batchDrop = (a: LocalAttester): Attester => ({ ...dropping(a), attestBatch: (w, c) => a.attestBatch(w, c) });
    const t3 = await setup({ windowMs: 10, maxSize: 4 }, batchDrop);
    await expect(t3.log.attest(await t3.wire(), { ext: policyExt(RULES) })).rejects.toThrow("attester_bad_attestation");
  });

  it("travels through the attester worker, single and batch", async () => {
    const [sender, recipient, attester, registry, logKey] = await Promise.all([1, 2, 3, 4, 5].map(() => generateMLDSA44KeyPair()));
    const env: AttesterWorkerEnv = { VERNOT_ATTESTER_PK: b64url(attester.publicKey), VERNOT_ATTESTER_SK: b64url(attester.secretKey), VERNOT_REGISTRY_PK: b64url(registry.publicKey) };
    const sr = signRecord({
      key_id: sender.keyId, public_key_b64: btoa(String.fromCharCode(...sender.publicKey)), algorithm: "ML-DSA-44" as const, agent_id: "a", owner: "o",
      registered_at: "2026-12-01T00:00:00.000Z", expires_at: "2027-12-01T00:00:00.000Z", revoked_at: null,
    }, registry.secretKey, Date.now());
    const binding = {
      attest: (req: Parameters<typeof handleAttestRequest>[0]) => handleAttestRequest(structuredClone(req), env),
      attestBatch: (req: Parameters<typeof handleAttestBatchRequest>[0]) => handleAttestBatchRequest(structuredClone(req), env),
    };
    const signers: KeyResolver = { resolve: (id) => (id === sender.keyId ? rec(sender) : null) };
    for (const batch of [undefined, { windowMs: 10, maxSize: 8 }]) {
      const log = new ReceiptLog({
        store: new MemoryLogStore(), origin: ORIGIN, logKey, signerResolver: signers, ...(batch ? { batch } : {}),
        attester: new ServiceAttester(binding, attester.publicKey, async (id) => (id === sender.keyId ? sr : null)),
      });
      const w = await encodeVernotNQ2(msg(), sender.secretKey, sender.publicKey, recipient.keyId);
      const r = await log.attest(w, { ext: policyExt(RULES) });
      expect(r.attestation.ext).toEqual(policyExt(RULES));
      const w2 = await encodeVernotNQ2(msg(), sender.secretKey, sender.publicKey, recipient.keyId);
      expect((await log.attest(w2)).attestation.ext).toBeUndefined();
    }
  });
});

describe("checkReceiptPolicy", () => {
  const stampAt = async (rules: StampRules, make?: (t: Awaited<ReturnType<typeof setup>>) => Promise<Uint8Array>) => {
    const t = await setup();
    const w = make ? await make(t) : await t.wire();
    return { t, w, r: await t.log.attest(w, { ext: policyExt(rules) }) };
  };
  it("none: an older receipt, or an account without rules", async () => {
    const t = await setup();
    const w = await t.wire();
    expect(checkReceiptPolicy(await t.log.attest(w), w, RULES)).toEqual({ policy: "none" });
  });
  it("not_supplied: carries a policy but the reader has none", async () => {
    const { w, r } = await stampAt({ max_bytes: 9000 });
    expect(checkReceiptPolicy(r, w)).toMatchObject({ policy: "not_supplied", sha256: policyHash({ max_bytes: 9000 }) });
  });
  it("mismatch: the reader's rules are not the ones stamped under", async () => {
    const { w, r } = await stampAt({ max_bytes: 9000 });
    expect(checkReceiptPolicy(r, w, { max_bytes: 9001 })).toMatchObject({ policy: "mismatch" });
  });
  it("ok: re-runs the wire-and-clock rules, and says per-key rate was not re-run", async () => {
    // Open from this hour, for two hours: `to` is exclusive, so 0 to 23 is shut from 23:00 UTC.
    const h = new Date().getUTCHours();
    const rules: StampRules = { max_bytes: 9000, formats: ["NQ2"], hours_utc: { from: h, to: (h + 2) % 24 }, per_key_per_minute: 5 };
    const { t, w, r } = await stampAt(rules);
    const res = checkReceiptPolicy(r, w, rules);
    expect(res).toMatchObject({ policy: "ok", checked: expect.arrayContaining(["max_bytes", "formats", "hours_utc"]), unchecked: ["per_key_per_minute"] });
    expect(t.sender.keyId).toBeTruthy();
  });
  it("rule_broken: a receipt whose wire the rules would have refused (a log that did not enforce them)", async () => {
    const { w, r } = await stampAt({ max_bytes: 10 });
    expect(checkReceiptPolicy(r, w, { max_bytes: 10 })).toMatchObject({ policy: "rule_broken", rule: "max_bytes" });
  });
  it("hours: a stamp just over the edge of the attester clock still passes", async () => {
    const { w, r } = await stampAt({ hours_utc: { from: 0, to: 23 } });
    const h = new Date(r.attestation.attested_at).getUTCHours();
    const edge = { hours_utc: { from: (h + 1) % 24, to: (h + 2) % 24 } };
    const rr: Pick<Receipt, "attestation"> = { attestation: { ...r.attestation, ext: policyExt(edge)!, attested_at: new Date(Date.UTC(2026, 11, 21, h, 59, 59, 999)).toISOString() } };
    expect(checkReceiptPolicy(rr, w, edge)).toMatchObject({ policy: "ok" });
    expect(checkReceiptPolicy({ attestation: { ...rr.attestation, attested_at: new Date(Date.UTC(2026, 11, 21, h, 30)).toISOString() } }, w, edge)).toMatchObject({ policy: "rule_broken", rule: "hours_utc" });
  });
});
