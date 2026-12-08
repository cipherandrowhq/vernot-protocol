// Property fuzzing (fast-check) for the VERNOT decoders and the conforming
// verifier. Deterministic by default; FUZZ_SEED and FUZZ_RUNS override.
//   npm run harness:fuzz                      # quick (CI) pass
//   FUZZ_RUNS=20000 npm run harness:fuzz      # long pass
import { describe, it, expect, beforeAll } from "vitest";
import fc from "fast-check";
import type { VernotJ } from "../../src/vernot/core";
import { TYPE_MAP } from "../../src/vernot/codebook";
import { encodeVernotN, decodeVernotN } from "../../src/vernot/encoderN";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../../src/vernot/encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../../src/vernot/encoderBQE";
import { parseStrictJson } from "../../src/vernot/strictJson";
import { fromEnvelope } from "../../src/vernot/mcpEnvelope";
import { ReplayGuard } from "../../src/vernot/replayGuard";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../../src/vernot/verifier";

const seed = Number(process.env.FUZZ_SEED ?? 20261203);
const runs = Number(process.env.FUZZ_RUNS ?? 0);
const opts = (dflt: number) => ({ seed, numRuns: runs || dflt });

// A decoder may reject input by throwing, but a TypeError or RangeError means it
// read past what it checked (an unchecked offset or a missing field).
function expectCleanFailure(f: () => unknown) {
  try { f(); } catch (e) {
    expect(e).toBeInstanceOf(Error);
    // Strict UTF-8 decoding (TextDecoder fatal) rejects with a TypeError by design.
    if (/encoded data was not valid/i.test((e as Error).message)) return;
    expect(e, String((e as Error).message)).not.toBeInstanceOf(TypeError);
    expect(e, String((e as Error).message)).not.toBeInstanceOf(RangeError);
  }
}

const sha256hex = async (b: Uint8Array) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", b)).toString("hex");

const msgArb: fc.Arbitrary<VernotJ> = fc.record({
  id: fc.stringMatching(/^req_[0-9a-f]{12}$/),
  type: fc.constantFrom(...Object.keys(TYPE_MAP)),
  content: fc.string({ minLength: 1, maxLength: 400 }).filter((s) => s.trim().length > 0),
  confidence: fc.oneof(fc.constant(null), fc.integer({ min: 0, max: 10000 }).map((n) => n / 10000)),
  metadata: fc.constant({}),
  timestamp: fc.constant(new Date().toISOString()),
  signature: fc.constant(""),
});

/** One mutation of a valid wire: flip, set, truncate, extend or splice. */
const mutation = (len: number) => fc.oneof(
  fc.record({ k: fc.constant("flip" as const), i: fc.nat(len - 1), bit: fc.nat(7) }),
  fc.record({ k: fc.constant("set" as const), i: fc.nat(len - 1), v: fc.nat(255) }),
  fc.record({ k: fc.constant("truncate" as const), n: fc.integer({ min: 1, max: len }) }),
  fc.record({ k: fc.constant("extend" as const), extra: fc.uint8Array({ minLength: 1, maxLength: 64 }) }),
  fc.record({ k: fc.constant("splice" as const), i: fc.nat(len - 1), bytes: fc.uint8Array({ minLength: 1, maxLength: 32 }) }),
);
type Mut = { k: "flip"; i: number; bit: number } | { k: "set"; i: number; v: number } | { k: "truncate"; n: number }
  | { k: "extend"; extra: Uint8Array } | { k: "splice"; i: number; bytes: Uint8Array };
