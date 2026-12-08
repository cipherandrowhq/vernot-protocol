/**
 * Format comparison: VERNOT-J, VERNOT-N, JSON, TOON, Protobuf, CBOR, MessagePack.
 * Same five agent messages for every format. Writes results JSON to argv[2].
 *
 * To run: the imports expect this file one folder below the repo root, and the comparison
 * libraries in a separate folder (they are not dependencies of the SDK):
 *   mkdir -p bench /tmp/fmt && cp site/content/code/format-bench.ts bench/
 *   (cd /tmp/fmt && npm i protobufjs cbor-x @msgpack/msgpack @toon-format/toon js-tiktoken)
 *   BENCH_MODULES=/tmp/fmt/node_modules npx tsx bench/format-bench.ts results.json
 */
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { encodeVernotN, decodeVernotN } from "../src/vernot/encoderN";
import { encodeVernotNQ2, decodeVernotNQ2, generateMLDSA44KeyPair } from "../src/vernot/encoderNQ";
import { signMessage, type VernotJ } from "../src/vernot/core";
import { TYPE_MAP as TYPE_CODES } from "../src/vernot/codebook";

const req = createRequire(process.env.BENCH_MODULES + "/");
const protobuf = req("protobufjs");
const { Encoder: CborEncoder } = req("cbor-x");
const msgpack = req("@msgpack/msgpack");
const toon = req("@toon-format/toon");
const o200k = req("js-tiktoken").getEncoding("o200k_base");

const te = new TextEncoder();
const jcs = (v: unknown): string => {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(jcs).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).sort().map((k) => JSON.stringify(k) + ":" + jcs(o[k])).join(",") + "}";
};
const sortDeep = (v: unknown): unknown => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return v;
  const o = v as Record<string, unknown>;
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortDeep(o[k])]));
};

const report = `Q3 freight audit for lane Chicago IL to Dallas TX. ` +
  `We reviewed 214 loads booked between July 1 and September 30. Average linehaul rate was $2.41 per mile, ` +
  `up 6% on Q2, with fuel surcharge averaging $0.58. Detention was billed on 37 loads (17%), mostly at two ` +
  `consignee docks in Dallas where average dwell was 3.4 hours. Eleven loads had rate confirmations that did ` +
  `not match the invoice; nine were corrected, two remain disputed for a total of $1,840. Recommendation: ` +
  `renegotiate detention terms with the two Dallas receivers, move payment terms from NET-30 to NET-21 for ` +
  `carriers with on-time rates above 95%, and flag broker MC 884213 for review after three late payments. `;

async function messages(): Promise<Array<{ key: string; label: string; msg: VernotJ }>> {
  const ts = "2026-12-04T06:00:00.000Z";
  const base = async (m: Omit<VernotJ, "signature">): Promise<VernotJ> => {
    const v = { ...m, signature: "" } as VernotJ;
    v.signature = await signMessage(v);
    return v;
  };
  return [
    { key: "small", label: "Small: approval", msg: await base({
      id: "resp_3f9a0c12be44", type: "approval_granted", content: "Approved. Book the load at the quoted rate.",
      confidence: 0.95, metadata: { deal_id: "deal_7f21" }, timestamp: ts }) },
    { key: "medium", label: "Medium: agent answer", msg: await base({
      id: "resp_8c0d4e7a1b22", type: "agent_output",
      content: report.slice(0, 520), confidence: 0.82,
      metadata: { lane: "CHI-DAL", rate_per_mile: 2.41, fuel_surcharge: 0.58, payment_terms: "NET-30", equipment_type: "dry_van", source: "q3-audit" },
      timestamp: ts }) },
    { key: "large", label: "Large: 8 KB report", msg: await base({
      id: "resp_d1e2f3a4b5c6", type: "task_result", content: report.repeat(12).slice(0, 8000), confidence: 0.77,
      metadata: { task: "q3-freight-audit", pages: 14, disputed_total: 1840, reviewed_loads: 214, flagged: { mc: "884213", reason: "late_payments", count: 3 } },
      timestamp: ts }) },
    { key: "mcp", label: "MCP tool call", msg: await base({
      id: "msg_8f14e45fceea167a5a36dedd4bea2543", type: "tool_call",
      content: jcs({ name: "search_invoices", arguments: { quarter: "Q3", status: "unpaid", customer_id: "cus_4421", limit: 50, include_lines: true } }),
      confidence: null, metadata: {}, timestamp: ts }) },
    { key: "a2a", label: "A2A reply", msg: await base({
      id: "9b2c6c1e-4f6a-4d0e-9a51-6f2f4d1b7c33", type: "agent_message",
      content: jcs([{ text: "Carrier MC 102938 is active, insured to $1M cargo, and has no open safety alerts. Safe to book." },
        { data: { mc: "102938", authority: "active", cargo_limit_usd: 1000000, alerts: 0 }, mediaType: "application/json" }]),
      confidence: 0.9,
      metadata: { a2a_role: "ROLE_AGENT", a2a_context_id: "ctx-55f1a2", a2a_task_id: "task-0c9e77", in_reply_to: "5d0e1a2b-77c4-4e19-8f00-1b2c3d4e5f60" },
      timestamp: ts }) },
  ];
}

