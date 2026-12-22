// Regenerates the conformance vectors from the reference implementation, then writes suite.json
// (file hashes, case counts, and the error codes from spec Section 14).
//   npx tsx conformance/generate.mts           # write conformance/vectors/*.json and suite.json
//   npx tsx conformance/generate.mts --check   # only check suite.json matches the files and the spec
// Signatures are hedged (random), so a rerun changes the signature bytes but never the expected results.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { createIdentity, vernot, publicRecord, type VernotIdentity } from "../src/vernot/sdk";
import type { VernotJ } from "../src/vernot/core";
import { fromEnvelope, type VernotEnvelope } from "../src/vernot/mcpEnvelope";
import { MerkleTree, MemoryNodeStore, leafHash } from "../src/vernot/receipts/merkle";
import { signCheckpoint } from "../src/vernot/receipts/checkpoint";
import { formatReceiptHeader } from "../src/vernot/receipts/receiptHeader";
import { Trail, type TrailRecord } from "../src/vernot/trail";
import { issueGrant, type Caveat, type DelegationGrant } from "../src/vernot/delegation";
import { acceptanceMessage, ACCEPT_META_KEY } from "../src/vernot/acceptance";
import { actionTarget, signApproval } from "../src/vernot/approval";
import { jcs } from "../src/vernot/jcs";
import { handle, toB64, type KeyInput } from "./adapters/ts.mts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const CHECK = process.argv.includes("--check");
/** --only=op1,op2: regenerate only these files and keep the others as they are on disk. */
const ONLY = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");

interface Case { id: string; description: string; spec: string; input: unknown; expect: unknown }
interface VectorFile { op: string; area: string; level: "required" | "recommended"; note: string; cases: Case[] }

/** Error codes from the spec's Section 14 table: the only codes a negative case may expect. */
export function specErrorCodes(): string[] {
  const spec = readFileSync(join(root, "docs/spec/VERNOT-SPEC.md"), "utf8");
  const start = spec.indexOf("\n## 14. Error codes");
  // The main table only: 14.1 (caller binding) and 14.2 (receipt verdicts) are separate result sets.
  const sub = spec.indexOf("\n### 14.1", start), next = spec.indexOf("\n## 15.", start);
  const end = sub > 0 && sub < next ? sub : next;
  if (start < 0 || end < 0) throw new Error("spec Section 14 not found");
  return [...spec.slice(start, end).matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]);
}

function protocolVersion(): string {
  for (const p of ["npm/package.json", "release/vernot-open/template/npm/package.json"]) {
    if (existsSync(join(root, p))) return JSON.parse(readFileSync(join(root, p), "utf8")).version;
  }
  throw new Error("npm/package.json not found");
}

const keyInput = (id: VernotIdentity, extra: Partial<KeyInput> = {}): KeyInput => ({
  key_id: id.keyId, public_key_b64: toB64(id.publicKey), algorithm: id.alg,
  registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null, ...extra,
});
const seed = (n: number) => new Uint8Array(32).fill(n);
const T0 = "2026-12-10T12:00:00.000Z";
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();
const msg = (id: string, content: string): VernotJ => ({ id, type: "task_request", content, confidence: null, metadata: {}, timestamp: T0, signature: "" });
const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
/** Copy of an envelope's wire with one byte changed, still wrapped as an envelope. */
function tamperEnv(env: VernotEnvelope, fromEnd: number, xor = 0x01): VernotEnvelope {
  const w = fromEnvelope(env).slice();
  w[w.length - fromEnd] ^= xor;
  return { ...env, wire: b64url(w) };
}