function apply(w: Uint8Array, m: Mut): Uint8Array {
  const o = w.slice();
  switch (m.k) {
    case "flip": o[m.i] ^= 1 << m.bit; return o;
    case "set": o[m.i] = m.v; return o;
    case "truncate": return o.slice(0, w.length - m.n);
    case "extend": { const r = new Uint8Array(w.length + m.extra.length); r.set(w); r.set(m.extra, w.length); return r; }
    case "splice": { o.set(m.bytes.slice(0, w.length - m.i), m.i); return o; }
  }
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

describe("unkeyed decoders never crash on arbitrary bytes", () => {
  const bytes = fc.oneof(fc.uint8Array({ maxLength: 4096 }),
    // Start with a real version byte so the fuzzer gets past the first check.
    fc.tuple(fc.constantFrom(0x02, 0x03, 0x08, 0x0a, 0x0e, 0x0f, 0x11), fc.uint8Array({ maxLength: 4096 }))
      .map(([v, b]) => Uint8Array.of(v, ...b)));
  // detectFormat and autoDecode also read formats outside the spec; they are fuzzed in legacy.fuzz.ts.
  for (const [name, f] of [["decodeVernotN", decodeVernotN], ["parseStrictJson", parseStrictJson]] as const) {
    it(name, () => {
      fc.assert(fc.property(bytes, (b) => expectCleanFailure(() => (f as (b: Uint8Array) => unknown)(b))), opts(3000));
    });
  }
  it("fromEnvelope on arbitrary JSON values", () => {
    fc.assert(fc.property(fc.jsonValue(), (v) => expectCleanFailure(() => fromEnvelope(v))), opts(2000));
  });
});

describe("VERNOT-N round trip", () => {
  it("decode(encode(m)) keeps every signed field", async () => {
    await fc.assert(fc.asyncProperty(msgArb, async (m) => {
      const d = decodeVernotN(await encodeVernotN(m));
      expect({ id: d.id, type: d.type, content: d.content, confidence: d.confidence })
        .toEqual({ id: m.id, type: m.type, content: m.content, confidence: m.confidence });
    }), opts(500));
  });
});

describe("verifier: no mutated wire ever verifies", () => {
  let rec: KeyRecord, sk: Uint8Array, pk: Uint8Array, rcpt: { publicKey: Uint8Array; secretKey: Uint8Array }, rcptKid: string;
  let nq2: Uint8Array, bqe: Uint8Array;
  const base = (): VernotJ => ({ id: "req_0123456789ab", type: "deal_proposal", content: "Offer $2.10/mile",
    confidence: 0.9, metadata: {}, timestamp: new Date().toISOString(), signature: "" });

  beforeAll(async () => {
    const k = await generateMLDSA44KeyPair();
    sk = k.secretKey; pk = k.publicKey;
    rec = { key_id: k.keyId, public_key: pk, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
      registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null };
    rcpt = generateBQERecipientKeyPair();
    rcptKid = await sha256hex(rcpt.publicKey);
    nq2 = await encodeVernotNQ2(base(), sk, pk, rcptKid);
    bqe = await encodeVernotBQE(base(), sk, pk, rcpt.publicKey);
  });

  const verify = (w: Uint8Array) => verifyVernot(w, {
    resolver: new StaticKeyResolver([rec]), mode: "live", replayGuard: new ReplayGuard(),
    recipientKeyIds: [rcptKid], recipientSecretKey: rcpt.secretKey,
  });

  it("controls: the unmutated wires verify", async () => {
    expect((await verify(nq2)).verified).toBe(true);
    expect((await verify(bqe)).verified).toBe(true);
  });

  for (const [name, get, dflt] of [["NQ v2", () => nq2, 400], ["BQE 0x03", () => bqe, 150]] as const) {
    it(`${name}: mutations are rejected without throwing`, async () => {
      const w = get();
      const accepted: string[] = [];
      await fc.assert(fc.asyncProperty(mutation(w.length), async (m) => {
        const mw = apply(w, m as Mut);
        if (same(mw, w)) return;
        const r = await verify(mw);
        if (r.verified) accepted.push(`${m.k}@${"i" in m ? m.i : "n" in m ? m.n : "end"}`);
        // Includes the carried sender key: it must equal the resolved key (finding 2).
        expect(r.verified, `${m.k} accepted`).toBe(false);
      }), opts(dflt));
      expect(accepted).toEqual([]);
    });
  }

  it("live mode accepts each wire once", async () => {
    const guard = new ReplayGuard();
    const o = { resolver: new StaticKeyResolver([rec]), mode: "live" as const, replayGuard: guard,
      recipientKeyIds: [rcptKid], recipientSecretKey: rcpt.secretKey };
    const w = await encodeVernotBQE(base(), sk, pk, rcpt.publicKey);
    expect((await verifyVernot(w, o)).verified).toBe(true);
    expect(await verifyVernot(w, o)).toMatchObject({ verified: false, rejectReason: "replay" });
  });
});

// Model-based check of ReplayGuard against spec 11.2: reject stale and future,
// reject a repeat while the earlier copy could still be fresh. The guard may be
// stricter than the model, never looser. (Ported from PR #67.)
describe("ReplayGuard vs the spec 11.2 model", () => {
  it("never accepts what the model rejects", async () => {
    const step = fc.record({
      dt: fc.constantFrom(0, 10, 0.5, 1, 1.001, 2), // 0 or 10 ms, else a multiple of W
      key: fc.constantFrom("k0", "k1"),
      id: fc.constantFrom("m0", "m1", "m2", "m3"),
      off: fc.constantFrom("-2W", "-W-1", "-W", "-1", "0", "1", "K", "K+1"),
    });
    await fc.assert(fc.asyncProperty(
      fc.constantFrom(1000, 300_000, 3_600_000), fc.constantFrom(0, 500, 30_000), fc.array(step, { minLength: 1, maxLength: 30 }),
      async (W, K, steps) => {
        let now = 1_000_000_000;
        const guard = new ReplayGuard({ windowMs: W, maxSkewMs: K, now: () => now });
        const accepted = new Map<string, number>();
        for (const s of steps) {
          now += s.dt === 0 || s.dt === 10 ? s.dt : Math.round(s.dt * W);
          const ts = now + ({ "-2W": -2 * W, "-W-1": -W - 1, "-W": -W, "-1": -1, "0": 0, "1": 1, K, "K+1": K + 1 } as Record<string, number>)[s.off];
          const got = await guard.check(s.key, s.id, ts);
          const prev = accepted.get(`${s.key}:${s.id}`);
          const want = ts < now - W ? "stale" : ts > now + K ? "future"
            : prev !== undefined && now <= prev + W ? "replay" : "ok";
          if (got.ok) expect(want, `accepted ${s.key}/${s.id} ts=now${ts - now} W=${W} K=${K}`).toBe("ok");
          if (got.ok) accepted.set(`${s.key}:${s.id}`, ts);
        }
      }), opts(2000));
  });
});