// Protobuf: same advantages as N (type as a varint code, ms timestamp, scaled confidence), metadata as Struct.
const root = protobuf.parse(`
syntax = "proto3";
import "google/protobuf/struct.proto";
message AgentMessage {
  string id = 1;
  uint32 type = 2;
  string content = 3;
  optional uint32 confidence = 4;
  google.protobuf.Struct metadata = 5;
  uint64 timestamp_ms = 6;
}`, { keepCase: true }).root;
root.addJSON(protobuf.common["google/protobuf/struct.proto"].nested);
const PB = root.lookupType("AgentMessage");
const toStruct = (o: Record<string, unknown>): unknown => ({ fields: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, toValue(v)])) });
const toValue = (v: unknown): unknown =>
  v === null ? { nullValue: 0 } : typeof v === "number" ? { numberValue: v } : typeof v === "string" ? { stringValue: v } :
  typeof v === "boolean" ? { boolValue: v } : { structValue: toStruct(v as Record<string, unknown>) };
const fromValue = (v: any): unknown => v.structValue ? fromStruct(v.structValue) : v.stringValue ?? v.numberValue ?? v.boolValue ?? null;
const fromStruct = (s: any): Record<string, unknown> => Object.fromEntries(Object.entries(s.fields ?? {}).map(([k, v]) => [k, fromValue(v)]));
const REV_TYPE = Object.fromEntries(Object.entries(TYPE_CODES as Record<string, number>).map(([k, v]) => [v, k]));
const pbEncode = (m: VernotJ) => PB.encode(PB.fromObject({
  id: m.id, type: (TYPE_CODES as Record<string, number>)[m.type], content: m.content,
  ...(m.confidence === null ? {} : { confidence: Math.round(m.confidence * 10000) }),
  metadata: toStruct(m.metadata), timestamp_ms: Date.parse(m.timestamp),
})).finish();
const pbDecode = (b: Uint8Array) => {
  const o: any = PB.toObject(PB.decode(b), { longs: Number, defaults: false });
  return { id: o.id, type: REV_TYPE[o.type], content: o.content, confidence: o.confidence === undefined ? null : o.confidence / 10000,
    metadata: fromStruct(o.metadata ?? {}), timestamp: new Date(o.timestamp_ms).toISOString() };
};

const strip = (m: VernotJ) => { const { signature: _s, ...rest } = m; return rest; };
const cbor = new CborEncoder({ useRecords: false, mapsAsObjects: true });