async function verifyCases(): Promise<VectorFile> {
  const alice = await createIdentity({ seed: seed(0x11) });
  const bob = await createIdentity({ seed: seed(0x22) });
  const mallory = await createIdentity({ seed: seed(0x33) });
  const xw = ml_kem768_x25519.keygen(seed(0x44));
  const xwKid = createHash("sha256").update(xw.publicKey).digest("hex");
  const xw2 = ml_kem768_x25519.keygen(seed(0x45));
  const xw2Kid = createHash("sha256").update(xw2.publicKey).digest("hex");
  const peers = [publicRecord(alice), publicRecord(bob)];
  const now = () => Date.parse(T0);
  const bin = vernot({ identity: alice, peers, now });
  const json = vernot({ identity: alice, peers, format: "json", now });

  const nq2 = await bin.sign(msg("msg_nq2_0001", "Ship order 42 today."), bob.keyId) as VernotEnvelope;
  const sj1 = await json.sign(msg("msg_sj1_0001", "Ship order 43 today."), bob.keyId) as Record<string, any>;
  const bqe = await bin.encrypt(msg("msg_bqe_0001", "Wire 1,200 EUR to account 7."), xw.publicKey);
  const toMallory = await bin.sign(msg("msg_nq2_0002", "For someone else."), mallory.keyId) as VernotEnvelope;

  const keys = [keyInput(alice)];
  const V = (over: Record<string, unknown> = {}) => ({
    now: at(1_000), window_ms: 300_000, skew_ms: 30_000, recipient_key_ids: [bob.keyId], ...over,
  });
  const ok = (id: string, content: string, format: string) => [{ verified: true, format, message: { id, type: "task_request", content } }];
  const no = (error: string) => [{ verified: false, error }];
  const nqWire = fromEnvelope(nq2);
  const cases: Case[] = [
    { id: "nq2-valid", description: "A valid NQ version 2 message to this verifier", spec: "8.3, 13",
      input: { envelope: nq2, keys, verifier: V() }, expect: ok("msg_nq2_0001", "Ship order 42 today.", "NQ2") },
    { id: "sj1-valid", description: "A valid SJ1 envelope to this verifier", spec: "6.6, 13",
      input: { envelope: sj1, keys, verifier: V() }, expect: ok("msg_sj1_0001", "Ship order 43 today.", "SJ1") },
    { id: "bqe3-valid", description: "A valid BQE suite 0x03 message, decrypted with the X-Wing seed", spec: "9, 13",
      input: { envelope: bqe, keys, verifier: V({ recipient_key_ids: [bob.keyId, xwKid], xwing_secret_key_b64: toB64(xw.secretKey) }) },
      expect: ok("msg_bqe_0001", "Wire 1,200 EUR to account 7.", "BQE") },
    { id: "nq2-replay", description: "The same NQ2 message delivered twice", spec: "11.2",
      input: { envelope: nq2, keys, verifier: V({ deliveries: 2 }) }, expect: [...ok("msg_nq2_0001", "Ship order 42 today.", "NQ2"), ...no("replay")] },
    { id: "sj1-replay", description: "The same SJ1 envelope delivered twice", spec: "11.2",
      input: { envelope: sj1, keys, verifier: V({ deliveries: 2 }) }, expect: [...ok("msg_sj1_0001", "Ship order 43 today.", "SJ1"), ...no("replay")] },
    { id: "nq2-key-unknown", description: "The signer's key is not in the registry", spec: "12, 14",
      input: { envelope: nq2, keys: [keyInput(bob)], verifier: V() }, expect: no("key_unknown") },
    { id: "nq2-key-revoked", description: "The signer's key was revoked before the message", spec: "12.4",
      input: { envelope: nq2, keys: [keyInput(alice, { revoked_at: "2026-06-01T00:00:00.000Z" })], verifier: V() }, expect: no("key_revoked") },
    { id: "nq2-key-expired", description: "The signer's key expired before the message", spec: "12.3",
      input: { envelope: nq2, keys: [keyInput(alice, { expires_at: "2026-06-01T00:00:00.000Z" })], verifier: V() }, expect: no("key_expired") },
    { id: "nq2-key-mismatch", description: "The record's public key does not hash to its key_id", spec: "8.2, 12",
      input: { envelope: nq2, keys: [{ ...keyInput(alice), public_key_b64: toB64(mallory.publicKey) }], verifier: V() }, expect: no("key_mismatch") },
    { id: "nq2-recipient-mismatch", description: "Addressed to another key", spec: "8.3",
      input: { envelope: toMallory, keys, verifier: V() }, expect: no("recipient_mismatch") },
    { id: "sj1-recipient-mismatch", description: "SJ1 addressed to another key", spec: "6.6",
      input: { envelope: sj1, keys, verifier: V({ recipient_key_ids: [mallory.keyId] }) }, expect: no("recipient_mismatch") },
    { id: "nq2-stale", description: "Received after the window closed", spec: "11.2",
      input: { envelope: nq2, keys, verifier: V({ now: at(301_000) }) }, expect: no("stale") },
    { id: "nq2-future", description: "Signed time ahead of the clock by more than the skew", spec: "11.2",
      input: { envelope: nq2, keys, verifier: V({ now: at(-31_000) }) }, expect: no("future") },
    { id: "nq2-bad-signature", description: "Last signature byte changed", spec: "8.2, 13",
      input: { envelope: tamperEnv(nq2, 1), keys, verifier: V() }, expect: no("bad_signature") },
    { id: "sj1-bad-signature", description: "SJ1 content changed after signing", spec: "6.6",
      input: { envelope: { ...sj1, message: { ...sj1.message, content: "Ship order 44 today." } }, keys, verifier: V() }, expect: no("bad_signature") },
    { id: "sj1-extra-member", description: "SJ1 message with a member the spec does not define", spec: "6.6",
      input: { envelope: { ...sj1, message: { ...sj1.message, extra: 1 } }, keys, verifier: V() }, expect: no("invalid_message") },
    { id: "sj1-format-not-allowed", description: "The key's record lists formats, and SJ1 is not one of them", spec: "12.2",
      input: { envelope: sj1, keys: [keyInput(alice, { formats: ["NQ2"] })], verifier: V() }, expect: no("format_not_allowed") },
    { id: "wire-unknown-version", description: "First byte is not a known version", spec: "5, 13",
      input: { wire_b64: toB64(Uint8Array.of(0x7f, ...nqWire.slice(1))), keys, verifier: V() }, expect: no("unknown_version") },
    { id: "wire-truncated", description: "An NQ2 wire cut to its first 40 bytes", spec: "8.1",
      input: { wire_b64: toB64(nqWire.slice(0, 40)), keys, verifier: V() }, expect: no("truncated") },
    { id: "bqe3-wrong-recipient", description: "BQE to an X-Wing key this verifier does not hold", spec: "9.4",
      input: { envelope: bqe, keys, verifier: V({ recipient_key_ids: [bob.keyId, xw2Kid], xwing_secret_key_b64: toB64(xw2.secretKey) }) }, expect: no("recipient_mismatch") },
  ];
  return { op: "verify", area: "verify", level: "required", note:
    "Live mode (spec 13). Each case starts with an empty replay store. verifier.now is the clock; deliveries (default 1) is how many times the same input is verified, and expect lists one result per delivery. Keys are registry records (spec 12.2). error is a code from spec Section 14.", cases };
}

