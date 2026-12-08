// Run from the root of the VERNOT reference repo: npx tsx n-sizes.mts. Measures J, N and NQ2 sizes and checks N round-trips.
import { encodeVernotN, decodeVernotN } from "./src/vernot/encoderN";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "./src/vernot/encoderNQ";
import { isDeepStrictEqual } from "node:util";
import { gzipSync } from "node:zlib";

const k = await generateMLDSA44KeyPair(); const peer = await generateMLDSA44KeyPair();
const ts = "2026-12-04T06:00:00.000Z";
const words = (n: number) => Array.from({ length: n }, (_, i) => ["the","carrier","confirms","pickup","window","rate","lane","load","delivery","agent"][i % 10]).join(" ");
const cases = [
  { name: "Freight counter-offer (codebook fields)", msg: { id: "deal_4f2a9c1e7b03", type: "deal_counter", content: "Counter at $2.35/mi, NET-30.", confidence: 0.92,
      metadata: { deal_id: "D-88120", lane: "CHI-DAL", rate_per_mile: 2.35, payment_terms: "NET-30", equipment_type: "dry_van_53ft", fuel_surcharge: 0.42, detention_rate: 75 }, timestamp: ts } },
  { name: "Tool call (short JSON, no metadata)", msg: { id: "req_7d1e0b44a2c9", type: "tool_call", content: JSON.stringify({ name: "refund_order", arguments: { order: "A-1042", amount: 49 } }), confidence: null, metadata: {}, timestamp: ts } },
  { name: "Agent reply, ~1 KB of text", msg: { id: "resp_1b2c3d4e5f60", type: "agent_message", content: words(160), confidence: 0.8, metadata: {}, timestamp: ts } },
  { name: "Agent report, ~20 KB of text", msg: { id: "resp_a0b1c2d3e4f5", type: "agent_output", content: words(3000), confidence: 0.8, metadata: {}, timestamp: ts } },
];
const enc = new TextEncoder();
console.log("case | J bytes | N bytes | N vs J | NQ2 bytes | signed JSON est. | NQ2 vs signed JSON | lossless | J gzip");
for (const c of cases) {
  const m = { ...c.msg, signature: "" };
  const n = await encodeVernotN(m as any);
  const back = decodeVernotN(n);
  const j = enc.encode(JSON.stringify(back)).length;       // VERNOT-J as decoded, digest included
  const { signature: _s, ...b2 } = back as any; const { signature: _t, ...m2 } = m as any;
  const lossless = isDeepStrictEqual(b2, m2);
  const nq = await encodeVernotNQ2(m as any, k.secretKey, k.publicKey, peer.keyId);
  const signedJson = j + enc.encode(`,"sig":"${"A".repeat(3228)}","key_id":"${k.keyId}","to":"${peer.keyId}"`).length;
  const pct = (a: number, b: number) => `${Math.round((1 - a / b) * 100)}% smaller`;
  console.log(`${c.name} | ${j} | ${n.length} | ${pct(n.length, j)} | ${nq.length} | ${signedJson} | ${pct(nq.length, signedJson)} | ${lossless} | ${gzipSync(JSON.stringify(back)).length}`);
}
