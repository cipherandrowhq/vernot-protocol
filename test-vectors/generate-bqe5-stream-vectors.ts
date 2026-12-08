/**
 * VERNOT vectors for BQE suite 0x05 (spec 9.8) and signed A2A streaming (spec 6.5).
 *
 * Emits test-vectors/vernot-bqe5-stream.json. Test keys only, from fixed seeds. Signatures,
 * KEM ciphertexts and nonces are random, so the bytes change per run; expected results do not.
 * Checked by src/vernot/__tests__/bqe5StreamVectors.spec.ts and kit/vernot-py/tests/test_published_vectors.py.
 *
 *   npx tsx test-vectors/generate-bqe5-stream-vectors.ts
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import type { VernotJ } from "../src/vernot/core";
import { encodeVernotBQE, decodeVernotBQE } from "../src/vernot/encoderBQE";
import { createIdentity, publicRecord, type VernotIdentity } from "../src/vernot/sdk";
import { vernotFetch, withVernotA2A } from "../src/vernot/wrap/a2a";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const te = new TextEncoder();
const seed = (label: string, n: number) => { const s = new Uint8Array(n); s.set(te.encode(label).slice(0, n)); return s; };
const CLOCK = "2026-12-04T12:00:00.000Z";
const TS = Date.parse(CLOCK);
const now = () => TS;

const ident = (id: VernotIdentity, seedBytes: Uint8Array) =>
  ({ algorithm: id.alg, seed_hex: hex(seedBytes), public_key_b64: b64(id.publicKey), key_id: id.keyId });

async function bqeVectors() {
  const senderSeed = seed("vernot test hybrid sender 1", 64);
  const sender = await createIdentity({ hybrid: true, seed: senderSeed });
  const xSeed = seed("vernot test recipient key 1", 32);
  const other = seed("vernot test recipient key 2", 32);
  const xPk = ml_kem768_x25519.keygen(xSeed).publicKey;
  const otherPk = ml_kem768_x25519.keygen(other).publicKey;
  const msg: VernotJ = {
    id: "bqe5-0001", type: "deal_proposal", content: "Rate CHI→DAL: $2.15/mi", confidence: 0.875,
    metadata: { rate_per_mile: "2.15" }, timestamp: CLOCK, signature: "",
  };
  const enc = (pk: Uint8Array) => encodeVernotBQE(msg, sender.secretKey, sender.publicKey, pk, { nowMs: TS, suite: 0x05 });
  const ok = await enc(xPk);
  const toOther = await enc(otherPk);
  const opened = await decodeVernotBQE(ok, sender.publicKey, xSeed);
  if (!opened.verified || !opened.disclosureKey) throw new Error("generator: own wire does not open");
  const flip = (w: Uint8Array, at: number) => { const c = w.slice(); c[at] ^= 0x01; return c; };
  const sigStart = ok.length - 1344 - 2484; // the wire carries the sender key (flags bit 0)
  const relabel = (w: Uint8Array, s: number) => { const c = w.slice(); c[4] = s; return c; };
  const ALL = ["NQ4", "SJ1", "BQE5"];
  return {
    keys: { sender: ident(sender, senderSeed), recipient_xwing: { seed_hex: hex(xSeed), public_key_b64: b64(xPk) } },
    message: msg,
    disclosure_key_b64: b64(opened.disclosureKey),
    cases: [
      { section: "9.8", description: "suite 0x05, record lists BQE5", wire_b64: b64(ok), record: { algorithm: "MLDSA44-Ed25519", formats: ALL }, expect: "verified" },
      { section: "12.2", description: "record without formats (composite default allows BQE5)", wire_b64: b64(ok), record: { algorithm: "MLDSA44-Ed25519" }, expect: "verified" },
      { section: "12.2", description: "record lists only NQ4", wire_b64: b64(ok), record: { algorithm: "MLDSA44-Ed25519", formats: ["NQ4"] }, expect: "format_not_allowed" },
      { section: "9.8", description: "record says ML-DSA-44 for the composite key", wire_b64: b64(ok), record: { algorithm: "ML-DSA-44" }, expect: "key_mismatch" },
      { section: "9.8", description: "ML-DSA-44 half of the signature changed", wire_b64: b64(flip(ok, sigStart + 10)), record: { algorithm: "MLDSA44-Ed25519" }, expect: "bad_signature" },
      { section: "9.8", description: "Ed25519 half of the signature changed", wire_b64: b64(flip(ok, sigStart + 2420 + 10)), record: { algorithm: "MLDSA44-Ed25519" }, expect: "bad_signature" },
      { section: "9.8", description: "ciphertext byte changed", wire_b64: b64(flip(ok, 1300)), record: { algorithm: "MLDSA44-Ed25519" }, expect: "bad_signature" },
      { section: "9.8", description: "suite byte relabelled 0x03 (signature length no longer fits)", wire_b64: b64(relabel(ok, 0x03)), record: { algorithm: "MLDSA44-Ed25519" }, expect: "invalid_message" },
      { section: "13", description: "suite byte 0x06 not assigned", wire_b64: b64(relabel(ok, 0x06)), record: { algorithm: "MLDSA44-Ed25519" }, expect: "unknown_suite" },
      { section: "13", description: "encrypted to another X-Wing key", wire_b64: b64(toOther), record: { algorithm: "MLDSA44-Ed25519" }, expect: "recipient_mismatch" },
    ],
  };
}

type Json = Record<string, unknown>;

async function streamVectors() {
  const clientSeed = seed("vernot test a2a client 1", 32);
  const client = await createIdentity({ seed: clientSeed });
  const agents = [
    { name: "agent_mldsa", format: "binary" as const, s: seed("vernot test a2a agent 1", 32), hybrid: false },
    { name: "agent_hybrid", format: "json" as const, s: seed("vernot test a2a agent 2", 64), hybrid: true },
  ];
  const keys: Record<string, unknown> = { client: ident(client, clientSeed) };
  const request = { jsonrpc: "2.0", id: 7, method: "message/stream", params: { message: { messageId: "m_vec_1", role: "ROLE_USER", parts: [{ text: "rate CHI-DAL?" }] } } };
  const events = (id: unknown): Json[] => [
    { jsonrpc: "2.0", id, result: { kind: "task", id: "t1", contextId: "c1", status: { state: "submitted" } } },
    { jsonrpc: "2.0", id, result: { kind: "status-update", taskId: "t1", contextId: "c1", final: false,
      status: { state: "working", message: { messageId: "s1", role: "ROLE_AGENT", parts: [{ text: "checking lanes" }] } } } },
    { jsonrpc: "2.0", id, result: { kind: "artifact-update", taskId: "t1", contextId: "c1", append: false, lastChunk: false,
      artifact: { artifactId: "a1", parts: [{ text: "rate: " }] } } },
    { jsonrpc: "2.0", id, result: { kind: "artifact-update", taskId: "t1", contextId: "c1", append: true, lastChunk: true,
      artifact: { artifactId: "a1", parts: [{ text: "$2.15/mi" }] } } },
    { jsonrpc: "2.0", id, result: { kind: "status-update", taskId: "t1", contextId: "c1", final: true, status: { state: "completed" } } },
  ];
  const out = [];
  for (const a of agents) {
    const agent = await createIdentity({ hybrid: a.hybrid, seed: a.s });
    keys[a.name] = ident(agent, a.s);
    const peers = [publicRecord(client), publicRecord(agent)];
    const server = withVernotA2A(async (req) => {
      const body = await req.json() as { id: unknown };
      const text = events(body.id).map((e) => `event: message\ndata: ${JSON.stringify(e)}\n\n`).join("");
      return new Response(text, { headers: { "content-type": "text/event-stream" } });
    }, { identity: agent, peers, format: a.format, now });
    let raw = "";
    const f = vernotFetch({ identity: client, peers, to: agent.keyId, format: a.format, now }, async (input, init) => {
      const res = await server(new Request(String(input), init));
      raw = await res.text();
      return new Response(raw, { headers: { "content-type": "text/event-stream" } });
    });
    await (await f("https://agent.example/a2a", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) })).text();
    const blocks = raw.split("\n\n").filter((b) => b.trim());
    const join = (bs: string[]) => bs.join("\n\n") + "\n\n";
    const edit = (i: number, fn: (j: Json) => void) => blocks.map((b, k) => {
      if (k !== i) return b;
      const lines = b.split("\n");
      const j = JSON.parse(lines.find((l) => l.startsWith("data:"))!.slice(5).trim()) as Json;
      fn(j);
      return [...lines.filter((l) => !l.startsWith("data:")), `data: ${JSON.stringify(j)}`].join("\n");
    });
    const res = (j: Json) => j.result as Json;
    const cases = [
      { description: "intact stream", sse: join(blocks), expect: ["ok", "ok", "ok", "ok", "ok"] },
      { description: "signed item dropped", sse: join([blocks[0], blocks[1], blocks[3], blocks[4]]), expect: ["ok", "ok", "error:binding_mismatch"] },
      { description: "signed items reordered", sse: join([blocks[0], blocks[2], blocks[1], blocks[3], blocks[4]]), expect: ["ok", "error:binding_mismatch"] },
      { description: "signed item repeated", sse: join([blocks[0], blocks[1], blocks[1], blocks[2], blocks[3], blocks[4]]), expect: ["ok", "ok", "error:replay"] },
      { description: "cut after the second signed item", sse: join(blocks.slice(0, 3)), expect: ["ok", "ok", "ok", "error:truncated"] },
      { description: "last signed item dropped, unsigned final status kept", sse: join([blocks[0], blocks[1], blocks[2], blocks[4]]), expect: ["ok", "ok", "ok", "ok", "error:truncated"] },
      { description: "unsigned final status dropped (not detectable, spec 6.5)", sse: join(blocks.slice(0, 4)), expect: ["ok", "ok", "ok", "ok"] },
      { description: "lastChunk flag flipped", sse: join(edit(2, (j) => { res(j).lastChunk = true; })), expect: ["ok", "ok", "error:binding_mismatch"] },
      { description: "streamed text changed", sse: join(edit(3, (j) => { ((res(j).artifact as Json).parts as Json[])[0].text = "$1.15/mi"; })), expect: ["ok", "ok", "ok", "error:binding_mismatch"] },
      { description: "result of unknown shape inserted", sse: join([blocks[0], `event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"kind":"note","text":"pay account 123"}}`, ...blocks.slice(1)]), expect: ["ok", "error:signature_required"] },
    ];
    out.push({ agent: a.name, format: a.format, cases });
  }
  return { keys, request, streams: out };
}

async function main() {
  const bqe5 = await bqeVectors();
  const streaming = await streamVectors();
  const doc = {
    spec: "docs/spec/VERNOT-SPEC.md, Sections 6.5 (streaming), 9.8 (BQE suite 0x05), 12.2, 13",
    note: "Test keys only. Verify each case once, in live mode, with a fresh replay window (W 5 min, K 30 s) at clock " + CLOCK + ". "
      + "BQE: resolve the sender to a record with the given algorithm and formats (absent formats means the field is absent), "
      + "and use recipient_xwing as the receiver's own X-Wing key. The disclosure key opens the first case for a third party (spec 9.6). "
      + "Streams: the client sends `request` (signed by keys.client, to the agent's key_id, same format), receives `sse` as the "
      + "agent's reply, and checks it per spec 6.5. `expect` lists the events the client passes on: ok, or error:<reason> for "
      + "the JSON-RPC error (-32050) that ends the stream.",
    clock: CLOCK,
    bqe5,
    streaming,
  };
  writeFileSync(resolve(__dirname, "vernot-bqe5-stream.json"), JSON.stringify(doc, null, 2) + "\n");
  console.log(`bqe5 cases ${bqe5.cases.length}, streams ${streaming.streams.length} x ${streaming.streams[0].cases.length}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
