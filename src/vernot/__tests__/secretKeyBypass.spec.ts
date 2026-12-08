/** Round-2 secret-key guard bypasses (R2-A9): each must now be caught. */
import { describe, expect, it } from "vitest";
import { findSecretKeyMaterial } from "../secretKeyGuard";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { generateBQERecipientKeyPair } from "../encoderBQE";

const H = (o: Record<string, string> = {}) => new Headers(o);
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };

describe("secret key guard bypasses", () => {
  it.each([
    ["signing_seed", { signing_seed: "aa" }],
    ["camelCase privKey", { privKey: "aa" }],
    ["camelCase signingSecretKey", { signingSecretKey: "aa" }],
    ["kem seed", { kemSeed: "aa" }],
    ["nested in message", { message: { recipient_sk_hex: "aa" } }],
  ])("%s", (_n, body) => {
    expect(findSecretKeyMaterial(body, H())).not.toBeNull();
  });

  it("refuses bodies nested deeper than the scan can see", () => {
    let o: Record<string, unknown> = { secret_key: "x" };
    for (let i = 0; i < 80; i++) o = { a: o };
    expect(findSecretKeyMaterial(o, H())).not.toBeNull();
  });

  it("refuses an ML-DSA secret key passed under a public-key name, in a header or the body", async () => {
    const k = await generateMLDSA44KeyPair();
    expect(findSecretKeyMaterial({}, H({ "X-Vernot-Public-Key": hex(k.secretKey) }))).not.toBeNull();
    expect(findSecretKeyMaterial({ public_key_hex: hex(k.secretKey) }, H())).not.toBeNull();
    expect(findSecretKeyMaterial({ data: { blob: b64(k.secretKey) } }, H())).not.toBeNull();
  });

  it("still passes public keys and ordinary data", async () => {
    const k = await generateMLDSA44KeyPair();
    const x = generateBQERecipientKeyPair();
    expect(findSecretKeyMaterial({ public_key_b64: b64(k.publicKey), agent_id: "a", message: { content: "my secret key is safe", metadata: { skip: true } } }, H({ "X-Vernot-Public-Key": hex(x.publicKey) }))).toBeNull();
    expect(findSecretKeyMaterial({ task: "ask", keys: ["sky", "desk"] }, H())).toBeNull();
  });
});

describe("wires that share a secret key's length", () => {
  it("are not mistaken for secret keys", () => {
    const wire = new Uint8Array(2560); wire[0] = 0x11; wire.fill(7, 1);
    expect(findSecretKeyMaterial({ data: b64(wire) }, H())).toBeNull();
  });
});
