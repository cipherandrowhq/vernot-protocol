// Property and fuzz tests for agent trails (src/vernot/trail.ts): any sequence of actions
// signs into a trail that verifies, survives JSONL and redaction, and every edit an attacker
// can make to a sealed trail is caught. Deterministic by default; FUZZ_SEED and FUZZ_RUNS override.
import { describe, it, expect, beforeAll } from "vitest";
import fc from "fast-check";
import { createIdentity, publicRecord, type VernotIdentity } from "../../src/vernot/sdk";
import { Trail, verifyTrail, parseTrail, redactTrail, type TrailRecord } from "../../src/vernot/trail";
import type { KeyRecord } from "../../src/vernot/verifier";
import { jcs } from "../../src/vernot/jcs";

const seed = Number(process.env.FUZZ_SEED ?? 20261210);
const runs = Number(process.env.FUZZ_RUNS ?? 0);
const opts = (dflt: number) => ({ seed, numRuns: runs || dflt });

type Op =
  | { k: "call"; name: string; args: unknown }
  | { k: "result"; output: unknown; isError: boolean }
  | { k: "handoff"; from: string; to: string }
  | { k: "output"; output: unknown };

// A trail signs only I-JSON values: jcs refuses an integral number beyond 2^53 - 1 (not_ijson), so generate none.
const isIJson = (v: unknown) => { try { jcs(v); return true; } catch { return false; } };
const jsonish = fc.jsonValue({ maxDepth: 2 }).filter(isIJson);
const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ k: fc.constant("call" as const), name: fc.string({ minLength: 1, maxLength: 20 }), args: jsonish }),
  fc.record({ k: fc.constant("result" as const), output: jsonish, isError: fc.boolean() }),
  fc.record({ k: fc.constant("handoff" as const), from: fc.string({ maxLength: 10 }), to: fc.string({ maxLength: 10 }) }),
  fc.record({ k: fc.constant("output" as const), output: jsonish }),
);

