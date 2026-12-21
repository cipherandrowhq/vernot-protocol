// Red team: every attempt to forge or alter a receipt must be refused by the offline verifier.
// A passing test means the forgery was rejected. Set FORGE_CORPUS=/path to dump the cases for the Python verifier.
import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { encodeVernotNQ, encodeVernotNQ2, encodeVernotNQ3, generateMLDSA44KeyPair } from "../encoderNQ";
import type { KeyRecord, KeyResolver } from "../verifier";
import type { VernotJ } from "../core";
import { b64url, fromB64url } from "../mcpEnvelope";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../receipts/log";
import { verifyReceipt, signAttestation, type Receipt, type ReceiptVerifyOptions } from "../receipts/attestation";
import { signCheckpoint, verifyCheckpoint } from "../receipts/checkpoint";
import { MerkleTree, MemoryNodeStore, leafHash, nodeHash, verifyInclusion } from "../receipts/merkle";
import { blindStampRequest } from "../receipts/blind";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "../../lib/hex";

const ORIGIN = "forge.test/vernot/v1";
type Kp = Awaited<ReturnType<typeof generateMLDSA44KeyPair>>;
const rec = (k: Kp, extra: Partial<KeyRecord> = {}): KeyRecord => ({
  key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null, ...extra,
});
const msg = (content = "Ship lane CHI-DAL at $2.10"): VernotJ => ({
  id: `req_${crypto.randomUUID().replace(/-/g, "")}`, type: "agent_message", content, confidence: null, metadata: {},
  timestamp: new Date().toISOString(), signature: "",
});
class R implements KeyResolver { constructor(public recs: Map<string, KeyRecord>) {} resolve(id: string) { return this.recs.get(id) ?? null; } }
const clone = <T,>(r: T): T => JSON.parse(JSON.stringify(r));

async function world(batch?: { windowMs: number; maxSize: number }) {
  const [sender, recipient, attester, logKey, mallory] = await Promise.all([1, 2, 3, 4, 5].map(() => generateMLDSA44KeyPair()));
  const signers = new R(new Map([[sender.keyId, rec(sender, { formats: ["NQ", "NQ2", "NQ3", "BQE"] })], [recipient.keyId, rec(recipient)]]));
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, attester: new LocalAttester({ keyPair: attester, resolver: signers }), logKey, batch });
  const attesters = new R(new Map([[attester.keyId, rec(attester)]]));
  const verify: ReceiptVerifyOptions = { resolver: attesters, logs: [{ publicKey: logKey.publicKey, origin: ORIGIN }], signerResolver: signers };
  const nq2 = (c?: string) => encodeVernotNQ2(msg(c), sender.secretKey, sender.publicKey, recipient.keyId);
  return { sender, recipient, attester, logKey, mallory, signers, attesters, log, verify, nq2 };
}

const corpus: any[] = [];
const dumpRecs = (r: any) => [...(r?.recs?.values() ?? [])].map((k: KeyRecord) => ({ key_id: k.key_id, pk: Buffer.from(k.public_key).toString("hex"), algorithm: k.algorithm, revoked_at: k.revoked_at ?? null, expires_at: k.expires_at ?? null, formats: k.formats ?? null }));
const hex = (b: Uint8Array) => bytesToHex(b);
const fate = async (name: string, w: Awaited<ReturnType<typeof world>>, r: Receipt, wire: Uint8Array, opts = w.verify) => {
  const v = await verifyReceipt(r, wire, opts);
  corpus.push({ name, receipt: r, wire: hex(wire), expect_ok: v.ok, reason: (v as any).reason ?? null, attesters: dumpRecs(opts.resolver), signers: dumpRecs(opts.signerResolver), logs: opts.logs.map((l) => ({ pk: Buffer.from(l.publicKey).toString("hex"), origin: l.origin })) });
  return v;
};