function merkleCases(): VectorFile[] {
  const tree = new MerkleTree(new MemoryNodeStore());
  const leaves: Uint8Array[] = [];
  for (let i = 0; i < 13; i++) { const h = leafHash(new TextEncoder().encode(`vernot conformance leaf ${i}`)); leaves.push(h); tree.appendLeafHash(h); }
  const flip = (b: Uint8Array) => { const o = b.slice(); o[0] ^= 1; return o; };
  const inc: Case[] = [];
  for (const [n, i] of [[1, 0], [2, 1], [7, 0], [7, 6], [8, 3], [13, 12], [13, 5]] as const) {
    const proof = tree.inclusionProof(i, n), r = tree.root(n);
    const input = { leaf_hash_b64: toB64(leaves[i]), index: i, tree_size: n, proof_b64: proof.map(toB64), root_b64: toB64(r) };
    inc.push({ id: `inclusion-${n}-${i}`, description: `Leaf ${i} in a tree of ${n}`, spec: "10.4", input, expect: { valid: true } });
    inc.push({ id: `inclusion-${n}-${i}-wrong-root`, description: "Same proof, root changed", spec: "10.4", input: { ...input, root_b64: toB64(flip(r)) }, expect: { valid: false } });
    if (proof.length) inc.push({ id: `inclusion-${n}-${i}-short-proof`, description: "Last proof element dropped", spec: "10.4", input: { ...input, proof_b64: input.proof_b64.slice(0, -1) }, expect: { valid: false } });
  }
  inc.push({ id: "inclusion-index-out-of-range", description: "Index equal to tree size", spec: "10.4",
    input: { leaf_hash_b64: toB64(leaves[0]), index: 7, tree_size: 7, proof_b64: [], root_b64: toB64(tree.root(7)) }, expect: { valid: false } });
  const con: Case[] = [];
  for (const [m, n] of [[1, 2], [3, 7], [4, 8], [6, 13], [7, 7], [12, 13]] as const) {
    const input = { first: m, second: n, first_root_b64: toB64(tree.root(m)), second_root_b64: toB64(tree.root(n)), proof_b64: tree.consistencyProof(m, n).map(toB64) };
    con.push({ id: `consistency-${m}-${n}`, description: `Tree of ${m} extended to ${n}`, spec: "10.4", input, expect: { valid: true } });
    con.push({ id: `consistency-${m}-${n}-old-root-changed`, description: "Old root changed", spec: "10.4", input: { ...input, first_root_b64: toB64(flip(tree.root(m))) }, expect: { valid: false } });
  }
  con.push({ id: "consistency-shrink", description: "Second tree smaller than the first", spec: "10.4",
    input: { first: 8, second: 7, first_root_b64: toB64(tree.root(8)), second_root_b64: toB64(tree.root(7)), proof_b64: [] }, expect: { valid: false } });
  const note = "RFC 9162 Sections 2.1.3.2 and 2.1.4.2 with SHA-256, leaf prefix 0x00 and node prefix 0x01. Hashes are base64.";
  return [
    { op: "merkle.inclusion", area: "receipts", level: "required", note, cases: inc },
    { op: "merkle.consistency", area: "receipts", level: "required", note, cases: con },
  ];
}

