// SPDX-License-Identifier: Apache-2.0
/**
 * Cross-language check with the Python package (tests/test_interop.py runs it).
 *   npx tsx kit/vernot-py/scripts/interop.ts sign            -> JSON cases signed by TypeScript
 *   npx tsx kit/vernot-py/scripts/interop.ts verify <file>   -> verifies cases signed by Python
 *   npx tsx kit/vernot-py/scripts/interop.ts bqe <file>      -> verifies and decrypts BQE wires sent by Python
 *   npx tsx kit/vernot-py/scripts/interop.ts nbns <file>     -> verifies NB batch wires and one NS stream signed by Python
 *   npx tsx kit/vernot-py/scripts/interop.ts prehash <file>  -> verifies NQ3 and BQE suite 0x04 wires (HashML-DSA-44) from Python
 * Identities come from fixed seeds so both sides derive the same keys.
 */
import { readFileSync } from "node:fs";
import { createIdentity, publicRecord, vernot, type WireFormat } from "../../../src/vernot/sdk";
import type { VernotJ } from "../../../src/vernot/core";
import { jcs } from "../../../src/vernot/jcs";
import { verifyVernot, StaticKeyResolver } from "../../../src/vernot/verifier";
import { ReplayGuard } from "../../../src/vernot/replayGuard";
import { verifyBatchMessage, StreamReceiver } from "../../../src/vernot/batchStream";

const seed = (b: number, n: number) => new Uint8Array(n).fill(b);
// kind: "44" (default ML-DSA-44), "hybrid" (composite), an optional higher level "65" / "87", or "slh" (SLH-DSA-SHAKE-128f, NQ7).
type Kind = "44" | "hybrid" | "65" | "87" | "slh";
const SEEDS: Record<Kind, [number, number]> = { "44": [0x11, 0x12], hybrid: [0x31, 0x32], "65": [0x51, 0x52], "87": [0x71, 0x72], slh: [0x91, 0x92] };
const ids = async (kind: Kind) => {
  const hybrid = kind === "hybrid";
  const alg = kind === "65" ? "ML-DSA-65" as const : kind === "87" ? "ML-DSA-87" as const : kind === "slh" ? "SLH-DSA-SHAKE-128f" as const : undefined;
  const n = hybrid ? 64 : kind === "slh" ? 48 : 32;
  const [a, b] = SEEDS[kind];
  return {
    ts: await createIdentity({ hybrid, alg, seed: seed(a, n) }),
    py: await createIdentity({ hybrid, alg, seed: seed(b, n) }),
  };
};
const kindOf = (c: { hybrid?: boolean; kind?: Kind }): Kind => c.kind ?? (c.hybrid ? "hybrid" : "44");
const msg = (alg: string, format: string): VernotJ => ({
  id: `msg_interop_${alg}_${format}`, type: "deal_proposal", content: "Rate CHI→DAL: $2.15/mi, café ✓",
  confidence: 0.875, metadata: { rate_per_mile: "2.15", zeta: "last", alpha: "first" }, timestamp: "2026-12-04T12:00:00.000Z", signature: "",
});
const cases = (["44", "hybrid", "65", "87", "slh"] as Kind[]).flatMap((kind) => (["binary", "json"] as WireFormat[]).map((format) => ({ kind, hybrid: kind === "hybrid", format })));
const now = () => Date.parse("2026-12-04T12:00:01.000Z");

