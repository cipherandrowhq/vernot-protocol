// Writes test-vectors/vernot-custody-log.json (spec 12.2.1): npx tsx test-vectors/generate-custody-log-vectors.mts
// Keys are made from fixed seeds and used for nothing else.
import { writeFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex } from "../src/vernot/codebook";
import { b64url } from "../src/vernot/mcpEnvelope";
import { jcs } from "../src/vernot/jcs";
import type { KeyCustody } from "../src/vernot/custody";
import { checkCustodyInFeed, checkCustodyLog, custodyLogEntry, custodyLogHash, type CustodyLogProof } from "../src/vernot/custodyLog";
import { buildFeed, revocationEntry, RevocationFeedClient, type FeedResponse } from "../src/vernot/registryAuthority";
import { MemoryLogStore, TransparencyLog } from "../src/vernot/transparencyLog";

const hex = (n: number) => bytesToHex(sha256(Uint8Array.of(n)));
const ORIGIN = "vernot.example/revocations";
const T0 = Date.parse("2027-01-10T09:00:00.000Z"), at = (s: number) => new Date(T0 + s * 1000).toISOString();
const seed = new Uint8Array(32).fill(7), other = new Uint8Array(32).fill(8);
const pk = ml_dsa44.keygen(seed).publicKey;
const custody = (n: number, extra: Partial<KeyCustody> = {}): KeyCustody => ({ class: "bound", kind: "tpm2", evidence_format: "tpm2-certify", evidence_sha256: hex(100 + n), verified: true, verified_at: at(n * 60), ...extra });
const NOW = T0 + 3600_000;

async function logOf(entries: unknown[], o: { seed?: Uint8Array; origin?: string; now?: number } = {}) {
  const store = new MemoryLogStore();
  for (const e of entries) await store.append(typeof e === "string" ? e : jcs(e));
  return TransparencyLog.fromSeed(store, o.seed ?? seed, o.origin ?? ORIGIN, () => o.now ?? NOW);
}
const A = custody(1), B = custody(2, { kind: "strongbox", evidence_format: "android-key", class: "resident" });
const eA = custodyLogEntry(hex(1), A, Date.parse(A.verified_at!) + 40)!, eB = custodyLogEntry(hex(2), B, Date.parse(B.verified_at!) + 40)!;
const rev = revocationEntry(hex(9), at(30), T0 + 30_000, at(20));
const base = [rev, eA, eB, revocationEntry(hex(8), at(300), T0 + 300_000, at(300))];
const good = await (await logOf(base)).prove(1, 4);
const swap = async (e: unknown, now?: number) => (await logOf([rev, e, eB], { now })).prove(1, 3);

