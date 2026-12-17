// SPDX-License-Identifier: Apache-2.0
/**
 * Python and TypeScript check each other's record bundles (vernot.record / src/vernot/record.ts).
 *   npx tsx kit/vernot-py/scripts/record-interop.ts sign            -> bundles signed by TypeScript, with their files
 *   npx tsx kit/vernot-py/scripts/record-interop.ts stamped         -> a bundle stamped blind, plus attester and log keys
 *   npx tsx kit/vernot-py/scripts/record-interop.ts verify <file>   -> verifies bundles signed by Python, then stamps
 *                                                                     each ML-DSA-44 one blind and verifies its receipt
 */
import { readFileSync } from "node:fs";
import { createIdentity, publicRecord, type WireFormat } from "../../../src/vernot/sdk";
import { stampRecord, verifyRecord, type RecordBundle } from "../../../src/vernot/record";
import { bytesToHex, hexToBytes } from "../../../src/vernot/codebook";
import { generateMLDSA44KeyPair } from "../../../src/vernot/encoderNQ";
import { LocalAttester, MemoryLogStore, ReceiptLog } from "../../../src/vernot/receipts/log";
import { blindStampRequest } from "../../../src/vernot/receipts/blind";
import { StaticKeyResolver, type KeyRecord } from "../../../src/vernot/verifier";
import type { Stamper } from "../../../src/vernot/stampQueue";

const te = new TextEncoder();
const FILES: Record<string, string> = { "CA1.wav": "000102030405fffe", "CA1.txt": bytesToHex(te.encode("Agent: the fee is $0. Café ✓")), "sms-1": bytesToHex(te.encode("Reply YES")) };
const items = () => [
  { name: "CA1.wav", kind: "recording" as const, bytes: hexToBytes(FILES["CA1.wav"]) },
  { name: "CA1.txt", kind: "transcript" as const, bytes: "Agent: the fee is $0. Café ✓" },
  { name: "sms-1", kind: "message" as const, bytes: "Reply YES", mime: "text/plain" },
];
const cases = [false, true].flatMap((hybrid) => (["binary", "json"] as WireFormat[]).map((format) => ({ hybrid, format })));
const keyRec = (c: { key_id: string; public_key: string; alg: string }): KeyRecord => ({ key_id: c.key_id, public_key: hexToBytes(c.public_key),
  algorithm: c.alg as KeyRecord["algorithm"], agent_id: "a", owner: "o", registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null });

async function testLog(signers: KeyRecord[]) {
  const [attester, logKey] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
  const origin = "record.test/vernot/v1";
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin, attester: new LocalAttester({ keyPair: attester, resolver: new StaticKeyResolver(signers) }), logKey });
  const attesterRec: KeyRecord = { key_id: attester.keyId, public_key: attester.publicKey, algorithm: "ML-DSA-44", agent_id: "attester", owner: "log",
    registered_at: new Date(0).toISOString(), expires_at: null, revoked_at: null };
  return { log, attester, logKey, origin, receipts: { resolver: new StaticKeyResolver([attesterRec]), logs: [{ publicKey: logKey.publicKey, origin }] } };
}

async function main(): Promise<void> {
  const [mode, file] = process.argv.slice(2);
  if (mode === "sign") {
    const out = [];
    for (const c of cases) {
      const me = await createIdentity({ hybrid: c.hybrid, seed: new Uint8Array(c.hybrid ? 64 : 32).fill(0x31) });
      const { bundle } = await stampRecord({ v: { identity: me, peers: [], format: c.format }, items: items(), scope: "everything", subject: "call CA1 ✓", context: { channel: "voice", n: 3 } });
      out.push({ ...c, key_id: me.keyId, public_key: bytesToHex(me.publicKey), alg: me.alg, bundle, files: FILES });
    }
    console.log(JSON.stringify(out));
  } else if (mode === "stamped") {
    const me = await createIdentity({ seed: new Uint8Array(32).fill(0x32) });
    const L = await testLog([publicRecord(me)]);
    const stamper = { stamp: async (w: Uint8Array, o: { signerPublicKey?: Uint8Array } = {}) => ({ status: "stamped" as const, receipt: await L.log.attest(blindStampRequest(w, o.signerPublicKey!)) }) } as unknown as Stamper;
    const { bundle } = await stampRecord({ v: { identity: me, peers: [] }, items: items(), scope: "everything", stamper });
    console.log(JSON.stringify({ key_id: me.keyId, public_key: bytesToHex(me.publicKey), alg: me.alg, bundle, files: FILES,
      attester: { key_id: L.attester.keyId, public_key: bytesToHex(L.attester.publicKey) }, log: { public_key: bytesToHex(L.logKey.publicKey), origin: L.origin } }));
  } else if (mode === "verify") {
    const input = JSON.parse(readFileSync(file!, "utf8")) as { key_id: string; public_key: string; alg: string; bundle: RecordBundle; files: Record<string, string>; expect_ok?: boolean }[];
    const res = [];
    for (const c of input) {
      const files = Object.fromEntries(Object.entries(c.files).map(([k, v]) => [k, hexToBytes(v)]));
      const rec = keyRec(c);
      const r = await verifyRecord(c.bundle, files, [rec]);
      let stamped: boolean | null = null;
      if (c.alg === "ML-DSA-44" && c.bundle.envelope && (c.bundle.envelope as { format?: string }).format !== "SJ1" && r.ok) {
        // Stamp the Python-signed bundle blind into a TypeScript log, then check it with the receipt.
        const L = await testLog([rec]);
        const { fromEnvelope } = await import("../../../src/vernot/mcpEnvelope");
        const receipt = await L.log.attest(blindStampRequest(fromEnvelope(c.bundle.envelope), rec.public_key));
        const s = await verifyRecord({ ...c.bundle, stamp: { status: "stamped", receipt } }, files, [rec], { receipts: L.receipts, requireStamped: true });
        stamped = s.ok && s.stamped;
      }
      res.push({ ok: r.ok, problems: r.problems, items: r.items.length, signer: r.signer, stamped });
    }
    console.log(JSON.stringify(res));
  } else {
    console.error("usage: record-interop.ts sign | stamped | verify <file>");
    process.exit(2);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
