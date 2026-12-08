// C2SP Wycheproof vectors for the WebCrypto primitives VERNOT calls:
// AES-GCM (BQE payload), HKDF-SHA256 (BQE key schedule), Ed25519 (legacy
// signatures). Runs in Node (npm run harness) and in workerd
// (npm run harness:workerd), since the runtime supplies these.
import { describe, it, expect, afterAll } from "vitest";
import aesGcm from "../vectors/data/wycheproof/aes_gcm_test.json";
import hkdf from "../vectors/data/wycheproof/hkdf_sha256_test.json";
import ed25519 from "../vectors/data/wycheproof/ed25519_test.json";
import { checkEd25519PublicKey } from "../../src/auth/ed25519Key";

const hex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((b) => parseInt(b, 16)));
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const cases = (j: any, keep: (g: any) => boolean = () => true) =>
  j.testGroups.filter(keep).flatMap((g: any) =>
    g.tests.map((t: any) => [`tc${t.tcId} ${t.result} ${t.comment ?? ""}`.trim(), g, t]));

describe("Wycheproof AES-GCM (128/256-bit key, 96-bit IV, 128-bit tag)", () => {
  const keep = (g: any) => [128, 256].includes(g.keySize) && g.ivSize === 96 && g.tagSize === 128;
  it.each(cases(aesGcm, keep))("%s", async (_n, _g, t: any) => {
    const alg = { name: "AES-GCM", iv: hex(t.iv), additionalData: hex(t.aad), tagLength: 128 };
    const key = await crypto.subtle.importKey("raw", hex(t.key), "AES-GCM", false, ["encrypt", "decrypt"]);
    let pt: string | null = null;
    try { pt = toHex(new Uint8Array(await crypto.subtle.decrypt(alg, key, hex(t.ct + t.tag)))); } catch { pt = null; }
    if (t.result === "invalid") { expect(pt === null || pt !== t.msg).toBe(true); return; }
    expect(pt).toBe(t.msg);
    expect(toHex(new Uint8Array(await crypto.subtle.encrypt(alg, key, hex(t.msg))))).toBe(t.ct + t.tag);
  });
});

describe("Wycheproof HKDF-SHA256", () => {
  it.each(cases(hkdf))("%s", async (_n, _g, t: any) => {
    let okm: string | null = null;
    try {
      const base = await crypto.subtle.importKey("raw", hex(t.ikm), "HKDF", false, ["deriveBits"]);
      okm = toHex(new Uint8Array(await crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt: hex(t.salt), info: hex(t.info) }, base, t.size * 8)));
    } catch { okm = null; }
    if (t.result === "invalid") expect(okm).toBeNull();
    else expect(okm).toBe(t.okm);
  });
});

describe("Wycheproof Ed25519 verify", () => {
  it.each(cases(ed25519))("%s", async (_n, g: any, t: any) => {
    let ok = false;
    try {
      const pk = await crypto.subtle.importKey("raw", hex(g.publicKey.pk), { name: "Ed25519" }, false, ["verify"]);
      ok = await crypto.subtle.verify("Ed25519", pk, hex(t.sig), hex(t.msg));
    } catch { ok = false; }
    // "acceptable" = small-order or identity public keys. The runtime may accept
    // them; VERNOT refuses them (src/auth/ed25519Key.ts).
    if (t.result === "acceptable") {
      if (ok) smallOrderAccepted.push(t.tcId);
      // VERNOT refuses these keys at registration and at verify.
      expect(checkEd25519PublicKey(hex(g.publicKey.pk)).ok).toBe(false);
      return;
    }
    // Every key Wycheproof marks valid must still register.
    if (t.result === "valid") expect(checkEd25519PublicKey(hex(g.publicKey.pk)).ok).toBe(true);
    expect(ok).toBe(t.result === "valid");
  });
  const smallOrderAccepted: number[] = [];
  afterAll(() => {
    if (smallOrderAccepted.length) console.warn(`[wycheproof] runtime Ed25519 accepted ${smallOrderAccepted.length} small-order/identity key cases`);
  });
});