function checkpointCases(): VectorFile {
  const k = ml_dsa44.keygen(seed(0x55)), other = ml_dsa44.keygen(seed(0x66));
  const cp = { origin: "log.vernot.example/conformance", size: 13, root: new Uint8Array(32).fill(0xab), time: "2026-12-10T12:00:00.000Z" };
  const note = signCheckpoint(cp, k.secretKey, k.publicKey);
  const good = { origin: cp.origin, size: cp.size, root_b64: toB64(cp.root), time: cp.time };
  const input = { note, log_public_key_b64: toB64(k.publicKey), origin: cp.origin };
  const lines = note.split("\n");
  return { op: "checkpoint.verify", area: "receipts", level: "required",
    note: "C2SP signed note; ML-DSA-44 signature with context \"vernot-checkpoint-v1\" over the body; key hash is the first 4 bytes of SHA-256 of the log key (spec 10.4).",
    cases: [
      { id: "checkpoint-valid", description: "A signed checkpoint", spec: "10.4", input, expect: { valid: true, checkpoint: good } },
      { id: "checkpoint-other-key", description: "Checked against another log key", spec: "10.4", input: { ...input, log_public_key_b64: toB64(other.publicKey) }, expect: { valid: false } },
      { id: "checkpoint-other-origin", description: "Checked for another origin", spec: "10.4", input: { ...input, origin: "log.other.example" }, expect: { valid: false } },
      { id: "checkpoint-size-changed", description: "Tree size line changed after signing", spec: "10.4", input: { ...input, note: [lines[0], "14", ...lines.slice(2)].join("\n") }, expect: { valid: false } },
      { id: "checkpoint-root-changed", description: "Root line changed after signing", spec: "10.4", input: { ...input, note: [lines[0], lines[1], toB64(new Uint8Array(32).fill(0xac)), ...lines.slice(3)].join("\n") }, expect: { valid: false } },
      { id: "checkpoint-no-signature", description: "Body with no signature line", spec: "10.4", input: { ...input, note: lines.slice(0, 5).join("\n") + "\n" }, expect: { valid: false } },
    ] };
}

function headerCases(): VectorFile {
  const h = (c: string) => c.repeat(64);
  const p1 = { message_sha256: h("a"), log_id: h("b"), log_index: 0 };
  const p2 = { message_sha256: h("c"), log_id: h("b"), log_index: 999_999_999_999_999, blind: true as const };
  const ok = (id: string, description: string, value: string, items: unknown[]): Case => ({ id, description, spec: "10.4.2", input: { value }, expect: { valid: true, items } });
  const bad = (id: string, description: string, value: string): Case => ({ id, description, spec: "10.4.2", input: { value }, expect: { valid: false } });
  return { op: "receipt_header.parse", area: "receipts", level: "recommended",
    note: "The Vernot-Receipt HTTP header: an RFC 9651 List of Strings with log and index parameters and an optional blind flag. At most 16 items and 4096 bytes.",
    cases: [
      ok("header-one", "One pointer", formatReceiptHeader([p1]), [p1]),
      ok("header-two-blind", "Two pointers, the second blind", formatReceiptHeader([p1, p2]), [p1, p2]),
      ok("header-unknown-param", "An unknown parameter is ignored", `"${h("a")}";log="${h("b")}";index=0;note=x`, [p1]),
      ok("header-ows", "Spaces and tabs around items", ` \t"${h("a")}";log="${h("b")}";index=0 ,\t"${h("a")}";log="${h("b")}";index=0 `, [p1, p1]),
      bad("header-uppercase-hex", "Upper case hex", `"${h("A")}";log="${h("b")}";index=0`),
      bad("header-no-index", "No index parameter", `"${h("a")}";log="${h("b")}"`),
      bad("header-negative-index", "Negative index", `"${h("a")}";log="${h("b")}";index=-1`),
      bad("header-blind-string", "blind given a string value", `"${h("a")}";log="${h("b")}";index=0;blind="yes"`),
      bad("header-trailing-comma", "Trailing comma", `${formatReceiptHeader([p1])},`),
      bad("header-17-items", "More than 16 items", Array(17).fill(formatReceiptHeader([p1])).join(", ")),
      bad("header-inner-list", "An inner list", `("${h("a")}");log="${h("b")}";index=0`),
      bad("header-empty", "Empty value", ""),
    ] };
}

async function trailCases(): Promise<VectorFile> {
  const agent = await createIdentity({ seed: seed(0x77) });
  const keys = [keyInput(agent)];
  const t = new Trail({ identity: agent, peers: [publicRecord(agent)] });
  await t.call("c1", "lookup", { order: 42 });
  await t.result("c1", { status: "packed" });
  await t.handoff("triage", "shipping");
  await t.output({ answer: "Order 42 ships today." });
  await t.seal();
  await t.flush();
  const rs: TrailRecord[] = JSON.parse(JSON.stringify(t.records));
  const clone = () => JSON.parse(JSON.stringify(rs)) as TrailRecord[];
  const renumber = (r: TrailRecord[]) => { r.forEach((x, i) => (x.seq = i)); return r; };
  const head = rs[rs.length - 1].wire_sha256;
  const c = (id: string, description: string, records: TrailRecord[], expect: unknown, extra: Record<string, unknown> = {}): Case =>
    ({ id, description, spec: "trail (SDK, see README)", input: { records, keys, require_sealed: true, ...extra }, expect });
  const swapped = clone(); [swapped[1], swapped[2]] = [swapped[2], swapped[1]];
  const edited = clone(); edited[0].signed_at = "2020-01-01T00:00:00.000Z";
  return { op: "trail.verify", area: "trails", level: "recommended",
    note: "A signed, hash chained agent trail (JSONL records). Keys are judged at the verifier's current time; none of these keys expire. Only ok, sealed and records are compared: problem text is implementation specific.",
    cases: [
      c("trail-sealed", "A sealed trail of five records", rs, { ok: true, sealed: true, records: 5 }),
      c("trail-dropped", "Second record dropped, renumbered", renumber(clone().filter((_, i) => i !== 1)), { ok: false, sealed: false, records: 4 }),
      c("trail-swapped", "Two records swapped, renumbered", renumber(swapped), { ok: false, sealed: false, records: 5 }),
      c("trail-edited", "signed_at changed on the first record", edited, { ok: false, sealed: false, records: 5 }),
      c("trail-cut", "Closing record cut off", clone().slice(0, 4), { ok: false, sealed: false, records: 4 }),
      c("trail-cut-not-required", "Closing record cut off, seal not required", clone().slice(0, 4), { ok: true, sealed: false, records: 4 }, { require_sealed: false }),
      c("trail-head", "Closing record cut off, caught by the head given earlier", clone().slice(0, 4), { ok: false, sealed: false, records: 4 }, { require_sealed: false, head }),
    ] };
}

