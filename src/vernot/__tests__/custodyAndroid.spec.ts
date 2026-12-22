// Android key attestation: real StrongBox chains from Google's own test data, and made-up chains for each way to cheat.
import { describe, expect, it } from "vitest";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import REAL from "../../../test-vectors/custody/android-key-real.json";
import { bytesToHex } from "../codebook";
import { androidRevocations, verifyAndroidChain, verifyAndroidCustody } from "../custodyAndroid";
import { B, cat, cert, ctx, E, I, newKey, OID, T } from "./custodyCerts";
import { custodyChallenge, type CustodyBinding } from "../custodyEvidence";

const bin = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const chain = (n: keyof typeof REAL.chains) => REAL.chains[n].map(bin);
const clean = async () => false;
const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe("real chains (Google keyattestation test data)", () => {
  it("reads a StrongBox chain under each of the two roots phones use today", async () => {
    const a = await verifyAndroidChain(chain("SB_EC_2026_ROOT"), { nowMs: Date.parse("2026-03-01T00:00:00Z"), revoked: clean });
    expect(a).toMatchObject({ version: 300, securityLevel: 2, generated: true, signs: true, deviceLocked: true, verifiedBoot: true });
    expect(text(a.challenge)).toBe("90578e1d-f5bf-4ccf-a27f-a4f4d89ee21f");
    const b = await verifyAndroidChain(chain("SB_EC_RKP"), { nowMs: Date.parse("2025-10-01T00:00:00Z"), revoked: clean });
    expect(b).toMatchObject({ securityLevel: 2, deviceLocked: true, verifiedBoot: true });
  });
  it("tells an unlocked phone and a TEE key from a sound StrongBox key", async () => {
    const o = { nowMs: Date.parse("2025-10-01T00:00:00Z"), revoked: clean };
    expect(await verifyAndroidChain(chain("SB_RSA_NONE"), o)).toMatchObject({ securityLevel: 2, deviceLocked: false, verifiedBoot: false });
    expect(await verifyAndroidChain(chain("TEE_EC_NONE"), o)).toMatchObject({ securityLevel: 1 });
  });
  it("refuses an expired chain, a changed byte, a missing link and a revoked serial", async () => {
    const c = chain("SB_EC_2026_ROOT"), nowMs = Date.parse("2026-03-01T00:00:00Z");
    await expect(verifyAndroidChain(c, { nowMs: Date.parse("2026-12-21T00:00:00Z"), revoked: clean })).rejects.toMatchObject({ code: "evidence_expired" });
    const bad = c.map((x) => x.slice());
    const at = bad[0].findIndex((_, i) => text(bad[0].subarray(i, i + 8)) === "90578e1d");
    expect(at).toBeGreaterThan(0);
    bad[0][at] ^= 1; // inside the challenge
    await expect(verifyAndroidChain(bad, { nowMs, revoked: clean })).rejects.toMatchObject({ code: "evidence_untrusted" });
    await expect(verifyAndroidChain([c[0], ...c.slice(2)], { nowMs, revoked: clean })).rejects.toMatchObject({ code: "evidence_untrusted" });
    await expect(verifyAndroidChain(c.slice(0, -1), { nowMs, revoked: clean })).rejects.toMatchObject({ code: "evidence_untrusted" });
    await expect(verifyAndroidChain(c, { nowMs, revoked: async () => true })).rejects.toMatchObject({ code: "evidence_revoked" });
    await expect(verifyAndroidChain(c, { nowMs, revoked: async () => { throw new Error("down"); } })).rejects.toMatchObject({ code: "evidence_unavailable" });
  });
  it("matches Google's list in hex and in decimal", async () => {
    const list = (entries: object) => androidRevocations((async () => new Response(JSON.stringify({ entries }))) as typeof fetch);
    expect(await list({ c35747a0: {} })(["01", "c35747a0"])).toBe(true);
    expect(await list({ "255": {} })(["ff"])).toBe(true);
    expect(await list({ "255": {} })(["fe"])).toBe(false);
    await expect(androidRevocations((async () => new Response("no", { status: 500 })) as typeof fetch)(["1"])).rejects.toThrow();
  });
});

