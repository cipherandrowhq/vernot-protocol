// App Attest and TPM proofs: Apple's own sample object, a real Surface Pro 4 statement, and made-up ones for each way to cheat.
import { describe, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import APPLE from "../../../test-vectors/custody/apple-appattest-real.json";
import TPM from "../../../test-vectors/custody/tpm2-certify-real.json";
import { bytesToHex } from "../codebook";
import { custodyChallenge, verifyPath, type CustodyBinding } from "../custodyEvidence";
import { verifyAppleCustody, verifyAppleObject } from "../custodyApple";
import { parseCertify, TPM_ROOTS, verifyTpmCustody } from "../custodyTpm";
import { cat, cert, ctx, newKey, OID, T } from "./custodyCerts";

const bin = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const text = (s: string) => new TextEncoder().encode(s);
const nowMs = Date.parse("2026-12-21T00:00:00Z");
const key = new Uint8Array(1312).fill(9);
const who = { owner: "company-1", agent_id: "robot-7", key_id: bytesToHex(sha256(key)) };
const bound: CustodyBinding = { class: "bound", ...who };
const others = [{ key_id: "0".repeat(64) }, { agent_id: "robot-8" }, { owner: "company-2" }];

describe("Apple App Attest", () => {
  const object = bin(APPLE.object), data = text(APPLE.client_data), on = { nowMs: Date.parse("2026-04-21T00:00:00Z") };
  it("reads Apple's sample object up to Apple's root", async () => {
    const a = await verifyAppleObject(object, data, on);
    expect(a.appIdHash).toEqual(sha256(text(APPLE.app_id)));
    expect(btoa(String.fromCharCode(...a.keyId))).toBe("zgSY9YSD+7TaDXssY6WlOPVS1K3Lmk+pFhlcSWE+ZV0=");
  });
  it("refuses it for other client data, after it expired, changed or cut short", async () => {
    await expect(verifyAppleObject(object, text("other"), on)).rejects.toMatchObject({ code: "evidence_mismatch" });
    await expect(verifyAppleObject(object, data, { nowMs })).rejects.toMatchObject({ code: "evidence_expired" });
    const changed = object.slice(); changed[60] ^= 1;
    await expect(verifyAppleObject(changed, data, on)).rejects.toMatchObject({ name: "CustodyEvidenceError" });
    for (const j of [object.slice(0, -1), cat(object, new Uint8Array(1)), new Uint8Array(0), new Uint8Array([0xa1]), new Uint8Array(200).fill(0x81), new Uint8Array([0xba, 255, 255, 255, 255])]) await expect(verifyAppleObject(j, data, on)).rejects.toMatchObject({ code: "evidence_invalid" });
  });

  const bytes = (b: Uint8Array) => cat(new Uint8Array([0x59, b.length >> 8, b.length & 255]), b), str = (s: string) => cat(new Uint8Array([0x78, s.length]), text(s));
  async function made(b: CustodyBinding, o: { aaguid?: string; counter?: number; platform?: string; otherId?: boolean } = {}) {
    const [root, mid, leaf] = await Promise.all([newKey(), newKey(), newKey()]);
    const id = o.otherId ? new Uint8Array(32) : sha256(leaf.spki.slice(-65));
    const aaguid = new Uint8Array(16); aaguid.set(text(o.aaguid ?? "appattest"));
    const auth = cat(sha256(text("TEAM.app")), new Uint8Array([0x40, 0, 0, 0, o.counter ?? 0]), aaguid, new Uint8Array([0, 32]), id, new Uint8Array([0xa0]));
    const nonce = sha256(cat(auth, custodyChallenge(b)));
    const rootCert = await cert("root", root.spki, "root", root, { ca: true });
    const x5c = [
      await cert("leaf", leaf.spki, "mid", mid, { exts: [["2a864886f763640802", T(0x30, ctx(1, T(4, nonce)))], ["2a864886f763640807", T(0x30, T(4, text(o.platform ?? "iphoneos")))]] }),
      await cert("mid", mid.spki, "root", root, { ca: true }),
    ];
    const object = cat(new Uint8Array([0xa3]), str("fmt"), str("apple-appattest"), str("attStmt"), new Uint8Array([0xa2]), str("x5c"), new Uint8Array([0x82]), ...x5c.map(bytes), str("receipt"), bytes(new Uint8Array(3)), str("authData"), bytes(auth));
    return { object, opts: { nowMs, roots: [rootCert] } };
  }
  it("accepts an object made for this key id only", async () => {
    const a = await made(bound);
    await expect(verifyAppleCustody(a.object, bound, a.opts)).resolves.toBeUndefined();
    for (const x of others) await expect(verifyAppleCustody(a.object, { ...bound, ...x }, a.opts)).rejects.toMatchObject({ code: "evidence_mismatch" });
    await expect(verifyAppleCustody(a.object, { ...bound, class: "resident" }, a.opts)).rejects.toMatchObject({ code: "evidence_invalid" });
    await expect(verifyAppleCustody(a.object, bound, { nowMs })).rejects.toMatchObject({ code: "evidence_untrusted" });
  });
  it("refuses development apps, used keys, other platforms and a borrowed key id", async () => {
    for (const [o, code] of [[{ aaguid: "appattestdevelop" }, "evidence_not_hardware"], [{ counter: 1 }, "evidence_invalid"], [{ platform: "macosx" }, "evidence_not_hardware"], [{ otherId: true }, "evidence_mismatch"]] as const) {
      const a = await made(bound, o);
      await expect(verifyAppleCustody(a.object, bound, a.opts), JSON.stringify(o)).rejects.toMatchObject({ code });
    }
  });
});

describe("TPM 2.0", () => {
  const u16 = (n: number) => new Uint8Array([n >> 8, n & 255]), u32 = (n: number) => new Uint8Array([n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255]);
  const sized = (b: Uint8Array) => cat(u16(b.length), b);
  it("reads a real statement and its chain up to Microsoft's root, but refuses its SHA-1 signature", async () => {
    const x5c = TPM.x5c.map(bin), certInfo = bin(TPM.cert_info), pubArea = bin(TPM.pub_area);
    await expect(verifyPath(x5c, { nowMs, roots: TPM_ROOTS, max: 5 })).resolves.toMatchObject({ eku: ["2.23.133.8.3"] });
    expect(parseCertify(certInfo).name).toEqual(cat(u16(0x000b), sha256(pubArea)));
    const sha1 = cat(u16(0x0014), u16(0x0004), sized(bin(TPM.sig_rs1)));
    await expect(verifyTpmCustody({ x5c, certInfo, pubArea, signature: sha1 }, bound, { nowMs })).rejects.toMatchObject({ code: "evidence_invalid" });
    // Called SHA-256, the chain and certificate rules pass and the signature itself does not.
    await expect(verifyTpmCustody({ x5c, certInfo, pubArea, signature: cat(u16(0x0014), u16(0x000b), sized(bin(TPM.sig_rs1))) }, bound, { nowMs })).rejects.toMatchObject({ code: "evidence_untrusted", message: "the statement is not signed by the attestation key" });
  });

  const KEEP = 0x00040072;
  async function made(b: CustodyBinding, o: { attributes?: number; maker?: string; eku?: string; magic?: number; type?: number; otherKey?: boolean; otherSigner?: boolean } = {}) {
    const [root, ak] = await Promise.all([newKey(), newKey()]);
    const san = T(0x30, T(0xa4, T(0x30, T(0x31, T(0x30, OID("6781050201"), T(0x0c, text(o.maker ?? "id:494E5443")))))));
    const pubArea = cat(u16(0x0023), u16(0x000b), u32(o.attributes ?? KEEP), sized(new Uint8Array(0)), new Uint8Array(40).fill(3));
    const name = cat(u16(0x000b), sha256(o.otherKey ? new Uint8Array(9) : pubArea));
    const certInfo = cat(u32(o.magic ?? 0xff544347), u16(o.type ?? 0x8017), sized(new Uint8Array(34)), sized(custodyChallenge(b)), new Uint8Array(25), sized(name), sized(new Uint8Array(34)));
    const by = o.otherSigner ? root : ak;
    const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, by.k.privateKey, certInfo as BufferSource));
    const x5c = [await cert("", ak.spki, "root", root, { exts: [["551d25", T(0x30, OID(o.eku ?? "6781050803"))], ["551d11", san]] })];
    return { e: { x5c, certInfo, pubArea, signature: cat(u16(0x0018), u16(0x000b), sized(raw.slice(0, 32)), sized(raw.slice(32))) }, opts: { nowMs, roots: [await cert("root", root.spki, "root", root, { ca: true })] } };
  }
  it("accepts a chip key certified for this key id only", async () => {
    const a = await made(bound);
    await expect(verifyTpmCustody(a.e, bound, a.opts)).resolves.toBeUndefined();
    for (const x of others) await expect(verifyTpmCustody(a.e, { ...bound, ...x }, a.opts)).rejects.toMatchObject({ code: "evidence_mismatch" });
    await expect(verifyTpmCustody(a.e, { ...bound, class: "resident" }, a.opts)).rejects.toMatchObject({ code: "evidence_invalid" });
    await expect(verifyTpmCustody(a.e, bound, { nowMs })).rejects.toMatchObject({ code: "evidence_untrusted" });
  });
  it("refuses keys that can leave the chip, virtual TPMs, other certificates and other statements", async () => {
    for (const bit of [1 << 1, 1 << 4, 1 << 5, 1 << 18]) { const a = await made(bound, { attributes: KEEP & ~bit }); await expect(verifyTpmCustody(a.e, bound, a.opts), String(bit)).rejects.toMatchObject({ code: "evidence_not_hardware" }); }
    for (const [o, code] of [[{ maker: "id:4D534654" }, "evidence_not_hardware"], [{ eku: "2b06010505070302" }, "evidence_untrusted"], [{ magic: 1 }, "evidence_invalid"], [{ type: 0x8018 }, "evidence_invalid"], [{ otherKey: true }, "evidence_mismatch"], [{ otherSigner: true }, "evidence_untrusted"]] as const) {
      const a = await made(bound, o);
      await expect(verifyTpmCustody(a.e, bound, a.opts), JSON.stringify(o)).rejects.toMatchObject({ code });
    }
  });
  it("refuses statements cut anywhere, or with bytes after them", async () => {
    const a = await made(bound);
    for (let n = 0; n < a.e.certInfo.length; n += 7) await expect(verifyTpmCustody({ ...a.e, certInfo: a.e.certInfo.slice(0, n) }, bound, a.opts)).rejects.toMatchObject({ code: "evidence_invalid" });
    await expect(verifyTpmCustody({ ...a.e, certInfo: cat(a.e.certInfo, new Uint8Array(1)) }, bound, a.opts)).rejects.toMatchObject({ code: "evidence_invalid" });
  });
});