async function delegationCases(): Promise<VectorFile> {
  const alice = await createIdentity({ seed: seed(0x51) });   // a person at Acme: the root
  const bot = await createIdentity({ seed: seed(0x52) });     // Acme's agent
  const sub = await createIdentity({ seed: seed(0x53) });     // a sub-agent
  const vendor = await createIdentity({ seed: seed(0x54) });  // VendorCorp's gateway
  const other = await createIdentity({ seed: seed(0x55) });   // a competitor
  const keys = [alice, bot, sub, vendor, other].map((k) => keyInput(k));
  const now = () => Date.parse(T0);
  const grant = (issuer: VernotIdentity, subject: VernotIdentity, scope: string[], caveats: Caveat[] = [], parent?: DelegationGrant, ttlMs = 900_000) =>
    issueGrant(issuer, { subject: subject.keyId, scope, caveats, parent, ttlMs, principal: issuer === alice ? "did:web:acme.example:users:alice" : undefined, now });
  const po = (amount: number, recipient = vendor.keyId) => ({ action: "a2a:purchase_order", args: { amount, currency: "USD" }, recipient });
  const toVendor: Caveat = { type: "to", key_ids: [vendor.keyId] };
  const capped = await grant(alice, bot, ["a2a:purchase_order"], [{ type: "max", field: "/amount", value: 5000 }, toVendor]);
  const once = await grant(alice, bot, ["a2a:purchase_order"], [{ type: "once" }, toVendor]);
  const budget = await grant(alice, bot, ["a2a:purchase_order"], [{ type: "budget", field: "/amount", value: 5000 }, toVendor]);
  const live = await grant(alice, bot, ["a2a:purchase_order"], [{ type: "live_status" }]);
  const parent = await grant(alice, bot, ["a2a:*"], [{ type: "budget", field: "/amount", value: 1000 }]);
  const child = await grant(bot, sub, ["a2a:purchase_order"], [], parent);
  const c = (id: string, description: string, spec: string, chain: DelegationGrant[], signer: VernotIdentity, actions: unknown[], expect: unknown[], extra: Record<string, unknown> = {}): Case =>
    ({ id, description, spec, input: { keys, trusted_roots: [alice.keyId], chain, signer_key_id: signer.keyId, at: at(60_000), actions, ...extra }, expect });
  const OK = { ok: true };
  const no = (error: string) => ({ ok: false, error });
  return { op: "delegation.verify", area: "delegation", level: "recommended",
    note: "A grant chain (spec 12.8) checked for each action in order, with one ledger for the whole case when `ledger` is true, and a grant status source that knows exactly `revoked_grants` when that member is present. Only ok and the error code are compared.",
    cases: [
      c("grant-valid", "A person lets an agent send purchase orders up to $5,000 to one vendor", "12.8", [capped], bot, [po(4800)], [OK]),
      c("grant-over-max", "An order above the max caveat", "12.8", [capped], bot, [po(5000.01)], [no("delegation_caveat")]),
      c("grant-wrong-audience", "The chain is replayed to another company's key", "12.8", [capped], bot, [po(10, other.keyId)], [no("delegation_caveat")]),
      c("grant-expired", "Checked after the grant ended", "12.8", [capped], bot, [po(10)], [no("delegation_expired")], { at: at(900_000) }),
      c("grant-scope", "An action outside the scope", "12.8", [capped], bot, [{ ...po(10), action: "a2a:deal_accept" }], [no("delegation_scope")]),
      c("grant-wrong-signer", "The chain is used by a key it was not issued to", "12.8", [capped], sub, [po(10)], [no("delegation_invalid")]),
      c("grant-untrusted-root", "The receiver does not trust the first issuer", "12.8", [capped], bot, [po(10)], [no("delegation_untrusted")], { trusted_roots: [vendor.keyId] }),
      c("grant-edited", "The max caveat raised after signing", "12.8", [{ ...capped, caveats: [{ type: "max", field: "/amount", value: 50000 }, toVendor] }], bot, [po(10)], [no("delegation_signature")]),
      c("revoked", "The issuer revoked the grant", "12.8.1", [capped], bot, [po(10)], [no("delegation_revoked")], { revoked_grants: [[alice.keyId, capped.id]] }),
      c("revoked-other-issuer", "A revocation of the same grant id by another key does not count", "12.8.1", [capped], bot, [po(10)], [OK], { revoked_grants: [[vendor.keyId, capped.id]] }),
      c("revoked-parent", "The first grant of a chain is revoked: the sub-agent is refused", "12.8.1", [parent, child], sub, [po(10)], [no("delegation_revoked")], { revoked_grants: [[alice.keyId, parent.id]], ledger: true }),
      c("live-status-no-source", "A live_status grant checked without a status source", "12.8.1", [live], bot, [po(10)], [no("delegation_caveat_unknown")]),
      c("live-status-active", "A live_status grant checked with a status source", "12.8.1", [live], bot, [po(10)], [OK], { revoked_grants: [] }),
      c("once-no-ledger", "A once grant checked without a ledger", "12.8.2", [once], bot, [po(10)], [no("delegation_caveat_unknown")]),
      c("once", "A once grant used twice", "12.8.2", [once], bot, [po(10), po(10)], [OK, no("delegation_exhausted")], { ledger: true }),
      c("once-refused-first", "A refused use of a once grant spends nothing", "12.8.2", [once], bot, [po(10, other.keyId), po(10)], [no("delegation_caveat"), OK], { ledger: true }),
      c("budget", "Orders of $4,900, $100 and $0.01 against a $5,000 budget", "12.8.2", [budget], bot, [po(4900), po(4900), po(100), po(0.01)], [OK, no("delegation_exhausted"), OK, no("delegation_exhausted")], { ledger: true }),
      c("budget-negative", "A negative amount does not refill a budget", "12.8.2", [budget], bot, [po(-100)], [no("delegation_caveat")], { ledger: true }),
      c("budget-chain", "A sub-agent spends from the budget its parent grant set", "12.8.2", [parent, child], sub, [po(600), po(600), po(400)], [OK, no("delegation_exhausted"), OK], { ledger: true }),
    ] };
}

