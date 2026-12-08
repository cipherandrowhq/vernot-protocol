/**
 * Side by side: one approval message in each lossless format, with its real bytes
 * (first 64 as hex for the comparison page, all of them as full for the home page viewer).
 * Run from the release candidate tree as benchmark/_side.ts:
 *   BENCH_MODULES=/path/node_modules npx tsx benchmark/_side.ts out.json
 */
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { encodeVernotN, decodeVernotN } from "../src/vernot/encoderN";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../src/vernot/encoderNQ";
import { signMessage, type VernotJ } from "../src/vernot/core";
import { TYPE_MAP as TYPE_CODES } from "../src/vernot/codebook";

const req = createRequire(process.env.BENCH_MODULES + "/");
const protobuf = req("protobufjs");
const { Encoder: CborEncoder } = req("cbor-x");
const msgpack = req("@msgpack/msgpack");
const toon = req("@toon-format/toon");
const te = new TextEncoder();
const sortDeep = (v: any): any => v === null || typeof v !== "object" || Array.isArray(v) ? v :
  Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])]));

const root = protobuf.parse(`syntax = "proto3"; import "google/protobuf/struct.proto";
message AgentMessage { string id = 1; uint32 type = 2; string content = 3; optional uint32 confidence = 4;
  google.protobuf.Struct metadata = 5; uint64 timestamp_ms = 6; }`, { keepCase: true }).root;
root.addJSON(protobuf.common["google/protobuf/struct.proto"].nested);
const PB = root.lookupType("AgentMessage");
const val = (v: any): any => typeof v === "number" ? { numberValue: v } : { stringValue: v };
const pb = (m: VernotJ) => PB.encode(PB.fromObject({ id: m.id, type: (TYPE_CODES as any)[m.type], content: m.content,
  confidence: Math.round((m.confidence ?? 0) * 10000),
  metadata: { fields: Object.fromEntries(Object.entries(m.metadata).map(([k, v]) => [k, val(v)])) },
  timestamp_ms: Date.parse(m.timestamp) })).finish();

(async () => {
  const m: any = { id: "resp_3f9a0c12be44", type: "approval_granted", content: "Approved. Book the load at $2.41/mile.",
    confidence: 0.95, metadata: { rate_per_mile: 2.41, payment_terms: "NET-30" }, timestamp: "2026-12-04T06:00:00.000Z", signature: "" };
  m.signature = await signMessage(m);
  const { signature: _s, ...plain } = m;
  const cbor = new CborEncoder({ useRecords: false, mapsAsObjects: true });
  const { publicKey, secretKey } = await generateMLDSA44KeyPair();
  const nq = await encodeVernotNQ2(m, secretKey, publicKey, "ab".repeat(32));
  const n = await encodeVernotN(m);
  const d: any = decodeVernotN(n);
  const rows: Record<string, Uint8Array> = {
    "JSON (pretty)": te.encode(JSON.stringify(plain, null, 2)),
    "JSON (minified)": te.encode(JSON.stringify(plain)),
    "TOON": te.encode(toon.encode(plain)),
    "VERNOT-J": te.encode(JSON.stringify(m)),
    "MessagePack": msgpack.encode(plain, { sortKeys: true }),
    "CBOR (deterministic)": cbor.encode(sortDeep(plain)),
    "Protobuf": pb(m),
    "VERNOT-N": n,
    "VERNOT-NQ (signed)": nq,
  };
  const out = Object.entries(rows).map(([name, b]) => ({ name, bytes: b.length, hex: Buffer.from(b.slice(0, 64)).toString("hex"), full: Buffer.from(b).toString("hex") }));
  console.log(out.map((r) => `${r.name}\t${r.bytes}`).join("\n"), "\nN decodes equal:", d.content === m.content && d.id === m.id);
  writeFileSync(process.argv[2], JSON.stringify({ message: plain, formats: out }, null, 1));
})();