/** Plays the ops into a trail. A result answers the oldest open call, if there is one. */
async function play(t: Trail, ops: Op[], seal: boolean): Promise<TrailRecord[]> {
  const open: number[] = [];
  let n = 0;
  for (const op of ops) {
    if (op.k === "call") { const key = n++; open.push(key); await t.call(key, op.name, op.args); }
    else if (op.k === "result") { if (open.length) await t.result(open.shift(), op.output, op.isError); }
    else if (op.k === "handoff") await t.handoff(op.from, op.to);
    else await t.output(op.output);
  }
  if (seal) await t.seal();
  await t.flush();
  return t.records;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const jsonl = (rs: TrailRecord[]) => rs.map((r) => JSON.stringify(r)).join("\n");

let me: VernotIdentity, other: VernotIdentity, peers: KeyRecord[];
beforeAll(async () => {
  me = await createIdentity({ seed: new Uint8Array(32).fill(1) });
  other = await createIdentity({ seed: new Uint8Array(32).fill(2) });
  peers = [publicRecord(me), publicRecord(other)];
});

describe("any action sequence makes a trail that verifies", () => {
  for (const format of ["binary", "json"] as const) {
    it(`${format}: verifies as built, through JSONL, and redacted`, async () => {
      await fc.assert(fc.asyncProperty(fc.array(opArb, { minLength: 0, maxLength: 6 }), fc.boolean(), async (ops, redactable) => {
        const rs = await play(new Trail({ identity: me, peers, format }, { redactable }), ops, true);
        for (const copy of [rs, parseTrail(jsonl(rs)), redactTrail(rs)]) {
          const rep = await verifyTrail(copy, peers, { requireSealed: true });
          expect(rep.problems).toEqual([]);
          expect(rep).toMatchObject({ ok: true, sealed: true, records: rs.length, signer: me.keyId, head: rs[rs.length - 1].wire_sha256 });
        }
      }), opts(25));
    });
  }
});

type Mut =
  | { k: "drop"; j: number } | { k: "dup"; j: number } | { k: "swap"; a: number; b: number }
  | { k: "cut"; n: number } | { k: "field"; j: number; f: "signed_at" | "kind" | "trail" | "wire_sha256" | "seq" }
  | { k: "envelope"; j: number; pos: number } | { k: "value"; j: number; v: unknown }
  | { k: "foreign"; j: number } | { k: "append"; j: number };

const mutArb: fc.Arbitrary<Mut> = fc.oneof(
  fc.record({ k: fc.constant("drop" as const), j: fc.nat() }),
  fc.record({ k: fc.constant("dup" as const), j: fc.nat() }),
  fc.record({ k: fc.constant("swap" as const), a: fc.nat(), b: fc.nat() }),
  fc.record({ k: fc.constant("cut" as const), n: fc.integer({ min: 1, max: 10 }) }),
  fc.record({ k: fc.constant("field" as const), j: fc.nat(), f: fc.constantFrom("signed_at", "kind", "trail", "wire_sha256", "seq") }),
  fc.record({ k: fc.constant("envelope" as const), j: fc.nat(), pos: fc.nat() }),
  fc.record({ k: fc.constant("value" as const), j: fc.nat(), v: jsonish }),
  fc.record({ k: fc.constant("foreign" as const), j: fc.nat() }),
  fc.record({ k: fc.constant("append" as const), j: fc.nat() }),
);

/** Changes one character of a string to a different one of the same class (hex stays hex, base64 stays base64). */
function tweak(s: string, pos: number): string {
  const i = pos % s.length, c = s[i];
  const alpha = /[0-9a-f]/.test(c) ? "0123456789abcdef" : "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return s.slice(0, i) + alpha[(alpha.indexOf(c) + 1 + alpha.length) % alpha.length] + s.slice(i + 1);
}

/** Applies one attack to a copy of a sealed trail. Returns null when the mutation is a no-op. */
function attack(rs: TrailRecord[], foreign: TrailRecord[], m: Mut): TrailRecord[] | null {
  const out = clone(rs);
  const at = (j: number) => j % out.length;
  switch (m.k) {
    case "drop": out.splice(at(m.j), 1); out.forEach((r, i) => (r.seq = i)); return out;
    case "dup": { const j = at(m.j); out.splice(j, 0, clone(out[j])); out.forEach((r, i) => (r.seq = i)); return out; }
    case "swap": {
      const a = at(m.a), b = at(m.b);
      if (a === b) return null;
      [out[a], out[b]] = [out[b], out[a]];
      out.forEach((r, i) => (r.seq = i));
      return out;
    }
    case "cut": return out.length > m.n ? out.slice(0, out.length - m.n) : out.slice(0, 1);
    case "field": {
      const r = out[at(m.j)];
      if (m.f === "signed_at") r.signed_at = "2020-01-01T00:00:00.000Z";
      if (m.f === "kind") r.kind = r.kind === "handoff" ? "agent_output" : "handoff";
      if (m.f === "trail") r.trail = r.trail + "x";
      if (m.f === "wire_sha256") r.wire_sha256 = tweak(r.wire_sha256, m.j);
      if (m.f === "seq") r.seq = r.seq + out.length;
      return out;
    }
    case "envelope": {
      // Change one character of the signed payload: the binary wire, or the SJ1 message content or sig.
      const e = out[at(m.j)].envelope as unknown as Record<string, unknown>;
      if (e.format === "SJ1") {
        const msg = e.message as { content: string };
        if (m.pos % 2 && msg.content.length) msg.content = tweak(msg.content, m.pos);
        else e.sig = tweak(e.sig as string, m.pos);
      } else {
        const key = Object.keys(e).find((k) => typeof e[k] === "string" && (e[k] as string).length > 100);
        if (!key) return null;
        e[key] = tweak(e[key] as string, m.pos);
      }
      return out;
    }
    case "value": {
      const withValues = out.filter((r) => r.values && Object.keys(r.values).length);
      if (!withValues.length) return null;
      const r = withValues[m.j % withValues.length];
      const k = Object.keys(r.values!)[0];
      if (JSON.stringify(r.values![k]) === JSON.stringify(m.v)) return null;
      r.values![k] = m.v;
      return out;
    }
    case "foreign": {
      // The record at the same place in a fork of this trail. Records before the fork point are identical.
      const j = at(m.j);
      if (JSON.stringify(out[j]) === JSON.stringify(foreign[j])) return null;
      out[j] = clone(foreign[j]);
      return out;
    }
    case "append": out.push({ ...clone(foreign[m.j % foreign.length]), seq: out.length }); return out;
  }
}

describe("no edit to a sealed trail verifies", () => {
  const ops: Op[] = [
    { k: "call", name: "quote", args: { lane: "CHI-DAL", miles: 1000 } },
    { k: "result", output: "$2150.00", isError: false },
    { k: "handoff", from: "triage", to: "pricing" },
    { k: "call", name: "book", args: { load: 7 } },
    { k: "result", output: { ok: true }, isError: false },
    { k: "output", output: { answer: "booked" } },
  ];
  for (const format of ["binary", "json"] as const) {
    for (const redactable of [false, true]) {
      it(`${format}${redactable ? ", redactable" : ""}`, async () => {
        const rs = await play(new Trail({ identity: me, peers, format }, { redactable }), ops, true);
        // A fork: same agent, same trail id, one different argument. Only the hash chain tells its records apart.
        const forkOps = ops.map((o, i) => (i === 3 ? { ...o, args: { load: 8 } } : o)) as Op[];
        const foreign = await play(new Trail({ identity: me, peers, format }, { redactable, trailId: rs[0].trail }), forkOps, true);
        expect((await verifyTrail(rs, peers, { requireSealed: true })).ok).toBe(true);
        await fc.assert(fc.asyncProperty(mutArb, async (m) => {
          const bad = attack(rs, foreign, m);
          if (!bad) return;
          const rep = await verifyTrail(bad, peers, { requireSealed: true });
          expect(rep.ok, `${m.k} accepted: ${JSON.stringify(m)}`).toBe(false);
          // Without requireSealed, the head from the original trail still catches a cut.
          const byHead = await verifyTrail(bad, peers, { head: rs[rs.length - 1].wire_sha256 });
          expect(byHead.ok, `${m.k} accepted with head: ${JSON.stringify(m)}`).toBe(false);
        }), opts(150));
      });
    }
  }

  it("a trail signed by another key is refused when the auditor expects this signer's records", async () => {
    const rs = await play(new Trail({ identity: other, peers }, { to: me.keyId }), ops.slice(0, 2), true);
    expect((await verifyTrail(rs, peers, { to: me.keyId, requireSealed: true })).signer).toBe(other.keyId);
    expect((await verifyTrail(rs, [publicRecord(me)], { to: me.keyId })).ok).toBe(false);
  });
});

describe("untrusted trail files", () => {
  it("parseTrail refuses bad JSON with a SyntaxError and nothing else", () => {
    fc.assert(fc.property(fc.string({ maxLength: 400 }), (s) => {
      try { parseTrail(s); } catch (e) { expect(e).toBeInstanceOf(SyntaxError); }
    }), opts(3000));
  });

  it("verifyTrail reports, and never throws, on arbitrary JSON records", async () => {
    const rec = fc.oneof(
      fc.jsonValue({ maxDepth: 3 }),
      fc.record({ trail: fc.string(), seq: fc.oneof(fc.nat(3), fc.jsonValue()), kind: fc.string(), signed_at: fc.string(),
        wire_sha256: fc.string(), envelope: fc.jsonValue({ maxDepth: 2 }) }, { requiredKeys: [] }),
    );
    await fc.assert(fc.asyncProperty(fc.array(rec, { minLength: 1, maxLength: 5 }), async (records) => {
      const rep = await verifyTrail(records as TrailRecord[], peers, { requireSealed: true });
      expect(rep.ok).toBe(false);
      expect(rep.problems.length).toBeGreaterThan(0);
    }), opts(1500));
  });
});