async function acceptanceCases(): Promise<VectorFile> {
  const a = await createIdentity({ seed: seed(0x61) });
  const b = await createIdentity({ seed: seed(0x62) });
  const peers = [publicRecord(a), publicRecord(b)];
  const now = () => Date.parse(T0);
  const offer: VernotJ = { id: "deal_0001", type: "deal_proposal", content: "CHI to DAL, dry van, $2.41 per mile", confidence: null, metadata: {}, timestamp: T0, signature: "" };
  const env = await vernot({ identity: a, peers, now }).sign(offer, b.keyId);
  const sj = await vernot({ identity: a, peers, format: "json", now }).sign({ ...offer, id: "deal_0002" }, b.keyId);
  const changed = await vernot({ identity: a, peers, now }).sign({ ...offer, content: "CHI to DAL, dry van, $2.49 per mile" }, b.keyId);
  const reply = await acceptanceMessage({ envelope: env, msg: offer, keyId: a.keyId }, "accepted", { type: "deal_accept", id: "resp_0001", receipt: "rcpt_0001", now });
  const replySj = await acceptanceMessage({ envelope: sj, msg: { ...offer, id: "deal_0002" }, keyId: a.keyId }, "rejected", { type: "deal_reject", id: "resp_0002", now });
  const meta = (r: VernotJ) => ({ metadata: r.metadata });
  const c = (id: string, description: string, input: Record<string, unknown>, expect: unknown): Case => ({ id, description, spec: "12.12", input, expect });
  const v = JSON.parse(reply.metadata[ACCEPT_META_KEY] as string);
  return { op: "acceptance.check", area: "delegation", level: "recommended",
    note: "Whether a reply's vernot.accepts value binds exactly `original` (spec 12.12). Both signatures are assumed verified: only the binding is checked. Only ok, decision and the error code are compared.",
    cases: [
      c("accept-nq2", "B accepts A's NQ2 offer", { reply: meta(reply), original: env, expect: { signer: a.keyId, decision: "accepted" } }, { ok: true, decision: "accepted" }),
      c("reject-sj1", "B rejects A's SJ1 offer", { reply: meta(replySj), original: sj }, { ok: true, decision: "rejected" }),
      c("other-message", "The acceptance is shown against a different offer", { reply: meta(reply), original: changed }, { ok: false, error: "acceptance_mismatch" }),
      c("wrong-signer", "The verifier expects another signer of the offer", { reply: meta(reply), original: env, expect: { signer: b.keyId } }, { ok: false, error: "acceptance_mismatch" }),
      c("wrong-decision", "The verifier expects a rejection", { reply: meta(reply), original: env, expect: { decision: "rejected" } }, { ok: false, error: "acceptance_mismatch" }),
      c("not-jcs", "The value is not in JCS form", { reply: { metadata: { [ACCEPT_META_KEY]: JSON.stringify(v, null, 1) } }, original: env }, { ok: false, error: "acceptance_invalid" }),
      c("extra-member", "The value has a member the spec does not define", { reply: { metadata: { [ACCEPT_META_KEY]: jcs({ ...v, amount: 1 }) } }, original: env }, { ok: false, error: "acceptance_invalid" }),
      c("missing", "The reply carries no acceptance", { reply: { metadata: {} }, original: env }, { ok: false, error: "acceptance_invalid" }),
    ] };
}