const cases: Array<[string, unknown, unknown, unknown]> = [
  ["good", hex(1), A, good],
  ["good, second key", hex(2), B, await (await logOf(base)).prove(2, 4)],
  ["good at the size right after it was logged", hex(1), A, await (await logOf(base, { now: T0 + 61_000 })).prove(1, 2)],
  ["good, hide_in_receipts is not part of the hash", hex(1), { ...A, hide_in_receipts: true }, good],
  ["own statement, never checked", hex(1), { class: "resident", kind: "kms", verified: false }, good],
  ["no custody", hex(1), null, good],
  ["custody of an unknown shape", hex(1), { ...A, note: "x" }, good],
  ["missing: no proof", hex(1), A, null],
  ["replay: another key's record with this entry", hex(2), A, good],
  ["replay: another key's entry", hex(1), A, await (await logOf(base)).prove(2, 4)],
  ["replay: a revocation entry", hex(1), A, await (await logOf(base)).prove(0, 4)],
  ["record changed: class", hex(1), { ...A, class: "resident" }, good],
  ["record changed: kind", hex(1), { ...A, kind: "hsm" }, good],
  ["record changed: proof hash", hex(1), { ...A, evidence_sha256: hex(5) }, good],
  ["record changed: date moved back a day", hex(1), { ...A, verified_at: "2027-01-09T09:01:00.000Z" }, good],
  ["entry changed after it was logged", hex(1), A, { ...good, entry: good.entry.replace(/"logged_at":"2027-01-10/, '"logged_at":"2027-01-09') }],
  ["wrong index", hex(1), A, { ...good, index: 2 }],
  ["index past the end", hex(1), A, { ...good, index: 4 }],
  ["one proof hash changed", hex(1), A, { ...good, proof: [hex(3), ...good.proof.slice(1)] }],
  ["proof hash left out", hex(1), A, { ...good, proof: good.proof.slice(1) }],
  ["proof hash not hex", hex(1), A, { ...good, proof: ["zz"] }],
  ["negative index", hex(1), A, { ...good, index: -1 }],
  ["index is text", hex(1), A, { ...good, index: "1" }],
  ["proof is a list", hex(1), A, []],
  ["no checkpoint", hex(1), A, { ...good, checkpoint: undefined }],
  ["checkpoint of another log key", hex(1), A, await (await logOf(base, { seed: other })).prove(1, 4)],
  ["checkpoint of another origin", hex(1), A, await (await logOf(base, { origin: "vernot.example/receipts" })).prove(1, 4)],
  ["checkpoint size changed", hex(1), A, { ...good, checkpoint: good.checkpoint.replace("\n4\n", "\n5\n") }],
  ["checkpoint of a log without the entry", hex(1), A, { ...good, checkpoint: (await (await logOf([rev, eB, eB, eB])).prove(1, 4)).checkpoint }],
  ["backdated: logged a day after the date it claims", hex(1), A, await swap({ ...eA, logged_at: "2027-01-11T09:01:00.000Z" }, T0 + 2 * 86_400_000)],
  ["logged at the last allowed moment", hex(1), A, await swap({ ...eA, logged_at: at(360) })],
  ["logged just past it", hex(1), A, await swap({ ...eA, logged_at: "2027-01-10T09:06:00.001Z" })],
  ["logged before the check", hex(1), A, await swap({ ...eA, logged_at: at(59) })],
  ["checkpoint older than the entry", hex(1), A, await swap(eA, T0 + 60_000)],
  ["checkpoint in the future", hex(1), A, await swap(eA, NOW + 3600_000)],
  ["entry with an extra member", hex(1), A, await swap({ ...eA, key_id: hex(1) })],
  ["entry version 2", hex(1), A, await swap({ ...eA, v: 2 })],
  ["entry version true", hex(1), A, await swap({ ...eA, v: true })],
  ["entry of another type", hex(1), A, await swap({ ...eA, type: "custody2" })],
  ["entry with a date that does not exist", hex(1), A, await swap({ ...eA, logged_at: "2027-02-30T09:01:00.000Z" })],
  ["entry not in canonical form", hex(1), A, await swap(JSON.stringify(eA, null, 1))],
  ["entry not JSON", hex(1), A, await swap("custody")],
];
/** verified_at with another number of digits is a valid record but never a Section 4 timestamp. */
{
  const odd = { ...A, verified_at: "2027-01-10T09:01:00Z" };
  cases.push(["record date without milliseconds", hex(1), odd, await swap({ v: 1, type: "custody", custody_sha256: custodyLogHash(hex(1), odd), logged_at: at(60) })]);
}

const pages = async (entries: unknown[], now = NOW): Promise<FeedResponse[]> => {
  const log = await logOf(entries, { now }), out: FeedResponse[] = [];
  for (let since = 0; since < entries.length; since += 3) out.push(await buildFeed(log, since, 3));
  return out;
};
const feeds: Array<[string, KeyCustody | null, FeedResponse[]]> = [
  ["logged", A, await pages(base)],
  ["logged twice: the first date counts", A, await pages([...base, { ...eA, logged_at: at(900) }])],
  ["missing", A, await pages([rev, eB])],
  ["feed ends before the entry was due", A, await pages([rev], T0 + 90_000)],
  ["only logged late", A, await pages([rev, { ...eA, logged_at: at(900) }])],
  ["never checked", null, await pages(base)],
];
const doc = {
  note: "Section 12.2.1. Is a key's checked custody proof in the public log? cases: one entry with its proof. feeds: the whole feed from entry 0. result null: the feed ends too early to say.",
  log: { public_key: b64url(pk), origin: ORIGIN }, now: new Date(NOW).toISOString(),
  hashes: [[hex(1), A], [hex(2), B]].map(([k, c]) => ({ key_id: k, custody: c, custody_sha256: custodyLogHash(k as string, c as KeyCustody) })),
  cases: cases.map(([name, key_id, c, p]) => {
    const proof = JSON.parse(JSON.stringify(p)) as CustodyLogProof | null, cus = JSON.parse(JSON.stringify(c)) as KeyCustody;
    return { name, key_id, custody: cus, proof, result: checkCustodyLog({ key_id: key_id as string, vernot_custody: cus }, proof, { publicKey: pk, origin: ORIGIN }, NOW) };
  }),
  feeds: await Promise.all(feeds.map(async ([name, c, ps]) => {
    const f = new RevocationFeedClient(pk, ORIGIN, { now: () => NOW, maxCheckpointAgeMs: 86_400_000 });
    for (const p of ps) { const r = await f.apply(p); if (!r.ok) throw new Error(`${name}: ${r.reason}`); }
    return { name, key_id: hex(1), custody: c, pages: ps, revoked: Object.fromEntries(f.revoked), logged: Object.fromEntries(f.custody),
      result: checkCustodyInFeed({ key_id: hex(1), ...(c ? { vernot_custody: c } : {}) }, f.custody, f.lastSyncedAt) };
  })),
};
writeFileSync(new URL("./vernot-custody-log.json", import.meta.url), JSON.stringify(doc, null, 1) + "\n");
