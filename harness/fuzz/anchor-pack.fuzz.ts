// Fuzz tests for files a stranger hands over: a file anchor record, a calendar's reply and a proof package zip.
// A changed one is refused or shows exactly what the untouched one shows, and nothing crashes.
// Deterministic by default; FUZZ_SEED and FUZZ_RUNS override (see vernot.fuzz.ts).
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import V from "../../test-vectors/anchor/vectors.json";
import F from "../../test-vectors/anchor/ots-finished.json";
import { anchorFile, checkFileAnchor, finishFileAnchor } from "../../src/vernot/selfAnchor";
import { verifyTimeStamp } from "../../src/vernot/receipts/rfc3161";
import { DEFAULT_TSA_PINS } from "../../src/vernot/receipts/anchor";
import { unzip, zipStore } from "../../src/vernot/pack/zipStore";
import { packContents, verifyProofPackage } from "../../src/vernot/pack/proofPackage";
import { jcs } from "../../src/vernot/jcs";

const seed = Number(process.env.FUZZ_SEED ?? 20261221);
const runs = Number(process.env.FUZZ_RUNS ?? 0);
const opts = (dflt: number) => ({ seed, numRuns: runs || dflt });
const bin = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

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
const bytes = fc.uint8Array({ maxLength: 600 });

const FILE = new TextEncoder().encode(jcs({ type: "vernot-anchor-v1", checkpoints: ["vernot anchor test vector"] }));
const NONCE = Uint8Array.from({ length: 8 }, (_, i) => 0x11 * (i + 1));
const by: Record<string, string> = { "freetsa.org": V["freetsa.tsr"], "timestamp.digicert.com": V["digicert.tsr"], "a.pool.opentimestamps.org": V["ots-a.bin"], "b.pool.opentimestamps.org": V["ots-b.bin"] };
const reply = (u: URL) => (F.replies as Record<string, string>)[`${u.host}/${u.pathname.split("/").pop()}`] ?? by[u.host];
const net = async (url: string) => { const b = reply(new URL(url)); return b ? new Response(bin(b)) : new Response("no", { status: 404 }); };
const rec = await anchorFile("a", FILE, { fetch: net, nonce: () => NONCE.slice() });
const done = (await finishFileAnchor(rec, { fetch: net })).record;
const real = await checkFileAnchor(done, FILE);

describe("file anchor records", () => {
  it("a changed token does not count or gives the same time", async () => {
    const digest = new Uint8Array(Buffer.from(V.digest, "hex")), pins = DEFAULT_TSA_PINS.map((p) => p.spki_sha256);
    const time = (await verifyTimeStamp(bin(V["digicert.tsr"]), digest, pins, NONCE)).genTime;
    await fc.assert(fc.asyncProperty(edits, async (es) => {
      const t = change(bin(V["digicert.tsr"]), es);
      const r = await verifyTimeStamp(t, digest, pins, NONCE).catch((e) => { expect(e.name === "Error" || e.code, String(e?.stack)).toBeTruthy(); return null; });
      if (r) expect(r.genTime).toBe(time);
    }), opts(1500));
  });
  it("a changed Bitcoin proof is refused or still readable, leaves the tokens alone, and never throws", async () => {
    await fc.assert(fc.asyncProperty(edits, async (es) => {
      const v = await checkFileAnchor({ ...done, ots: b64(change(bin(done.ots!), es)) }, FILE);
      expect(v.ok || v.reason === "bad_ots").toBe(true);
      expect(v.tokens).toEqual(real.tokens);
    }), opts(1500));
  });
  it("any JSON is a check result, never a crash", async () => {
    const some = fc.oneof(fc.jsonValue(), fc.record({ vernot_file_anchor: fc.constant(1), sha256: fc.constant(V.digest), tsa: fc.array(fc.oneof(fc.jsonValue(), fc.record({ token: fc.string(), nonce: fc.constantFrom("00", "1122334455667788", "") })), { maxLength: 5 }), ots: fc.oneof(fc.constant(null), fc.string(), fc.jsonValue()) }));
    await fc.assert(fc.asyncProperty(some, async (j) => { expect((await checkFileAnchor(j, FILE)).ok).toBe(false); }), opts(2000));
  });
  it("whatever a calendar answers, the record stays good", async () => {
    const answers = Object.values(F.replies as Record<string, string>).map(bin);
    await fc.assert(fc.asyncProperty(fc.oneof(bytes, fc.tuple(fc.constantFrom(...answers), edits).map(([a, es]) => change(a, es))), async (b) => {
      const r = await finishFileAnchor(rec, { fetch: async () => new Response(b as BodyInit) });
      expect((await checkFileAnchor(r.record, FILE)).ok).toBe(true);
    }), opts(1500));
  });
});

describe("proof package zips", () => {
  const files = [{ name: "manifest.json", data: new TextEncoder().encode("{}") }, { name: "messages/0.wire", data: new Uint8Array(300).fill(7) }, { name: "é.txt", data: new TextEncoder().encode("hello") }];
  const zip = zipStore(files, new Date("2026-12-21T00:00:00Z"));
  it("a changed zip is refused with a plain Error, or its files are readable, and checking them never throws", async () => {
    await fc.assert(fc.asyncProperty(fc.oneof(bytes, edits.map((e) => change(zip, e))), async (b) => {
      let got: Awaited<ReturnType<typeof unzip>>;
      try { got = packContents(await unzip(b)); } catch (e) {
        expect(e).toBeInstanceOf(Error);
        expect((e as Error).name, String((e as Error).stack)).not.toMatch(/^(TypeError|RangeError)$/);
        return;
      }
      expect((await verifyProofPackage(got)).ok).toBe(false);
    }), opts(3000));
  });
});
