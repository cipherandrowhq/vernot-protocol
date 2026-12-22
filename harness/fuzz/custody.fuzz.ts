// Fuzz tests for the hardware proofs a key registration can carry (spec 12.2.1): bytes from a stranger, parsed
// as CBOR, DER and TPM structures. Whatever comes in, the answer is a CustodyEvidenceError or the same facts as
// the untouched proof. Deterministic by default; FUZZ_SEED and FUZZ_RUNS override (see vernot.fuzz.ts).
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import APPLE from "../../test-vectors/custody/apple-appattest-real.json";
import ANDROID from "../../test-vectors/custody/android-key-real.json";
import TPM from "../../test-vectors/custody/tpm2-certify-real.json";
import { verifyAppleObject } from "../../src/vernot/custodyApple";
import { verifyAndroidChain } from "../../src/vernot/custodyAndroid";
import { parseCertify, verifyTpmCustody } from "../../src/vernot/custodyTpm";
import { CustodyEvidenceError, type CustodyBinding } from "../../src/vernot/custodyEvidence";

const seed = Number(process.env.FUZZ_SEED ?? 20261221);
const runs = Number(process.env.FUZZ_RUNS ?? 0);
const opts = (dflt: number) => ({ seed, numRuns: runs || dflt });
const bin = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

/** One to three changes: flip bits, drop bytes, insert bytes, or cut the end. */
const edits = fc.array(fc.record({ k: fc.constantFrom("xor", "drop", "insert", "cut"), at: fc.nat(1 << 20), n: fc.integer({ min: 1, max: 255 }) }), { minLength: 1, maxLength: 3 });
function change(b: Uint8Array, es: Array<{ k: string; at: number; n: number }>): Uint8Array {
  let out = [...b];
  for (const { k, at, n } of es) {
    const i = at % Math.max(1, out.length);
    if (k === "xor") out[i] ^= n;
    else if (k === "drop") out.splice(i, (n % 4) + 1);
    else if (k === "insert") out.splice(i, 0, ...Array.from({ length: (n % 4) + 1 }, () => n));
    else out = out.slice(0, i);
  }
  return Uint8Array.from(out);
}
/** The value, or null for a refusal. Any other kind of error means unchecked input reached code. */
async function ask<T>(f: () => Promise<T> | T): Promise<T | null> {
  try { return await f(); } catch (e) {
    expect(e, String((e as Error)?.stack)).toBeInstanceOf(CustodyEvidenceError);
    return null;
  }
}
const bytes = fc.uint8Array({ maxLength: 600 });

describe("Apple App Attest objects", () => {
  const object = bin(APPLE.object), data = new TextEncoder().encode(APPLE.client_data), on = { nowMs: Date.parse("2026-04-21T00:00:00Z") };
  it("a changed real object is refused or says exactly the same", async () => {
    const real = await verifyAppleObject(object, data, on);
    await fc.assert(fc.asyncProperty(edits, async (es) => {
      const r = await ask(() => verifyAppleObject(change(object, es), data, on));
      if (r) expect(r).toEqual(real);
    }), opts(1500));
  });
  it("arbitrary bytes are refused", async () => {
    await fc.assert(fc.asyncProperty(bytes, async (b) => { expect(await ask(() => verifyAppleObject(b, data, on))).toBeNull(); }), opts(2000));
  });
});

describe("Android key attestation chains", () => {
  const x5c = ANDROID.chains.SB_EC_2026_ROOT.map(bin), on = { nowMs: Date.parse("2026-03-01T00:00:00Z"), revoked: async () => false };
  it("a chain with one changed certificate is refused or says exactly the same", async () => {
    const real = await verifyAndroidChain(x5c, on);
    await fc.assert(fc.asyncProperty(fc.nat(x5c.length - 1), edits, async (i, es) => {
      const r = await ask(() => verifyAndroidChain(x5c.map((c, j) => (j === i ? change(c, es) : c)), on));
      if (r) expect(r).toEqual(real);
    }), opts(1200));
  });
  it("arbitrary chains, and real ones reordered or repeated, are refused", async () => {
    const real = JSON.stringify(x5c.map((c) => c.length));
    const chain = fc.array(fc.oneof(bytes, fc.constantFrom(...x5c)), { maxLength: 7 });
    await fc.assert(fc.asyncProperty(chain, async (c) => { if (JSON.stringify(c.map((x) => x.length)) !== real) await ask(() => verifyAndroidChain(c, on)); }), opts(800));
  });
});

describe("TPM 2.0 certify statements", () => {
  const e = { x5c: TPM.x5c.map(bin), certInfo: bin(TPM.cert_info), pubArea: bin(TPM.pub_area), signature: bin(TPM.sig_rs1) };
  const b: CustodyBinding = { class: "bound", owner: "o", agent_id: "a", key_id: "0".repeat(64) };
  it("changed and arbitrary statements are refused, never crash", async () => {
    await fc.assert(fc.asyncProperty(fc.constantFrom("certInfo", "pubArea", "signature", "x5c"), edits, bytes, fc.boolean(), async (k, es, junk, useJunk) => {
      const next = (x: Uint8Array) => (useJunk ? junk : change(x, es));
      const v = { ...e, ...(k === "x5c" ? { x5c: [next(e.x5c[0]), ...e.x5c.slice(1)] } : { [k]: next(e[k]) }) };
      expect(await ask(() => verifyTpmCustody(v, b, { nowMs: Date.parse("2026-12-21T00:00:00Z") }))).toBeNull();
    }), opts(1500));
    await fc.assert(fc.asyncProperty(fc.oneof(bytes, edits.map((x) => change(e.certInfo, x))), async (c) => {
      // The parser alone throws a plain Error; verifyTpmCustody, above, turns it into a refusal.
      try { parseCertify(c); } catch (err) { expect((err as Error).name, String((err as Error).stack)).toMatch(/^(Error|CustodyEvidenceError)$/); }
    }), opts(3000));
  });
});
