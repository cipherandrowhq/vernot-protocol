// Writes test-vectors/vernot-file-anchor.json (the `vernot anchor` record): npx tsx test-vectors/generate-file-anchor-vectors.mts
// The public tokens and Bitcoin proofs are recorded ones of 4 Dec 2026; the post-quantum authorities are made here from fixed seeds.
import { writeFileSync } from "node:fs";
import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_sha2_128f, slh_dsa_shake_128f } from "@noble/post-quantum/slh-dsa.js";
import V from "./anchor/vectors.json" with { type: "json" };
import F from "./anchor/ots-finished.json" with { type: "json" };
import { anchorFile, checkFileAnchor, finishFileAnchor, tsaPin, type FileAnchor } from "../src/vernot/selfAnchor";
import { jcs } from "../src/vernot/jcs";
import { pqTsa, type Alg } from "../src/vernot/__tests__/pqTsa";

const raw = V as unknown as Record<string, string>, un64 = (s: string) => new Uint8Array(Buffer.from(s, "base64")), b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const text = jcs({ type: "vernot-anchor-v1", checkpoints: ["vernot anchor test vector"] }), FILE = new TextEncoder().encode(text);
const hosts: Record<string, string> = {
  "freetsa.org": raw["freetsa.tsr"], "timestamp.digicert.com": raw["digicert.tsr"], "timestamp.sectigo.com": raw["sectigo.tsr"],
  "a.pool.opentimestamps.org": raw["ots-a.bin"], "b.pool.opentimestamps.org": raw["ots-b.bin"],
};
const fetch = (down: string[] = []) => async (url: string) => {
  const u = new URL(url), hit = (F.replies as Record<string, string>)[`${u.host}/${u.pathname.split("/").pop()}`] ?? (down.includes(u.host) ? undefined : hosts[u.host]);
  return hit && !down.includes(u.host) ? new Response(un64(hit)) : new Response("no", { status: 404 });
};
const make = (down?: string[]) => anchorFile("a.txt", FILE, { fetch: fetch(down), nonce: () => Uint8Array.from({ length: 8 }, (_, i) => 0x11 * (i + 1)), now: () => Date.UTC(2026, 11, 4, 9, 16, 10) });

const base = await make(), done = (await finishFileAnchor(base, { fetch: fetch() })).record;
const half = (await finishFileAnchor(base, { fetch: fetch(["bob.btc.calendar.opentimestamps.org"]) })).record;
const N = "2.16.840.1.101.3.4.3.";
const algs: Array<[string, Alg, number]> = [
  ["ML-DSA-44", { oid: `${N}17`, ...ml_dsa44 }, 32], ["ML-DSA-65", { oid: `${N}18`, ...ml_dsa65 }, 32], ["ML-DSA-87", { oid: `${N}19`, ...ml_dsa87 }, 32],
  ["SLH-DSA-SHA2-128f", { oid: `${N}21`, ...slh_dsa_sha2_128f }, 48], ["SLH-DSA-SHAKE-128f", { oid: `${N}27`, ...slh_dsa_shake_128f }, 48],
];
const digest = new Uint8Array(Buffer.from(V.digest, "hex")), nonce = "1122334455667788";
const flip = (b: Uint8Array, at: number) => { const x = b.slice(); x[at] ^= 1; return x; };

interface Case { name: string; record: unknown; file?: string; pins?: string[]; min_tsa?: number }
const cases: Case[] = [
  { name: "two authorities, Bitcoin proof waiting", record: base, min_tsa: 2 },
  { name: "Bitcoin proof finished by both calendars", record: done, min_tsa: 2 },
  { name: "one calendar finished, one waiting", record: half },
  { name: "no Bitcoin proof", record: { ...base, ots: null } },
  { name: "another name, size and clock are only labels", record: { ...base, name: "b.txt", size: 1, created_at: "2030-01-01T00:00:00.000Z" } },
  { name: "one authority when two are asked for", record: { ...base, tsa: base.tsa.slice(0, 1) }, min_tsa: 2 },
  { name: "the same token twice counts once", record: { ...base, tsa: [base.tsa[0], base.tsa[0]] }, min_tsa: 2 },
  { name: "a junk token beside a good one does not count", record: { ...base, tsa: [null, { token: "%%", nonce: "00" }, base.tsa[1]] } },
  { name: "no tokens", record: { ...base, tsa: [] } },
  { name: "wrong nonce", record: { ...base, tsa: base.tsa.map((t) => ({ ...t, nonce: "00".repeat(8) })) } },
  { name: "changed token", record: { ...base, tsa: [{ ...base.tsa[0], token: b64(flip(un64(base.tsa[0].token), un64(base.tsa[0].token).length - 40)) }] } },
  { name: "another file", record: base, file: `${text} ` },
  { name: "digest swapped for another file's", record: { ...base, sha256: Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(`${text} `))).toString("hex") }, file: `${text} ` },
  { name: "Bitcoin proof cut short", record: { ...base, ots: base.ots!.slice(0, -8) } },
  { name: "Bitcoin proof with a changed step leads to another root", record: { ...done, ots: b64(flip(un64(done.ots!), 70)) } },
  { name: "Bitcoin proof is not base64", record: { ...base, ots: "%%" } },
  { name: "unknown version", record: { ...base, vernot_file_anchor: 2 } },
  { name: "ots missing", record: { ...base, ots: undefined } },
  { name: "digest in capitals", record: { ...base, sha256: base.sha256.toUpperCase() } },
  { name: "five tokens", record: { ...base, tsa: Array(5).fill(base.tsa[0]) } },
  { name: "not an object", record: "x" },
];
for (const [name, alg, seed] of algs) {
  const t = await pqTsa(alg, { seed: new Uint8Array(seed).fill(7) }), pins = [await tsaPin(t.cert)], tok = await t.token(digest);
  const rec = (x: Uint8Array): FileAnchor => ({ ...base, tsa: [{ name: "mine", url: "https://tsa.example/tsr", token: b64(x), nonce }], ots: null });
  cases.push({ name: `${name} authority, pinned`, record: rec(tok), pins });
  // SLH-DSA tokens are 35 KB each, so one of the two gets the refusals.
  if (name !== "SLH-DSA-SHAKE-128f") cases.push({ name: `${name} authority, not pinned`, record: rec(tok) }, { name: `${name} authority, changed signature`, record: rec(flip(tok, tok.length - 40)), pins });
}
const out = await Promise.all(cases.map(async (c) => {
  const x = JSON.parse(JSON.stringify(c)) as Case;
  return { ...x, expect: await checkFileAnchor(x.record, new TextEncoder().encode(x.file ?? text), { pins: x.pins, minTsa: x.min_tsa }) };
}));
writeFileSync(new URL("./vernot-file-anchor.json", import.meta.url), JSON.stringify({
  note: "Records written by `vernot anchor`, and what `vernot verify-anchor` must say. file is the UTF-8 file text when it is not the one at the top. pins are added to the built-in ones, min_tsa is 1 when absent.",
  file: text, cases: out,
}, null, 1) + "\n");
for (const c of out) console.log(`${c.expect.ok ? "ok  " : "FAIL"} ${c.expect.reason ?? c.expect.bitcoin.state} · ${c.name}`);
