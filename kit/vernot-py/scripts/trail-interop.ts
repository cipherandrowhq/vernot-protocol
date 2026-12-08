// SPDX-License-Identifier: Apache-2.0
/**
 * Python and TypeScript check each other's agent trails (vernot.trail / src/vernot/trail.ts).
 *   npx tsx kit/vernot-py/scripts/trail-interop.ts sign            -> trails signed by TypeScript
 *   npx tsx kit/vernot-py/scripts/trail-interop.ts verify <file>   -> verifies trails signed by Python
 *   npx tsx kit/vernot-py/scripts/trail-interop.ts identity <file> -> loadOrCreateIdentity: key_id, alg, file mode
 */
import { readFileSync, statSync } from "node:fs";
import { loadOrCreateIdentity } from "../../../src/vernot/identityFile";
import { createIdentity, type WireFormat } from "../../../src/vernot/sdk";
import { Trail, verifyTrail, type TrailRecord } from "../../../src/vernot/trail";
import { bytesToHex, hexToBytes } from "../../../src/vernot/codebook";

const cases = [false, true].flatMap((hybrid) => (["binary", "json"] as WireFormat[]).map((format) => ({ hybrid, format })));

async function main(): Promise<void> {
  const [mode, file] = process.argv.slice(2);
  if (mode === "sign") {
    const out = [];
    for (const c of cases) {
      const me = await createIdentity({ hybrid: c.hybrid, seed: new Uint8Array(c.hybrid ? 64 : 32).fill(0x21) });
      const t = new Trail({ identity: me, peers: [], format: c.format });
      await t.call("k", "quote", { lane: "CHI→DAL", miles: 1000, rate: 2.15 });
      await t.result("k", "café ✓ $2150.00");
      await t.handoff("triage", "pricing");
      await t.output({ answer: "x".repeat(70_000) }, "pricing");
      out.push({ ...c, key_id: me.keyId, public_key: bytesToHex(me.publicKey), alg: me.alg, records: t.records });
    }
    console.log(JSON.stringify(out));
  } else if (mode === "verify") {
    const cs = JSON.parse(readFileSync(file, "utf8")) as { key_id: string; public_key: string; alg: string; records: TrailRecord[] }[];
    const res = [];
    for (const c of cs) {
      const peer = { key_id: c.key_id, public_key: hexToBytes(c.public_key), algorithm: c.alg, agent_id: "", owner: "", registered_at: "2026-01-01T00:00:00Z", expires_at: null, revoked_at: null };
      const r = await verifyTrail(c.records, [peer as any]);
      res.push({ ok: r.ok, problems: r.problems, records: r.records });
    }
    console.log(JSON.stringify(res));
  } else if (mode === "identity") {
    const id = await loadOrCreateIdentity(file, { hybrid: process.argv[4] === "hybrid" });
    console.log(JSON.stringify({ key_id: id.keyId, alg: id.alg, mode: statSync(file).mode & 0o777 }));
  } else {
    console.error("usage: trail-interop.ts sign | verify <file>");
    process.exit(2);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