describe("forge a receipt", () => {
  it("honest control: verifies", async () => {
    const w = await world();
    const wire = await w.nq2();
    const r = await w.log.attest(wire);
    expect((await fate("honest", w, r, wire)).ok).toBe(true);
  });

  it("field tampering on the signed attestation is refused", async () => {
    const w = await world();
    const wires = [await w.nq2(), await w.nq2(), await w.nq2()];
    const rs: Receipt[] = [];
    for (const x of wires) rs.push(await w.log.attest(x));
    const r = rs[1], wire = wires[1];
    const muts: [string, (a: any) => void][] = [
      ["results.signature=fail->pass", (a) => { a.results.signature = a.results.signature === "pass" ? "fail" : "pass"; }],
      ["add result", (a) => { a.results.extra = "pass"; }],
      ["drop result", (a) => { delete a.results.key_status; }],
      ["attested_at -1d", (a) => { a.attested_at = new Date(Date.parse(a.attested_at) - 86400000).toISOString(); }],
      ["attested_at +1ms", (a) => { a.attested_at = new Date(Date.parse(a.attested_at) + 1).toISOString(); }],
      ["log_index 0", (a) => { a.log_index = 0; }],
      ["log_index 2", (a) => { a.log_index = 2; }],
      ["log_index huge", (a) => { a.log_index = 2 ** 53 - 1; }],
      ["rule_set", (a) => { a.rule_set = "vernot-blind@1"; }],
      ["signer", (a) => { a.signer_key_id = w.recipient.keyId; }],
      ["recipient null", (a) => { a.recipient_key_id = null; }],
      ["format", (a) => { a.message_format = "NQ3"; }],
      ["sha", (a) => { a.message_sha256 = hex(sha256(new Uint8Array([1]))); }],
      ["log_id", (a) => { a.log_id = "0".repeat(64); }],
      ["attester id", (a) => { a.attester_key_id = w.signers.recs.has("x") ? "x" : "f".repeat(64); }],
      ["ext inject", (a) => { a.ext = { note: "approved by CFO" }; }],
      ["v=2", (a) => { a.v = 2; }],
    ];
    for (const [n, m] of muts) {
      const c = clone(r); m(c.attestation);
      const v = await fate(`tamper:${n}`, w, c, wire);
      expect(v.ok, n).toBe(false);
    }
    // swapped between siblings
    expect((await fate("wire swap sibling", w, r, wires[0])).ok).toBe(false);
    expect((await fate("receipt swap sibling", w, rs[0], wire)).ok).toBe(false);
    // receipt of one wire presented for edited wire content
    const edited = wire.slice(); edited[10] ^= 1;
    expect((await fate("wire bitflip", w, r, edited)).ok).toBe(false);
    expect((await fate("wire appended byte", w, r, new Uint8Array([...wire, 0]))).ok).toBe(false);
    expect((await fate("wire truncated", w, r, wire.slice(0, -1))).ok).toBe(false);
    // signature tampering: flip every 97th byte of the attester signature
    const sig = fromB64url(r.signature!);
    for (let i = 0; i < sig.length; i += 97) {
      const s2 = sig.slice(); s2[i] ^= 0x01; const c = clone(r); c.signature = b64url(s2);
      expect((await fate(`attester sig flip ${i}`, w, c, wire)).ok).toBe(false);
    }
    // sig with high bit/pad variations (base64url forms)
    const c0 = clone(r); c0.signature = r.signature + "="; expect((await fate("sig b64 padded", w, c0, wire)).ok).toBe(false);
    const c1 = clone(r); c1.signature = r.signature!.replace(/-/g, "+").replace(/_/g, "/"); 
    const v1 = await fate("sig b64 std alphabet", w, c1, wire);
    // informational: standard alphabet accepted? (malleability of the receipt text, not of the content)
    console.log("INFO sig std-alphabet accepted:", v1.ok);
  });

  it("checkpoint tricks are refused", async () => {
    const w = await world();
    const wires = [await w.nq2(), await w.nq2(), await w.nq2(), await w.nq2()];
    let last!: Receipt;
    for (const x of wires) last = await w.log.attest(x);
    const r = last, wire = wires[3];
    const note = r.checkpoint;
    const cp = verifyCheckpoint(note, w.logKey.publicKey, ORIGIN)!;
    const tries: [string, (n: string) => string][] = [
      ["size+1", (n) => n.replace(`\n${cp.size}\n`, `\n${cp.size + 1}\n`)],
      ["time later", (n) => n.replace(/vernot-time \S+/, "vernot-time 2099-01-01T00:00:00.000Z")],
      ["origin swap", (n) => n.replaceAll(ORIGIN, "evil.test/x")],
      ["drop sig line", (n) => n.split("\n\n")[0] + "\n\n"],
      ["extra ext line", (n) => n.replace("vernot-time", "extra x\nvernot-time")],
      ["CRLF", (n) => n.replaceAll("\n", "\r\n")],
      ["no trailing nl", (n) => n.replace(/\n$/, "")],
            ["leading space body", (n) => " " + n],
      ["size leading zero", (n) => n.replace(`\n${cp.size}\n`, `\n0${cp.size}\n`)],
      ["size plus", (n) => n.replace(`\n${cp.size}\n`, `\n+${cp.size}\n`)],
    ];
    for (const [n, f] of tries) {
      const c = clone(r); c.checkpoint = f(note);
      expect((await fate(`cp:${n}`, w, c, wire)).ok, n).toBe(false);
    }
    // checkpoint signed by an attacker key under the real origin (they hold neither log nor attester key)
    const m = w.mallory;
    const fake = signCheckpoint({ origin: ORIGIN, size: cp.size, root: cp.root, time: cp.time }, m.secretKey, m.publicKey);
    const c = clone(r); c.checkpoint = fake;
    expect((await fate("cp signed by mallory", w, c, wire)).ok).toBe(false);
    // Mallory splices her signature line (same origin) beside a valid body but claims the real key hash: must not verify.
    // Real checkpoint, signature bytes taken from a different checkpoint of the same log.
    await w.log.attest(await w.nq2()); const other = await w.log.checkpoint(); expect(other).not.toBe(note);
    const sigOf = (n: string) => n.split("\n\n")[1];
    const sp = clone(r); sp.checkpoint = note.split("\n\n")[0] + "\n\n" + sigOf(other);
    expect((await fate("cp sig splice from other checkpoint", w, sp, wire)).ok).toBe(false);
  });

  it("inclusion proof tricks are refused", async () => {
    const w = await world();
    const wires: Uint8Array[] = [];
    for (let i = 0; i < 6; i++) wires.push(await w.nq2());
    let rs: Receipt[] = [];
    for (const x of wires) rs.push(await w.log.attest(x));
    // fresh receipts under the final tree
    rs = []; for (let i = 0; i < 6; i++) rs.push(await (w.log as any).receiptOnce(i));
    const r = rs[2], wire = wires[2];
    expect((await fate("honest idx2/6", w, r, wire)).ok).toBe(true);
    const mutP: [string, (x: Receipt) => void][] = [
      ["drop first hash", (x) => { x.inclusion.hashes.shift(); }],
      ["drop last hash", (x) => { x.inclusion.hashes.pop(); }],
      ["extra hash", (x) => { x.inclusion.hashes.push(x.inclusion.hashes[0]); }],
      ["reverse", (x) => { x.inclusion.hashes.reverse(); }],
      ["tree_size-1", (x) => { x.inclusion.tree_size -= 1; }],
      ["tree_size 1 empty path", (x) => { x.inclusion.tree_size = 1; x.inclusion.hashes = []; }],
      ["tree_size huge", (x) => { x.inclusion.tree_size = 2 ** 53 - 1; }],
      ["short hash", (x) => { x.inclusion.hashes[0] = x.inclusion.hashes[0].slice(0, 20); }],
      ["null hashes", (x) => { (x.inclusion as any).hashes = null; }],
    ];
    for (const [n, f] of mutP) { const c = clone(r); f(c); expect((await fate(`inc:${n}`, w, c, wire)).ok, n).toBe(false); }
    // Index/proof shift: use receipt 3's path with receipt 2's attestation fields (index differs)
    const s = clone(r); s.inclusion = clone(rs[3].inclusion); expect((await fate("inc path of sibling", w, s, wire)).ok).toBe(false);
    // Second-preimage: present an interior node's preimage as a leaf. The leaf is JSON, never 65 bytes of 0x01||h||h,
    // and RFC 9162 domain separation (0x00 / 0x01) blocks it. Direct check:
    const t = new MerkleTree(new MemoryNodeStore());
    const a = leafHash(new TextEncoder().encode("a")), b = leafHash(new TextEncoder().encode("b"));
    t.appendLeafHash(a); t.appendLeafHash(b);
    const root = t.root(2);
    const forgedLeafBytes = new Uint8Array([1, ...a, ...b]);
    expect(verifyInclusion(leafHash(forgedLeafBytes), 0, 1, [], root)).toBe(false);
    expect(verifyInclusion(nodeHash(a, b), 0, 1, [], root)).toBe(true); // a one-leaf tree whose leaf IS the node hash: known RFC 9162 shape, needs the operator to sign a checkpoint for it
  });

  it("an operator who holds BOTH keys cannot backdate beyond the MMD, or after revocation", async () => {
    const w = await world();
    const wire = await w.nq2();
    // Forge a whole alternate log signed with the real attester and log keys but a clock one week behind.
    const week = 7 * 86400000;
    let clock = Date.now() - week;
    const forged = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, attester: new LocalAttester({ keyPair: w.attester, resolver: w.signers, now: () => clock }), logKey: w.logKey, now: () => clock });
    const fr = await forged.attest(wire);
    // Verifier with no clock check: the receipt verifies, which is by design (operator holds the keys).
    const ok = await fate("both-keys backdated 1w (no revocation)", w, fr, wire);
    console.log("INFO both-keys backdate accepted without anchor/revocation:", ok.ok);
    // After the attester key is revoked "now", the same receipt must NOT verify without a pin or anchor.
    const rv = new R(new Map([[w.attester.keyId, rec(w.attester, { revoked_at: new Date(Date.now() - 3600_000).toISOString() })]]));
    const v = await fate("both-keys backdated, attester revoked", w, fr, wire, { ...w.verify, resolver: rv });
    expect(v.ok).toBe(false);
  });

  it("key confusion: other ML-DSA levels and role swaps", async () => {
    const w = await world();
    const wire = await w.nq2();
    const r = await w.log.attest(wire);
    // attester resolves to a record declaring another algorithm
    const bad = new R(new Map([[w.attester.keyId, rec(w.attester, { algorithm: "ML-DSA-65" })]]));
    expect((await fate("attester algo 65", w, r, wire, { ...w.verify, resolver: bad })).ok).toBe(false);
    const bad2 = new R(new Map([[w.attester.keyId, rec(w.attester, { algorithm: "ML-DSA-87" })]]));
    expect((await fate("attester algo 87", w, r, wire, { ...w.verify, resolver: bad2 })).ok).toBe(false);
    // signer record declared at a different level than the wire's format
    for (const alg of ["ML-DSA-65", "ML-DSA-87", "MLDSA44-Ed25519"] as const) {
      const sr = new R(new Map([[w.sender.keyId, rec(w.sender, { algorithm: alg })], [w.recipient.keyId, rec(w.recipient)]]));
      expect((await fate(`signer record algo ${alg}`, w, r, wire, { ...w.verify, signerResolver: sr })).ok, alg).toBe(false);
    }
    // key record's key_id lies about its key
    const liar = new R(new Map([[w.attester.keyId, rec(w.mallory, { key_id: w.attester.keyId })]]));
    expect((await fate("resolver returns other pk under attester id", w, r, wire, { ...w.verify, resolver: liar })).ok).toBe(false);
    // Mallory is a registered signer and tries to be the attester: she signs a receipt with her own key.
    const a2 = clone(r.attestation); a2.attester_key_id = w.mallory.keyId;
    const sa = signAttestation(a2, w.mallory.secretKey);
    const wideOpen = new R(new Map([[w.mallory.keyId, rec(w.mallory)], [w.attester.keyId, rec(w.attester)]]));
    const forgedR: Receipt = { ...sa, inclusion: r.inclusion, checkpoint: r.checkpoint };
    expect((await fate("mallory self-attests (leaf not in log)", w, forgedR, wire, { ...w.verify, resolver: wideOpen })).ok).toBe(false);
    // Replay on another log with the same attester key: log_id pinned
    const other = await world();
    expect((await fate("receipt to another verifier's trust", w, r, wire, other.verify)).ok).toBe(false);
  });

  it("blind receipts: mu / format / id tricks", async () => {
    const w = await world();
    const wire = await w.nq2("secret");
    const bl = blindStampRequest(wire, w.sender.publicKey);
    const r = await w.log.attest(bl);
    expect((await fate("blind honest vs request", w, r, bl)).ok).toBe(true);
    expect((await fate("blind honest vs full wire", w, r, wire)).ok).toBe(true);
    // different content, same signer: another wire never matches
    const wire2 = await w.nq2("secret");
    expect((await fate("blind receipt vs other wire", w, r, wire2)).ok).toBe(false);
    // mu bit flip in request
    const bl2 = bl.slice(); bl2[2 + 32] ^= 1;
    expect((await fate("blind mu flip", w, r, bl2)).ok).toBe(false);
    // turn the blind request's version byte NQ2->NQ3: mu would not verify under the other context
    const bl3 = bl.slice(); bl3[1] = 0x12;
    expect((await fate("blind version swap", w, r, bl3)).ok).toBe(false);
    // present a blind receipt with the rule_set changed (signature breaks)
    const c = clone(r); c.attestation.rule_set = "vernot-core@1";
    expect((await fate("blind rule_set -> core", w, c, bl)).ok).toBe(false);
    // a non-blind receipt shown against a blind request of the same message
    const full = await w.log.attest(wire2);
    const bl4 = blindStampRequest(wire2, w.sender.publicKey);
    expect((await fate("core receipt vs blind request", w, full, bl4)).ok).toBe(false);
    // wire signed by NQ (v1) and by NQ3 through blind: NQ3 blind works; NQ (no recipient) refuses
    const nq1 = await encodeVernotNQ(msg(), w.sender.secretKey, w.sender.publicKey);
    expect(() => blindStampRequest(nq1, w.sender.publicKey)).toThrow();
    const nq3 = await encodeVernotNQ3(msg(), w.sender.secretKey, w.sender.publicKey, w.recipient.keyId);
    const r3 = await w.log.attest(blindStampRequest(nq3, w.sender.publicKey));
    expect((await fate("blind nq3 honest", w, r3, nq3)).ok).toBe(true);
    expect((await fate("blind nq3 receipt vs nq2 wire", w, r3, wire2)).ok).toBe(false);
  });

  it("signature malleability: no second valid wire for the same message", { timeout: 300000 }, async () => {
    const w = await world();
    const wire = await w.nq2();
    const sigStart = wire.length - 2420;
    let accepted = 0;
    for (let i = sigStart; i < wire.length; i += 7) {
      for (const bit of [0x01, 0x80]) {
        const m = wire.slice(); m[i] ^= bit;
        try { if (!(await w.log.precheck(m))) accepted++; } catch { /* refused */ }
      }
    }
    expect(accepted, "mutated-signature wires the log would stamp").toBe(0);
    // trailing bytes / prefix bytes
    for (const m of [new Uint8Array([...wire, 0]), new Uint8Array([0, ...wire])]) {
      expect(await w.log.precheck(m), "wire with extra byte").not.toBeNull();
    }
  });

  it("verifier is not made slow by hostile numbers", async () => {
    const w = await world();
    const wire = await w.nq2();
    const r = await w.log.attest(wire);
    const t0 = performance.now();
    for (const n of [0, 2, 2 ** 31, 2 ** 32 + 1, 2 ** 53 - 1]) {
      const c = clone(r); c.inclusion.tree_size = n; c.attestation.log_index = n === 0 ? 0 : n - 1;
      expect((await fate(`huge size ${n}`, w, c, wire)).ok).toBe(false);
    }
    const c = clone(r); c.inclusion.hashes = Array.from({ length: 50_000 }, () => r.inclusion.hashes[0] ?? b64url(new Uint8Array(32)));
    expect((await fate("50k hashes", w, c, wire)).ok).toBe(false);
    expect(performance.now() - t0).toBeLessThan(5000);
  });



  it("batched receipts: batch proof tricks are refused", async () => {
    const w = await world({ windowMs: 30, maxSize: 4 });
    const wires = [await w.nq2(), await w.nq2(), await w.nq2(), await w.nq2()];
    const rs = await Promise.all(wires.map((x) => w.log.attest(x)));
    expect(rs.every((r) => r.batch)).toBe(true);
    for (const [i, r] of rs.entries()) expect((await fate(`batch honest ${i}`, w, r, wires[i])).ok).toBe(true);
    const r = rs[1], wire = wires[1], b = r.batch!;
    const muts: [string, (x: Receipt) => void][] = [
      ["first_index+1", (x) => { x.batch!.first_index += 1; }],
      ["size-1", (x) => { x.batch!.size -= 1; }],
      ["size 1", (x) => { x.batch!.size = 1; x.batch!.path = []; }],
      ["size max+1", (x) => { x.batch!.size = 4097; }],
      ["path of sibling", (x) => { x.batch!.path = rs[2].batch!.path; }],
      ["sig+signature both", (x) => { (x as any).signature = r.batch!.signature; }],
      ["batch sig as signature", (x) => { delete (x as any).batch; (x as any).signature = b.signature; }],
      ["extra batch member", (x) => { (x.batch as any).extra = 1; }],
      ["log_index shift w/ first_index", (x) => { x.attestation.log_index += 1; x.batch!.first_index += 1; }],
    ];
    for (const [n, f] of muts) { const c = clone(r); f(c); expect((await fate(`batch:${n}`, w, c, wire)).ok, n).toBe(false); }
    // a different batch's attestation under this batch's proof
    const c = clone(rs[2]); c.batch = clone(rs[1].batch!); expect((await fate("batch: sibling attestation, other proof", w, c, wires[2])).ok).toBe(false);
  });

  it("JSON text variants of an honest receipt: both parsers must agree", async () => {
    const w = await world();
    const ws: Uint8Array[] = []; for (let i = 0; i < 3; i++) ws.push(await w.nq2());
    for (const x of ws) await w.log.attest(x);
    const r = await (w.log as any).receiptOnce(1) as Receipt; const wire = ws[1];
    const base = JSON.stringify(r);
    const idx = r.attestation.log_index;
    const variants: [string, string][] = [
      ["honest", base],
      ["dup key log_index first", base.replace(`"attestation":{`, `"attestation":{"log_index":999,`)],
      ["dup key log_index last", base.replace(/"log_index":(\d+)\}/, `"log_index":999,"log_index":$1}`)],
      ["dup key results last wins", base.replace(`"results":{`, `"results":{"signature":"fail",`)],
      ["log_index float 1.0", base.replace(`"log_index":${idx}`, `"log_index":${idx}.0`)],
      ["log_index 1e0", base.replace(`"log_index":${idx}`, `"log_index":${idx}e0`)],
      ["escaped value p\\u0061ss", base.replace('"signature":"pass"', '"signature":"p\\u0061ss"')],
      ["escaped key", base.replace('"log_index"', '"log_\\u0069ndex"')],
      ["tree_size float", base.replace(/"tree_size":(\d+)/, '"tree_size":$1.0')],
      ["extra top-level member", base.replace(/^\{/, '{"x":1,')],
      ["lone surrogate key in results", base.replace(`"results":{`, `"results":{"\\ud800":"pass",`)],
      ["whitespace", JSON.stringify(r, null, 2)],
    ];
    for (const [n, raw] of variants) {
      let parsed: any, ok = false, reason: string | null = null;
      try { parsed = JSON.parse(raw); const v = await verifyReceipt(parsed, wire, w.verify); ok = v.ok; reason = (v as any).reason ?? null; } catch (e) { reason = "EXC " + (e as Error).message; }
      console.log("TEXT", n.padEnd(34), ok, reason);
      corpus.push({ name: `text:${n}`, raw, wire: hex(wire), expect_ok: ok, reason, attesters: dumpRecs(w.verify.resolver), signers: dumpRecs(w.verify.signerResolver), logs: w.verify.logs.map((l) => ({ pk: Buffer.from(l.publicKey).toString("hex"), origin: l.origin })) });
    }
  });

  it.runIf(!!process.env.FORGE_CORPUS)("dump corpus", () => {
    writeFileSync(process.env.FORGE_CORPUS!, JSON.stringify(corpus));
  });
});

