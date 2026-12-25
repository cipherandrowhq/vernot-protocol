// VERNOT performance suite. Primitives, the full encode/verify paths, and the
// pieces inside a BQE verify, so a tuning change shows where time went.
//   npm run harness:bench                         # writes harness/bench/results/latest.json
//   npm run harness:bench -- --compare <file>     # prints change vs an earlier run
import { Bench } from "tinybench";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import type { VernotJ } from "../../src/vernot/core";
import { encodeVernotN } from "../../src/vernot/encoderN";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../../src/vernot/encoderNQ";
import { encodeVernotBQE, generateBQERecipientKeyPair } from "../../src/vernot/encoderBQE";
import { ReplayGuard } from "../../src/vernot/replayGuard";
import { verifyVernot, StaticKeyResolver, type KeyRecord } from "../../src/vernot/verifier";

async function main() {
const here = join(process.cwd(), "harness/bench"); // npm run starts in the repo root, and the public repo is ESM (no __dirname)
const time = Number(process.env.BENCH_MS ?? 400);
const filter = process.env.BENCH_FILTER ? new RegExp(process.env.BENCH_FILTER) : null;

const msg = (content: string): VernotJ => ({ id: "req_0123456789ab", type: "deal_proposal", content,
  confidence: 0.9, metadata: { lane: "CHI-DAL" }, timestamp: new Date().toISOString(), signature: "" });
const sha = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));
const hexOf = (b: Uint8Array) => Buffer.from(b).toString("hex");

const k = await generateMLDSA44KeyPair();
const rcpt = generateBQERecipientKeyPair();
const rcptKid = hexOf(await sha(rcpt.publicKey));
const rec: KeyRecord = { key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-12-01T00:00:00Z", expires_at: null, revoked_at: null };
const resolver = new StaticKeyResolver([rec]);
const sizes = { "1KB": "x".repeat(1024), "16KB": "x".repeat(16384), "60KB": "x".repeat(60000) };
const msg32 = crypto.getRandomValues(new Uint8Array(32));
const dsaSig = ml_dsa44.sign(msg32, k.secretKey);
const kemKeys = ml_kem768.keygen();
const kemEnc = ml_kem768.encapsulate(kemKeys.publicKey);
const xwEnc = xwing.encapsulate(rcpt.publicKey);
const aesKey = await crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), "AES-GCM", false, ["encrypt"]);
const kb = new Uint8Array(1024);

// Pre-built wires; each verify gets a fresh guard so replay never rejects.
const nq2 = await encodeVernotNQ2(msg(sizes["1KB"]), k.secretKey, k.publicKey, rcptKid);
const bqe: Record<string, Uint8Array> = {};
for (const [n, c] of Object.entries(sizes)) bqe[n] = await encodeVernotBQE(msg(c), k.secretKey, k.publicKey, rcpt.publicKey);
const verifyOpts = () => ({ resolver, mode: "live" as const, replayGuard: new ReplayGuard(),
  recipientKeyIds: [rcptKid], recipientSecretKey: rcpt.secretKey });

const bench = new Bench({ time, warmupTime: 100 });
const add = (name: string, fn: () => unknown) => { if (!filter || filter.test(name)) bench.add(name, fn); };

add("prim: ML-DSA-44 keygen", () => ml_dsa44.keygen());
add("prim: ML-DSA-44 sign (32 B)", () => ml_dsa44.sign(msg32, k.secretKey));
add("prim: ML-DSA-44 verify (32 B)", () => ml_dsa44.verify(dsaSig, msg32, k.publicKey));
add("prim: ML-KEM-768 encaps", () => ml_kem768.encapsulate(kemKeys.publicKey));
add("prim: ML-KEM-768 decaps", () => ml_kem768.decapsulate(kemEnc.cipherText, kemKeys.secretKey));
add("prim: X-Wing keygen", () => xwing.keygen());
add("prim: X-Wing encaps", () => xwing.encapsulate(rcpt.publicKey));
add("prim: X-Wing decaps", () => xwing.decapsulate(xwEnc.cipherText, rcpt.secretKey));
add("prim: X-Wing getPublicKey(sk)", () => xwing.getPublicKey(rcpt.secretKey));
add("prim: SHA-256 (1 KB, WebCrypto)", () => sha(kb));
add("prim: AES-256-GCM encrypt (1 KB)", () => crypto.subtle.encrypt({ name: "AES-GCM", iv: new Uint8Array(12) }, aesKey, kb));

add("vernot: N encode (1 KB)", () => encodeVernotN(msg(sizes["1KB"])));
add("vernot: NQ2 sign (1 KB)", () => encodeVernotNQ2(msg(sizes["1KB"]), k.secretKey, k.publicKey, rcptKid));
add("vernot: NQ2 verify live (1 KB)", () => verifyVernot(nq2, verifyOpts()));
for (const n of Object.keys(sizes)) {
  add(`vernot: BQE 0x03 seal (${n})`, () => encodeVernotBQE(msg(sizes[n as keyof typeof sizes]), k.secretKey, k.publicKey, rcpt.publicKey));
  add(`vernot: BQE 0x03 verify+open live (${n})`, () => verifyVernot(bqe[n], verifyOpts()));
}

await bench.run();

const rows = bench.tasks.map((t) => ({
  name: t.name,
  opsPerSec: Math.round(t.result!.throughput?.mean ?? t.result!.hz),
  meanUs: +((t.result!.latency?.mean ?? t.result!.mean) * 1000).toFixed(1),
  p99Us: +((t.result!.latency?.p99 ?? t.result!.p99) * 1000).toFixed(1),
  samples: t.result!.latency?.samples?.length ?? t.result!.samples?.length,
}));
const sizesOut = { nq2: nq2.length, ...Object.fromEntries(Object.entries(bqe).map(([n, w]) => [`bqe_${n}`, w.length])) };

const cmpIdx = process.argv.indexOf("--compare");
const prev = cmpIdx > 0 ? JSON.parse(readFileSync(process.argv[cmpIdx + 1], "utf8")) : null;
console.log(`\nnode ${process.version}, ${time} ms per task\n`);
console.log("| task | mean µs | p99 µs | ops/s |" + (prev ? " vs prev |" : ""));
console.log("| --- | ---: | ---: | ---: |" + (prev ? " ---: |" : ""));
for (const r of rows) {
  const p = prev?.rows.find((x: any) => x.name === r.name);
  const d = p ? ` ${(((r.meanUs - p.meanUs) / p.meanUs) * 100).toFixed(0)}% |` : prev ? " n/a |" : "";
  console.log(`| ${r.name} | ${r.meanUs} | ${r.p99Us} | ${r.opsPerSec} |${d}`);
}
console.log(`\nwire sizes (bytes): ${JSON.stringify(sizesOut)}`);

mkdirSync(join(here, "results"), { recursive: true });
const out = process.env.BENCH_OUT ?? join(here, "results", "latest.json");
writeFileSync(out, JSON.stringify({ node: process.version, date: new Date().toISOString(), time, rows, sizes: sizesOut }, null, 2));
console.log(`wrote ${out}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