async function main() {
  const [mode, file] = process.argv.slice(2);
  if (mode === "sign") {
    const out = [];
    for (const c of cases) {
      const { ts, py } = await ids(c.kind);
      const v = vernot({ identity: ts, peers: [publicRecord(py)], format: c.format, now });
      out.push({ ...c, msg: msg(ts.alg, c.format), env: await v.sign(msg(ts.alg, c.format), py.keyId) });
    }
    console.log(JSON.stringify(out));
    return;
  }
  if (mode === "bqe") {
    // Python encrypted to the X-Wing key with seed 0x41 x 32, at the fixed clock.
    const got = JSON.parse(readFileSync(file, "utf8")) as { hybrid: boolean; wire_b64: string; msg: VernotJ }[];
    const res = [];
    for (const c of got) {
      const { py } = await ids(kindOf(c));
      const r = await verifyVernot(new Uint8Array(Buffer.from(c.wire_b64, "base64")), {
        resolver: new StaticKeyResolver([{ ...publicRecord(py), registered_at: "2026-01-01T00:00:00Z" }]), mode: "live", now,
        replayGuard: new ReplayGuard({ now }), recipientSecretKey: seed(0x41, 32),
      });
      const same = r.verified && jcs({ ...r.msg, signature: "" }) === jcs({ ...c.msg, signature: "" });
      res.push({ hybrid: c.hybrid, suite: Buffer.from(c.wire_b64, "base64")[4], verified: r.verified, reason: r.rejectReason ?? null, same });
    }
    console.log(JSON.stringify(res));
    return;
  }
  if (mode === "prehash") {
    // Python (seed 0x12) signed NQ3 to TypeScript (seed 0x11), and BQE suite 0x04 to the X-Wing key with seed 0x41 x 32.
    const got = JSON.parse(readFileSync(file, "utf8")) as { wire_b64: string; msg: VernotJ }[];
    const { ts, py } = await ids("44");
    // Spec 8.4: a key opts in to the pre-hash formats by listing them.
    const resolver = new StaticKeyResolver([{ ...publicRecord(py), registered_at: "2026-01-01T00:00:00Z", formats: ["NQ2", "NQ3", "BQE3", "BQE4"] }]);
    const res = [];
    for (const c of got) {
      const wire = new Uint8Array(Buffer.from(c.wire_b64, "base64"));
      const r = await verifyVernot(wire, {
        resolver, mode: "live", now, replayGuard: new ReplayGuard({ now }), recipientKeyIds: [ts.keyId], recipientSecretKey: seed(0x41, 32),
      });
      const same = r.verified && jcs({ ...r.msg, signature: "" }) === jcs({ ...c.msg, signature: "" });
      res.push({ version: wire[0], suite: wire[0] === 0x08 ? wire[4] : null, verified: r.verified, reason: r.rejectReason ?? null, same });
    }
    console.log(JSON.stringify(res));
    return;
  }
  if (mode === "nbns") {
    // Python (seed 0x12) signed to TypeScript (seed 0x11): batch wires, then one stream's records in order.
    const got = JSON.parse(readFileSync(file, "utf8")) as { kind: Kind; batch_b64: string[]; stream_b64: string[]; msgs: VernotJ[] }[];
    const res = [];
    for (const c of got) {
      const { ts, py } = await ids(c.kind);
      // Spec 12.2: a key opts in to batch and stream by listing NB and NS.
      const resolver = new StaticKeyResolver([{ ...publicRecord(py), registered_at: "2026-01-01T00:00:00Z", formats: ["NQ", "NB", "NS"] }]);
      const batch = [];
      for (const [k, b] of c.batch_b64.entries()) {
        const r = await verifyBatchMessage(new Uint8Array(Buffer.from(b, "base64")), {
          resolver, recipientKeyIds: [ts.keyId], allowBatch: true, mode: "live", replayGuard: new ReplayGuard({ now }), now,
        });
        batch.push({ verified: r.verified, reason: r.rejectReason ?? null, same: r.verified && jcs({ ...r.msg!, signature: "" }) === jcs({ ...c.msgs[k], signature: "" }) });
      }
      const rx = new StreamReceiver({ resolver, recipientKeyIds: [ts.keyId], allowStream: true, replayGuard: new ReplayGuard({ now }), now });
      const delivered: VernotJ[] = [];
      let error: string | null = null;
      for (const b of c.stream_b64) {
        const step = await rx.push(new Uint8Array(Buffer.from(b, "base64")));
        delivered.push(...step.delivered);
        if (step.error) { error = step.error; break; }
      }
      const end = rx.close();
      const sameStream = delivered.length === c.msgs.length && delivered.every((m, k) => jcs({ ...m, signature: "" }) === jcs({ ...c.msgs[k], signature: "" }));
      res.push({ kind: c.kind, batch, stream: { delivered: delivered.length, error: error ?? end.error ?? null, ended: Boolean(end.ended), same: sameStream } });
    }
    console.log(JSON.stringify(res));
    return;
  }
  const got = JSON.parse(readFileSync(file, "utf8")) as { hybrid: boolean; kind?: Kind; format: WireFormat; msg: VernotJ; env: unknown }[];
  const res = [];
  for (const c of got) {
    const { ts, py } = await ids(kindOf(c));
    const v = vernot({ identity: ts, peers: [publicRecord(py)], format: c.format, now });
    const r = await v.verify(c.env, { anySender: true });
    const same = r.verified && jcs({ ...r.msg, signature: "" }) === jcs({ ...c.msg, signature: "" });
    res.push({ hybrid: c.hybrid, kind: kindOf(c), format: c.format, verified: r.verified, reason: r.rejectReason ?? null, same, envelopeFormat: r.envelopeFormat });
  }
  console.log(JSON.stringify(res));
}
main().catch((e) => { console.error(e); process.exit(1); });