type Fmt = { name: string; enc: (m: VernotJ) => Uint8Array | Promise<Uint8Array>; dec?: (b: Uint8Array) => unknown; lossy?: boolean };
const FORMATS: Fmt[] = [
  { name: "JSON (pretty)", enc: (m) => te.encode(JSON.stringify(strip(m), null, 2)), dec: (b) => JSON.parse(new TextDecoder().decode(b)) },
  { name: "JSON (minified)", enc: (m) => te.encode(JSON.stringify(strip(m))), dec: (b) => JSON.parse(new TextDecoder().decode(b)) },
  { name: "TOON", enc: (m) => te.encode(toon.encode(strip(m))), dec: (b) => toon.decode(new TextDecoder().decode(b)) },
  { name: "VERNOT-J", enc: (m) => te.encode(JSON.stringify(m)), dec: (b) => JSON.parse(new TextDecoder().decode(b)) },
  { name: "MessagePack", enc: (m) => msgpack.encode(strip(m), { sortKeys: true }), dec: (b) => msgpack.decode(b) },
  { name: "CBOR (deterministic)", enc: (m) => cbor.encode(sortDeep(strip(m))), dec: (b) => cbor.decode(b) },
  { name: "Protobuf", enc: pbEncode, dec: pbDecode },
  { name: "VERNOT-N", enc: (m) => encodeVernotN(m), dec: (b) => decodeVernotN(b) },
];

const same = (a: any, m: VernotJ) => a.id === m.id && a.type === m.type && a.content === m.content &&
  jcs(a.metadata) === jcs(m.metadata) && a.timestamp === m.timestamp &&
  (a.confidence === null ? m.confidence === null : Math.abs(a.confidence - (m.confidence ?? NaN)) < 1e-4);

// Median of 5 timed runs after a warm up, in microseconds per op, to damp noise on shared machines.
async function time(fn: () => unknown, ms = 200): Promise<number> {
  for (let i = 0; i < 200; i++) await fn();
  const runs: number[] = [];
  for (let r = 0; r < 5; r++) {
    let n = 0; const t0 = performance.now();
    while (performance.now() - t0 < ms) { for (let i = 0; i < 10; i++) await fn(); n += 10; }
    runs.push(((performance.now() - t0) * 1000) / n);
  }
  return runs.sort((a, b) => a - b)[2];
}

async function main() {
  const msgs = await messages();
  const kp = await generateMLDSA44KeyPair();
  const to = "0".repeat(63) + "1";
  const out: any = { generated_at: new Date().toISOString(), node: process.version, signed_overhead_bytes: 32 + 32 + 2420, messages: [], formats: FORMATS.map((f) => f.name) };
  for (const { key, label, msg } of msgs) {
    const row: any = { key, label, sizes: {}, encode_us: {}, decode_us: {}, round_trip: {}, tokens_o200k: {} };
    for (const f of FORMATS) {
      const b = await f.enc(msg);
      row.sizes[f.name] = b.length;
      // Tokens only mean something for the text formats a model would read.
      if (/JSON|TOON|VERNOT-J/.test(f.name)) row.tokens_o200k[f.name] = o200k.encode(new TextDecoder().decode(b)).length;
      row.encode_us[f.name] = +(await time(() => f.enc(msg))).toFixed(2);
      if (f.dec) {
        row.decode_us[f.name] = +(await time(() => f.dec!(b))).toFixed(2);
        row.round_trip[f.name] = same(f.dec(b), msg);
      } else row.round_trip[f.name] = false;
    }
    const nq2 = await encodeVernotNQ2(msg, kp.secretKey, kp.publicKey, to);
    row.nq2_wire = nq2.length;
    if (key === "small") {
      const signed = nq2;
      out.mldsa44_us = {
        sign: Math.round(await time(() => encodeVernotNQ2(msg, kp.secretKey, kp.publicKey, to), 1000)),
        verify: Math.round(await time(() => decodeVernotNQ2(signed, kp.publicKey, { recipientKeyIds: [to] }), 1000)),
        note: "NQ v2 encode (sign) and decode (verify) of the small message, whole wire",
      };
    }
    out.messages.push(row);
    console.log(label, JSON.stringify(row.sizes), "NQ2", nq2.length);
  }
  writeFileSync(process.argv[2], JSON.stringify(out, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