const ATTESTATION = "2b06010401d679020111";
const description = (challenge: Uint8Array, o: { level?: number; keyLevel?: number; origin?: number; purpose?: number; locked?: boolean; boot?: number } = {}) => T(0x30, I(100), E(o.level ?? 2), I(100), E(o.keyLevel ?? o.level ?? 2), T(4, challenge), T(4), T(0x30),
  T(0x30, ctx(1, T(0x31, I(o.purpose ?? 2))), ctx(702, I(o.origin ?? 0)), ctx(704, T(0x30, T(4, new Uint8Array(32)), B(o.locked ?? true), E(o.boot ?? 0), T(4, new Uint8Array(32))))));

const nowMs = Date.parse("2026-12-21T00:00:00Z");
const pq = ml_dsa65.keygen(new Uint8Array(32).fill(5));
const PQ_SPKI = T(0x30, T(0x30, OID("608648016503040312")), T(3, new Uint8Array([0]), pq.publicKey));
const who = { owner: "company-1", agent_id: "robot-7", key_id: bytesToHex(sha256(pq.publicKey)) };
const bound: CustodyBinding = { class: "bound", ...who }, resident: CustodyBinding = { class: "resident", ...who };

async function made(b: CustodyBinding, o: Parameters<typeof description>[1] & { leaf?: Uint8Array } = {}) {
  const [root, mid, leaf] = await Promise.all([newKey(), newKey(), newKey()]);
  const x5c = [
    await cert("key", o.leaf ?? leaf.spki, "mid", mid, { exts: [[ATTESTATION, description(custodyChallenge(b), o)]] }),
    await cert("mid", mid.spki, "root", root, { ca: true }),
    await cert("root", root.spki, "root", root, { ca: true }),
  ];
  return { x5c, leaf, opts: { nowMs, roots: [bytesToHex(sha256(root.spki))], revoked: clean } };
}

describe("evidence for one VERNOT key", () => {
  it("accepts a chip key made for this key id, and the VERNOT key itself held in the chip", async () => {
    const a = await made(bound);
    await expect(verifyAndroidCustody(a.x5c, bound, a.opts)).resolves.toBeUndefined();
    const r = await made(resident, { leaf: PQ_SPKI });
    await expect(verifyAndroidCustody(r.x5c, resident, r.opts)).resolves.toBeUndefined();
  });
  it("refuses evidence made for another key, agent or account, or claimed under the wrong class", async () => {
    const a = await made(bound);
    for (const x of [{ key_id: "0".repeat(64) }, { agent_id: "robot-8" }, { owner: "company-2" }]) await expect(verifyAndroidCustody(a.x5c, { ...bound, ...x }, a.opts)).rejects.toMatchObject({ code: "evidence_mismatch" });
    await expect(verifyAndroidCustody(a.x5c, resident, a.opts)).rejects.toMatchObject({ code: "evidence_mismatch" });
    const r = await made(resident); // right challenge, but the chip holds some other key
    await expect(verifyAndroidCustody(r.x5c, resident, r.opts)).rejects.toMatchObject({ code: "evidence_mismatch" });
  });
  it("refuses software and TEE keys, imported keys, non-signing keys and unsound devices", async () => {
    for (const o of [{ level: 0 }, { level: 1 }, { level: 2, keyLevel: 1 }, { origin: 2 }, { purpose: 3 }, { locked: false }, { boot: 2 }]) {
      const a = await made(bound, o);
      await expect(verifyAndroidCustody(a.x5c, bound, a.opts), JSON.stringify(o)).rejects.toMatchObject({ code: "evidence_not_hardware" });
    }
  });
  it("refuses a made-up attestation signed with a real attested key", async () => {
    const a = await made(bound), fake = await newKey();
    const forged = await cert("fake", fake.spki, "key", a.leaf, { exts: [[ATTESTATION, description(custodyChallenge(bound))]] });
    await expect(verifyAndroidCustody([forged, ...a.x5c], bound, a.opts)).rejects.toMatchObject({ code: "evidence_untrusted" });
  });
  it("refuses a chain under any other root, and junk", async () => {
    const a = await made(bound);
    await expect(verifyAndroidCustody(a.x5c, bound, { ...a.opts, roots: undefined })).rejects.toMatchObject({ code: "evidence_untrusted" });
    for (const j of [[], [a.x5c[0]], [new Uint8Array(3), new Uint8Array(3)], [a.x5c[1], a.x5c[2]], [cat(a.x5c[0], new Uint8Array(1)), ...a.x5c.slice(1)]]) await expect(verifyAndroidCustody(j, bound, a.opts)).rejects.toMatchObject({ code: "evidence_invalid" });
  });
});