async function quorumCases(): Promise<VectorFile> {
  const agent = await createIdentity({ seed: seed(0x71) });
  const jane = await createIdentity({ seed: seed(0x72) });
  const omar = await createIdentity({ seed: seed(0x73) });
  const lee = await createIdentity({ seed: seed(0x74) });
  const outsider = await createIdentity({ seed: seed(0x75) });
  const phone = await createIdentity({ seed: seed(0x76) });   // Jane's second key, under her grant
  const laptop = await createIdentity({ seed: seed(0x77) });  // Jane's third key, under her grant
  const keys = [agent, jane, omar, lee, outsider, phone, laptop].map((k) => keyInput(k));
  const now = () => Date.parse(T0);
  const action = "mcp:tool:wire_transfer";
  const target = actionTarget(action, { amount: 9000, currency: "USD" });
  const sign = (who: VernotIdentity, p: Partial<Parameters<typeof signApproval>[1]> = {}) =>
    signApproval(who, { agent: agent.keyId, action, target, ttlMs: 900_000, now, ...p });
  const grantTo = async (k: VernotIdentity) => [await issueGrant(jane, { subject: k.keyId, scope: [`approve:${action}`], ttlMs: 900_000, now })];
  const viaPhone = await sign(phone, { chain: await grantTo(phone) }), viaLaptop = await sign(laptop, { chain: await grantTo(laptop) });
  // One key that holds grants from two people, and a chain that passes a grant on to a second key.
  const allow = [`approve:${action}`];
  const from = (who: VernotIdentity, k: VernotIdentity) => issueGrant(who, { subject: k.keyId, scope: allow, ttlMs: 900_000, now });
  const omarAsJane = await sign(omar, { chain: [await from(jane, omar)] });
  const bothAs = async (who: VernotIdentity) => sign(outsider, { chain: [await from(who, outsider)] });
  const toOmar = await from(jane, omar);
  const phoneViaOmar = await sign(phone, { chain: [toOmar, await issueGrant(omar, { subject: phone.keyId, scope: allow, ttlMs: 600_000, now, parent: toOmar })], ttlMs: 600_000 });
  const [j, o, denied] = [await sign(jane), await sign(omar), await sign(lee, { decision: "denied" })];
  const of = [jane.keyId, omar.keyId, lee.keyId];
  const c = (id: string, description: string, approvals: unknown[], expect: unknown, extra: Record<string, unknown> = {}): Case =>
    ({ id, description, spec: "12.10", input: { keys, approvals, rule: { n: 2, of }, expect: { agent: agent.keyId, action, target }, at: at(60_000), ...extra }, expect });
  const met = (...who: VernotIdentity[]) => ({ ok: true, approvers: who.map((w) => w.keyId).sort() });
  const short = (have: number, need = 2) => ({ ok: false, reason: "quorum_not_met", have, need });
  return { op: "approval_quorum.check", area: "approvals", level: "recommended",
    note: "Whether enough different people out of a named set approved one action (spec 12.10, several approvers). `reason` is the verifier's own result, not a Section 14 code.", cases: [
      c("two-of-three", "Two people out of three approved", [j, o], met(jane, omar)),
      c("one-short", "Only one approved", [j], short(1)),
      c("none", "No approvals at all", [], short(0)),
      c("same-person-twice", "The same person signed two approvals", [j, await sign(jane)], short(1)),
      c("one-person-two-keys", "Two keys that both hold Jane's grant are one person", [viaPhone, viaLaptop], short(1)),
      c("grant-counts-for-person", "A key under Jane's grant counts as Jane", [viaPhone, o], met(jane, omar)),
      c("one-key-two-people", "Omar signs for himself and again with Jane's grant: one key is one person", [o, omarAsJane], short(1)),
      c("one-helper-two-grants", "One key holds grants from Jane and from Omar: it is one person", [await bothAs(jane), await bothAs(omar)], short(1)),
      c("grant-passed-on", "Omar passes Jane's grant to a second key and signs with both", [phoneViaOmar, o], short(1)),
      c("own-approvals-first", "Jane and Omar both signed; Omar's extra approval under Jane's grant takes nothing away", [omarAsJane, o, j], met(jane, omar)),
      c("denied", "One trusted denial fails it, though two approved", [j, o, denied], { ok: false, reason: "quorum_denied", denied_by: lee.keyId }),
      c("outsider", "An approver outside the set is not counted", [j, await sign(outsider)], short(1)),
      c("outsider-denies", "A denial from outside the set changes nothing", [j, o, await sign(outsider, { decision: "denied" })], met(jane, omar)),
      c("other-target", "An approval of other arguments is not counted", [j, await sign(omar, { target: actionTarget(action, { amount: 1, currency: "USD" }) })], short(1)),
      c("other-agent", "An approval for another agent is not counted", [j, await sign(omar, { agent: outsider.keyId })], short(1)),
      c("expired", "An approval that ran out is not counted", [j, await sign(omar, { ttlMs: 30_000 })], short(1)),
      c("edited", "An approval edited after signing is not counted", [j, { ...o, method: "passkey" }], short(1)),
      c("denial-turned-approval", "A denial with its decision changed is not counted", [j, { ...denied, decision: "approved" }], short(1)),
      c("not-an-approval", "Values that are not approvals are not counted", [j, null, "yes", { ok: true }], short(1)),
      c("rule-too-high", "The rule asks for more people than it names", [j, o], { ok: false, reason: "quorum_rule_invalid" }, { rule: { n: 4, of } }),
      c("rule-repeats", "The rule names a person twice", [j, o], { ok: false, reason: "quorum_rule_invalid" }, { rule: { n: 2, of: [jane.keyId, jane.keyId, omar.keyId] } }),
      c("no-target", "The verifier does not say what was approved", [j, o], { ok: false, reason: "quorum_target_missing" }, { expect: { agent: agent.keyId, action } }),
    ] };
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const fileName = (f: VectorFile) => `${f.op.replace(/\./g, "-")}.json`;

async function main() {
  const codes = specErrorCodes();
  const suitePath = join(here, "suite.json");
  let files: VectorFile[];
  if (CHECK) {
    const suite = JSON.parse(readFileSync(suitePath, "utf8"));
    files = suite.files.map((f: { file: string }) => JSON.parse(readFileSync(join(here, "vectors", f.file), "utf8")));
    for (const f of suite.files) {
      const text = readFileSync(join(here, "vectors", f.file), "utf8");
      if (sha(text) !== f.sha256) throw new Error(`${f.file}: sha256 does not match suite.json (regenerate)`);
    }
    if (JSON.stringify(suite.spec_error_codes) !== JSON.stringify(codes)) throw new Error("spec Section 14 changed since the vectors were made (regenerate)");
  } else {
    const fresh = async () => [await verifyCases(), ...merkleCases(), checkpointCases(), headerCases(), await trailCases(), await delegationCases(), await acceptanceCases(), await quorumCases()];
    files = await fresh();
    if (ONLY) {
      const suite = JSON.parse(readFileSync(suitePath, "utf8"));
      const onDisk = new Map<string, VectorFile>(suite.files.map((f: { file: string; op: string }) => [f.op, JSON.parse(readFileSync(join(here, "vectors", f.file), "utf8"))]));
      files = files.map((f) => (ONLY.includes(f.op) || !onDisk.has(f.op) ? f : (({ suite: _s, ...rest }) => rest as VectorFile)(onDisk.get(f.op) as VectorFile & { suite?: string })));
    }
  }
  // Every expectation must hold for the reference implementation, and every error must be a spec code.
  for (const f of files) {
    for (const k of f.cases) {
      const got = await handle(f.op, k.input);
      if (JSON.stringify(got) !== JSON.stringify(k.expect)) throw new Error(`${f.op} ${k.id}: reference gives ${JSON.stringify(got)}, vector expects ${JSON.stringify(k.expect)}`);
      for (const r of Array.isArray(k.expect) ? k.expect : [k.expect]) {
        const e = (r as { error?: string }).error;
        if (e !== undefined && !codes.includes(e)) throw new Error(`${f.op} ${k.id}: ${e} is not a spec Section 14 code`);
      }
    }
  }
  if (CHECK) { console.log(`conformance: ${files.reduce((n, f) => n + f.cases.length, 0)} cases match the reference and suite.json`); return; }
  const entries = files.map((f) => {
    const text = JSON.stringify({ suite: "vernot-conformance", ...f }, null, 2) + "\n";
    writeFileSync(join(here, "vectors", fileName(f)), text);
    return { file: fileName(f), op: f.op, area: f.area, level: f.level, cases: f.cases.length, sha256: sha(text) };
  });
  const suite = { suite: "vernot-conformance", protocol_version: protocolVersion(), spec: "docs/spec/VERNOT-SPEC.md", spec_error_codes: codes, files: entries };
  writeFileSync(suitePath, JSON.stringify(suite, null, 2) + "\n");
  console.log(`conformance: wrote ${entries.length} files, ${entries.reduce((n, e) => n + e.cases, 0)} cases`);
}

await main();
