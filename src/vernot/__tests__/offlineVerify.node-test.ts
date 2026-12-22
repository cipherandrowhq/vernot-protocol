// `vernot verify` (kit/vernot-sdk/bin/vernot.ts): offline receipt checks from saved files.
//   npx vitest run -c vitest.state-node.config.mts src/vernot/__tests__/offlineVerify.node-test.ts
import { describe, expect, it, vi, beforeAll } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import V from "../../../test-vectors/anchor/vectors.json";
import { encodeVernotNQ2, generateMLDSA44KeyPair } from "../encoderNQ";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../receipts/log";
import { blindRequestOf, blindStampRequest } from "../receipts/blind";
import { ANCHOR_TYPE, type AnchorRecord } from "../receipts/anchor";
import type { Receipt } from "../receipts/attestation";
import type { VernotJ } from "../core";
import { main } from "../../../kit/vernot-sdk/bin/vernot";
import { signRecord, revocationEntry, buildFeed } from "../registryAuthority";
import { TransparencyLog, MemoryLogStore as FeedStore } from "../transparencyLog";

// Real TSA tokens are bound to a fixed digest (test-vectors/anchor). Anchors over our own test log
// use a stubbed TSA check that reports `tsa.at`; the real vector covers the TSA count rule.
const tsa = vi.hoisted(() => ({ stub: false, at: "", count: 2 }));
vi.mock("../receipts/anchor", async (orig) => {
  const m = await orig<typeof import("../receipts/anchor")>();
  return { ...m, verifyAnchor: async (...a: Parameters<typeof m.verifyAnchor>) => (tsa.stub
    ? (tsa.count >= (a[2] ?? 2) ? { ok: true, anchored_at: tsa.at, ots: null } : { ok: false, reason: "too_few_tsa", tsa: [] })
    : m.verifyAnchor(...a)) };
});

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const iso = (ms: number) => new Date(ms).toISOString();
type Kp = Awaited<ReturnType<typeof generateMLDSA44KeyPair>>;
const rec = (k: Kp): KeyRecord => ({ key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null });

let S: Awaited<ReturnType<typeof setup>>;
async function setup() {
  const [sender, recipient, attester, logKey] = await Promise.all([1, 2, 3, 4].map(() => generateMLDSA44KeyPair()));
  const t0 = Date.now();
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: "t/v1", checkpointReuseMs: 0,
    attester: new LocalAttester({ keyPair: attester, resolver: new StaticKeyResolver([rec(sender), rec(recipient)]) }), logKey });
  const msg = (content: string): VernotJ => ({ id: `req_${content.padEnd(12, "0").slice(0, 12)}`, type: "agent_message", content, confidence: null, metadata: {}, timestamp: iso(t0), signature: "" });
  const sign = (m: VernotJ) => encodeVernotNQ2(m, sender.secretKey, sender.publicKey, recipient.keyId);
  const wA = await sign(msg("alpha")), wB = await sign(msg("bravo")), wC = await sign(msg("charlie"));
  const rA = await log.attest(wA);                                         // full stamp
  const rB = await log.attest(blindStampRequest(wB, sender.publicKey));    // blind stamp: holds SHA-256(mu)
  const rC = await log.attest(wC);                                         // its wire is "lost"
  const trust = {
    attester: { public_key: b64(attester.publicKey) },
    receipt_log: { public_key: b64(logKey.publicKey), origin: "t/v1" },
    signers: [{ public_key: b64(sender.publicKey) }],
  };
  const dir = mkdtempSync(join(tmpdir(), "vernot-verify-"));
  const put = (name: string, data: unknown) => { const p = join(dir, name); writeFileSync(p, typeof data === "string" || data instanceof Uint8Array ? data : JSON.stringify(data)); return p; };
  return { sender, attester, log, wA, wB, wC, rA, rB, rC, trust, dir, put, t0 };
}

async function run(args: string[]) {
  const out: string[] = [], err: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

beforeAll(async () => { S = await setup(); });

describe("vernot verify receipt", () => {
  it("a good full receipt and a good blind receipt check out against their wires", async () => {
    const trust = S.put("trust.json", S.trust);
    const a = await run(["verify", "receipt", S.put("a.json", S.rA), "--wire", S.put("a.wire", S.wA), "--trust", trust]);
    expect(a.code).toBe(0);
    expect(a.out).toMatch(/^a\.json {2}ok {2}log_index 0/);
    // A blind receipt binds mu: the full wire you kept is turned into its blind request to check it.
    const b = await run(["verify", "receipt", S.put("b.json", S.rB), "--wire", S.put("b.wire", S.wB), "--trust", trust, "--json"]);
    expect(b.code).toBe(0);
    expect(JSON.parse(b.out)).toMatchObject({ status: "ok", blind: true, log_index: 1 });
  });

  it("a tampered receipt fails", async () => {
    const t: Receipt = JSON.parse(JSON.stringify(S.rA));
    t.attestation.attested_at = iso(Date.parse(t.attestation.attested_at) - 60_000);
    const r = await run(["verify", "receipt", S.put("t.json", t), "--wire", S.put("a2.wire", S.wA), "--trust", S.put("trust.json", S.trust)]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("bad_signature");
  });

  it("no wire: the receipt is valid but you cannot show what was signed", async () => {
    const args = ["verify", "receipt", S.put("c.json", S.rC), "--trust", S.put("trust.json", S.trust)];
    const r = await run(args);
    expect(r.code).toBe(1);
    expect(r.out).toContain("ok, wire missing");
    expect((await run([...args, "--warn-missing-wires"])).code).toBe(0);
  });

  it("a wire that does not match is a wire mismatch", async () => {
    const r = await run(["verify", "receipt", S.put("a3.json", S.rA), "--wire", S.put("c.wire", S.wC), "--trust", S.put("trust.json", S.trust), "--json"]);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out)).toMatchObject({ status: "wire mismatch", code: "message_mismatch" });
  });

  it("a revoked signer is judged at the receipt's time: compromised before it fails, after it passes", async () => {
    const at = Date.parse(S.rA.attestation.attested_at);
    const signer = (cs: number) => ({ ...S.trust, signers: [{ public_key: b64(S.sender.publicKey), revoked_at: iso(at + 3600_000), compromised_since: iso(cs) }] });
    const args = (t: unknown) => ["verify", "receipt", S.put("a4.json", S.rA), "--wire", S.put("a4.wire", S.wA), "--trust", S.put("trust-r.json", t)];
    const before = await run(args(signer(at - 3600_000)));
    expect(before.code).toBe(1);
    expect(before.out).toContain("signer_key_revoked");
    expect((await run(args(signer(at + 3600_000)))).code).toBe(0);
    // Same rule without the wire.
    const nw = await run(["verify", "receipt", S.put("c2.json", S.rC), "--trust", S.put("trust-r2.json", signer(at - 3600_000))]);
    expect(nw.out).toContain("signer_key_revoked");
  });

  it("an anchor with only one TSA token fails with --require-anchor and is only a note without it", async () => {
    tsa.stub = false;
    const one: AnchorRecord = { statement: { type: ANCHOR_TYPE, checkpoints: ["vernot anchor test vector"] }, digest: V.digest,
      tsa: [{ name: "freetsa", url: "https://freetsa.org/tsr", nonce: V.nonce, token: V["freetsa.tsr"] }], ots: null, created_at: "2026-12-04T09:16:05Z" };
    const anchors = S.put("anchors-one.json", { anchors: [{ id: 1, ...one }] });
    const base = ["verify", "receipt", S.put("a5.json", S.rA), "--wire", S.put("a5.wire", S.wA), "--trust", S.put("trust.json", S.trust), "--anchors", anchors];
    const req = await run([...base, "--require-anchor"]);
    expect(req.code).toBe(1);
    expect(req.out).toContain("anchor_too_few_tsa");
    const soft = await run(base);
    expect(soft.code).toBe(0);
    expect(soft.out).toContain("anchor not checked: too_few_tsa");
    // With no anchors at all, --require-anchor says unanchored.
    expect((await run([...base.slice(0, -2), "--require-anchor"])).out).toContain("unanchored");
  });

  it("dates a receipt by an anchor of its own checkpoint, or of a later one with a consistency proof", async () => {
    tsa.stub = true;
    tsa.at = iso(Date.parse(S.rA.attestation.attested_at) + 600_000);
    const later = await S.log.checkpoint(); // size 3, holds all three receipts
    const rec = (id: number, notes: string[]): AnchorRecord & { id: number } => ({ id, statement: { type: ANCHOR_TYPE, checkpoints: notes }, digest: "ab".repeat(32), tsa: [], ots: null, created_at: tsa.at });
    const base = ["verify", "receipt", S.put("a6.json", S.rA), "--wire", S.put("a6.wire", S.wA), "--trust", S.put("trust.json", S.trust), "--require-anchor", "--json"];
    const own = await run([...base, "--anchors", S.put("anc-own.json", { anchors: [rec(7, [S.rA.checkpoint])] })]);
    expect(JSON.parse(own.out)).toMatchObject({ status: "ok", anchor: { ok: true, anchor_id: 7, anchored_at: tsa.at } });
    // A later checkpoint needs the consistency proof from the receipt's tree size to the anchored one.
    const noProof = await run([...base, "--anchors", S.put("anc-later.json", { anchors: [rec(8, [later])] })]);
    expect(JSON.parse(noProof.out)).toMatchObject({ status: "anchor_bad_inclusion" });
    const withProof = await run([...base, "--anchors", S.put("anc-later-p.json", { anchors: [rec(8, [later])], proofs: [{ from: 1, to: 3, hashes: S.log.consistency(1, 3) }] })]);
    expect(JSON.parse(withProof.out)).toMatchObject({ status: "ok", anchor: { ok: true, anchor_id: 8 } });
    tsa.stub = false;
  });
});

describe("vernot verify after a key revocation (P2-2)", () => {
  it("an anchor dated before the attester revocation keeps the receipt; one dated after does not", async () => {
    tsa.stub = true;
    const at = Date.parse(S.rA.attestation.attested_at);
    const trust = { ...S.trust, attester: { ...S.trust.attester, revoked_at: iso(at + 2 * 3600_000) } };
    const rec = (id: number): AnchorRecord & { id: number } => ({ id, statement: { type: ANCHOR_TYPE, checkpoints: [S.rA.checkpoint] }, digest: "ab".repeat(32), tsa: [], ots: null, created_at: tsa.at });
    for (const [name, wire] of [["full", ["--wire", S.put("rv.wire", S.wA)]], ["no wire", []]] as const) {
      const base = ["verify", "receipt", S.put("rv.json", S.rA), ...wire, "--trust", S.put("trust-rv.json", trust), "--json"];
      expect(JSON.parse((await run(base)).out), name).toMatchObject({ status: "unanchored_after_revocation" });
      tsa.at = iso(at + 600_000);
      const before = JSON.parse((await run([...base, "--anchors", S.put("anc-rv1.json", { anchors: [rec(9)] })])).out);
      expect(before, name).toMatchObject({ status: name === "full" ? "ok" : "ok, wire missing", anchor: { ok: true, anchor_id: 9 } });
      tsa.at = iso(at + 2 * 3600_000);
      expect(JSON.parse((await run([...base, "--anchors", S.put("anc-rv2.json", { anchors: [rec(9)] })])).out), name).toMatchObject({ status: "unanchored_after_revocation" });
    }
    tsa.stub = false;
  });
});

describe("vernot verify: revocation rescue rules", () => {
  it("a rescue needs two TSAs even with min_tsa 1, and reports the anchor's time as trusted_time", async () => {
    tsa.stub = true;
    const at = Date.parse(S.rA.attestation.attested_at);
    const trust = { ...S.trust, min_tsa: 1, attester: { ...S.trust.attester, revoked_at: iso(at + 2 * 3600_000) } };
    const anc = S.put("anc-r2.json", { anchors: [{ id: 9, statement: { type: ANCHOR_TYPE, checkpoints: [S.rA.checkpoint] }, digest: "ab".repeat(32), tsa: [], ots: null, created_at: "" }] });
    tsa.at = iso(at + 600_000);
    for (const [name, wire] of [["full", ["--wire", S.put("r2.wire", S.wA)]], ["no wire", []]] as const) {
      const base = ["verify", "receipt", S.put("r2.json", S.rA), ...wire, "--anchors", anc, "--json"];
      tsa.count = 1;
      const plain = JSON.parse((await run([...base, "--trust", S.put("trust-r2p.json", { ...S.trust, min_tsa: 1 })])).out);
      expect(plain, name).toMatchObject({ anchor: { ok: true } });
      expect(JSON.parse((await run([...base, "--trust", S.put("trust-r2.json", trust)])).out), name).toMatchObject({ status: "unanchored_after_revocation" });
      tsa.count = 2;
      const r = JSON.parse((await run([...base, "--trust", S.put("trust-r2.json", trust)])).out);
      expect(r, name).toMatchObject({ status: name === "full" ? "ok" : "ok, wire missing", trusted_time: tsa.at });
    }
    tsa.stub = false;
  });

  it("a checkpoint at or after the log key's revocation is log_revoked with or without the wire", async () => {
    const trust = { ...S.trust, receipt_log: { ...S.trust.receipt_log, revoked_at: S.rA.attestation.attested_at } };
    for (const wire of [["--wire", S.put("lr.wire", S.wA)], []]) {
      const out = JSON.parse((await run(["verify", "receipt", S.put("lr.json", S.rA), ...wire, "--trust", S.put("trust-lr.json", trust), "--json"])).out);
      expect(out).toMatchObject({ status: "log_revoked" });
    }
  });
});

describe("vernot verify dir", () => {
  it("prints one status per receipt, matching wires by digest (SHA-256 of mu for blind stamps)", async () => {
    const root = mkdtempSync(join(tmpdir(), "vernot-dir-"));
    const rd = join(root, "receipts"), wd = join(root, "wires");
    mkdirSync(rd); mkdirSync(wd);
    const tampered: Receipt = JSON.parse(JSON.stringify(S.rA));
    tampered.attestation.results = { ...tampered.attestation.results, extra: "pass" };
    writeFileSync(join(rd, "001.json"), JSON.stringify(S.rA));
    writeFileSync(join(rd, "002.json"), JSON.stringify(S.rB));
    writeFileSync(join(rd, "003.json"), JSON.stringify(S.rC));
    writeFileSync(join(rd, "004.json"), JSON.stringify(tampered));
    writeFileSync(join(rd, "005.json"), JSON.stringify({ ...S.rC })); // a wire saved under its name that is not its wire
    writeFileSync(join(wd, "alpha.bin"), S.wA);
    writeFileSync(join(wd, "bravo.bin"), S.wB);                       // the full wire, for a blind receipt
    writeFileSync(join(wd, "005.wire"), S.wA);
    const trust = S.put("trust.json", S.trust);
    const r = await run(["verify", "dir", rd, "--wires", wd, "--trust", trust, "--json"]);
    expect(r.code).toBe(1);
    const j = JSON.parse(r.out);
    expect(j.results.map((x: { file: string; status: string }) => `${x.file} ${x.status}`)).toEqual([
      "001.json ok", "002.json ok", "003.json ok, wire missing", "004.json bad_signature", "005.json wire mismatch",
    ]);
    expect(j.results[1]).toMatchObject({ wire: "bravo.bin", blind: true });
    expect(j.summary).toEqual({ total: 5, ok: 2, wire_missing: 1, wire_mismatch: 1, failed: 1, anchored: 0 });

    // Only missing wires: exit 1, or 0 with --warn-missing-wires.
    const rd2 = join(root, "only-missing");
    mkdirSync(rd2);
    writeFileSync(join(rd2, "001.json"), JSON.stringify(S.rA));
    writeFileSync(join(rd2, "003.json"), JSON.stringify(S.rC));
    const txt = await run(["verify", "dir", rd2, "--wires", wd, "--trust", trust]);
    expect(txt.code).toBe(1);
    expect(txt.out).toContain("2 receipts: 1 ok, 1 wire missing, 0 wire mismatch, 0 failed");
    expect((await run(["verify", "dir", rd2, "--wires", wd, "--trust", trust, "--warn-missing-wires"])).code).toBe(0);
  });

  it("still matches a receipt for a compact-id blind stamp to its wire, whatever the file is called", async () => {
    const wD = await encodeVernotNQ2({ id: "req_0123456789ab", type: "agent_message", content: "delta", confidence: null, metadata: {}, timestamp: iso(S.t0), signature: "" } as VernotJ,
      S.sender.secretKey, S.sender.publicKey, S.sender.keyId);
    expect(() => blindStampRequest(wD, S.sender.publicKey)).toThrow(/^blind_low_entropy_id/); // new stamps are refused
    const rD = await S.log.attest(blindRequestOf(wD, S.sender.publicKey));                    // one stamped before the rule
    const root = mkdtempSync(join(tmpdir(), "vernot-compact-"));
    const rd = join(root, "receipts"), wd = join(root, "wires");
    mkdirSync(rd); mkdirSync(wd);
    writeFileSync(join(rd, "001.json"), JSON.stringify(rD));
    writeFileSync(join(wd, "renamed.bin"), wD);
    const r = await run(["verify", "dir", rd, "--wires", wd, "--trust", S.put("trust.json", S.trust), "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).results[0]).toMatchObject({ status: "ok", wire: "renamed.bin", blind: true });
  });

  it("refuses bad usage and a trust file without the keys it needs", async () => {
    expect((await run(["verify", "dir", "x", "--trust", S.put("trust.json", S.trust)])).code).toBe(2);
    const bad = await run(["verify", "receipt", S.put("a7.json", S.rA), "--trust", S.put("bad-trust.json", { receipt_log: S.trust.receipt_log })]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("no attester key");
    expect((await run(["verify", "receipt", "a.json", "--trust", "t.json", "--bogus"])).code).toBe(2);
  });
});

describe("requireWitness fails closed", () => {
  it("refuses a receipt whose checkpoint has no cosignature from the required witness", async () => {
    const { loadTrust, verifyOne } = await import("../receipts/offlineVerify");
    const { ed25519 } = await import("@noble/curves/ed25519.js");
    const { SIG_COSIG_ED25519, ed25519CosigMessage, noteKeyId, splitNote, withCosignatures } = await import("../receipts/witness");
    const seed = new Uint8Array(32).fill(21), pub = ed25519.getPublicKey(seed), name = "witness.test/w1";
    const witness = { name, type: SIG_COSIG_ED25519, publicKey: pub };
    const trust = await loadTrust(S.trust);
    expect((await verifyOne(S.rA, S.wA, trust)).status).toBe("ok");
    const refused = await verifyOne(S.rA, S.wA, trust, { requireWitness: { witnesses: [witness], quorum: 1 } });
    expect(refused).toMatchObject({ status: "witness_missing", code: "witness_missing" });
    // With a valid cosignature on the same checkpoint it passes.
    const body = splitNote(S.rA.checkpoint)!.body;
    const time = Math.floor(Date.now() / 1000);
    const blob = new Uint8Array(76);
    blob.set(noteKeyId(name, SIG_COSIG_ED25519, pub)); new DataView(blob.buffer).setBigUint64(4, BigInt(time));
    blob.set(ed25519.sign(ed25519CosigMessage(`${body.split("\n").slice(0, 3).join("\n")}\n`, time), seed), 12);
    const signed = { ...S.rA, checkpoint: withCosignatures(S.rA.checkpoint, [`— ${name} ${b64(blob)}`]) };
    expect((await verifyOne(signed, S.wA, trust, { requireWitness: { witnesses: [witness], quorum: 1 } })).status).toBe("ok");
  });
});

describe("vernot verify --require-witness", () => {
  it("exits 1 with witness_missing without the cosignature, and rejects bad flag values with exit 2", async () => {
    const { ed25519 } = await import("@noble/curves/ed25519.js");
    const { SIG_COSIG_ED25519, noteKeyId } = await import("../receipts/witness");
    const pub = ed25519.getPublicKey(new Uint8Array(32).fill(21)), name = "witness.test/w1";
    const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
    const vkey = `${name}+${hex(noteKeyId(name, SIG_COSIG_ED25519, pub))}+${Buffer.from([SIG_COSIG_ED25519, ...pub]).toString("base64")}`;
    const trust = S.put("trust-w.json", S.trust);
    const base = ["verify", "receipt", S.put("w.json", S.rA), "--wire", S.put("w.wire", S.wA), "--trust", trust, "--json"];
    const ok = await run(base);
    expect(ok.code).toBe(0);
    const refused = await run([...base, "--require-witness", vkey]);
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.out)).toMatchObject({ status: "witness_missing" });
    expect((await run([...base, "--require-witness", "not-a-key"])).code).toBe(2);
    expect((await run([...base, "--require-witness", vkey, "--witness-quorum", "2"])).code).toBe(2);
    expect((await run([...base, "--witness-quorum", "1"])).code).toBe(2);
  });
});

describe("registry snapshot fails closed (--snapshot, --max-age)", () => {
  type Snap = { v: 1; signers: ReturnType<typeof signRecord>[]; revocation_feed: Awaited<ReturnType<typeof buildFeed>>[] };
  let K: { registry: Kp; feedKey: Kp; other: Kp };
  beforeAll(async () => {
    const [registry, feedKey, other] = await Promise.all([1, 2, 3].map(() => generateMLDSA44KeyPair()));
    K = { registry, feedKey, other };
  });
  const stored = () => ({ key_id: S.sender.keyId, public_key_b64: b64(S.sender.publicKey), algorithm: "ML-DSA-44" as const, agent_id: "agent-1",
    owner: "owner-1", registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null });
  const pins = (reg = K.registry, feed = K.feedKey) => ({ attester: S.trust.attester, receipt_log: S.trust.receipt_log,
    registry: { public_key: b64(reg.publicKey) }, revocation_log: { public_key: b64(feed.publicKey), origin: "feed.test/revocations" } });
  /** A snapshot pulled at `at` (ms), revoking `revoke` keys with compromised_since. */
  async function snapshot(at: number, revoke: Array<{ key_id: string; since: number }> = [], pageSize = 500): Promise<Snap> {
    const log = new TransparencyLog(new FeedStore(), K.feedKey.secretKey, K.feedKey.publicKey, "feed.test/revocations", () => at);
    await log.append(revocationEntry("aa".repeat(32), iso(at - 60_000), at - 60_000));
    for (const r of revoke) await log.append(revocationEntry(r.key_id, iso(r.since), at - 1000, iso(r.since)));
    const pages = [];
    for (let since = 0; ; since += pageSize) { const p = await buildFeed(log, since, pageSize); pages.push(p); if (since + pageSize >= await log.size()) break; }
    return { v: 1, signers: [signRecord(stored() as never, K.registry.secretKey, at)], revocation_feed: pages };
  }
  const verify = (snap: unknown, trust: unknown, extra: string[] = ["--max-age", "1h"]) =>
    run(["verify", "receipt", S.put("sa.json", S.rA), "--wire", S.put("sa.wire", S.wA), "--trust", S.put("trust-pins.json", trust), "--snapshot", S.put("snap.json", snap), ...extra]);

  it("a fresh snapshot, paged, verifies the receipt with no plain signer record", async () => {
    const r = await verify(await snapshot(Date.now(), [], 1), pins(), ["--max-age", "1h", "--json"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ status: "ok" });
    expect(Date.now() - Date.parse(JSON.parse(r.out).feed_checked_at)).toBeLessThan(60_000);
  });

  it("stale: a snapshot older than --max-age is refused with exit 2, and accepted under a longer max age", async () => {
    const old = await snapshot(Date.now() - 2 * 3600_000);
    const r = await verify(old, pins());
    expect(r.code).toBe(2);
    expect(r.err).toBe("snapshot: revocation_feed refused, older than the max age (stale_checkpoint)");
    expect((await verify(old, pins(), ["--max-age", "3h"])).code).toBe(0);
    // Dated in the future is refused too.
    expect((await verify(await snapshot(Date.now() + 3600_000), pins())).err).toContain("bad_checkpoint_time");
  });

  it("tampered: an edited signer record or feed entry is refused, not skipped", async () => {
    const s1 = await snapshot(Date.now());
    s1.signers[0].record.expires_at = "2099-01-01T00:00:00.000Z";
    const a = await verify(s1, pins());
    expect(a.code).toBe(2);
    expect(a.err).toBe("snapshot: signer 0: registry signature does not check out");
    const s2 = await snapshot(Date.now());
    s2.revocation_feed[0].entries[0].entry = s2.revocation_feed[0].entries[0].entry.replace("revocation", "revocatioN");
    const b = await verify(s2, pins());
    expect(b.code).toBe(2);
    expect(b.err).toBe("snapshot: revocation_feed does not check out (not_included)");
    const s3 = await snapshot(Date.now());
    s3.revocation_feed[0].entries.pop();
    expect((await verify(s3, pins())).err).toBe("snapshot: revocation_feed does not check out (missing_entries)");
  });

  it("wrong key: a snapshot signed by keys other than the pinned ones is refused", async () => {
    const s = await snapshot(Date.now());
    const a = await verify(s, pins(K.registry, K.other));
    expect(a.code).toBe(2);
    expect(a.err).toBe("snapshot: revocation_feed refused, checkpoint not signed by the pinned revocation log key (bad_checkpoint)");
    const b = await verify(s, pins(K.other, K.feedKey));
    expect(b.code).toBe(2);
    expect(b.err).toBe("snapshot: signer 0: registry signature does not check out");
    const c = await verify(s, { ...pins(), registry: null });
    expect(c.err).toBe("snapshot: trust.json must pin the registry and revocation_log keys");
  });

  it("revoked after: a later snapshot that carries the revocation fails the receipt; the older one goes stale", async () => {
    const at = Date.parse(S.rA.attestation.attested_at);
    const before = await snapshot(Date.now());
    expect((await verify(before, pins())).code).toBe(0);
    const after = await snapshot(Date.now(), [{ key_id: S.sender.keyId, since: at - 60_000 }]);
    const r = await verify(after, pins());
    expect(r.code).toBe(1);
    expect(r.out).toContain("signer_key_revoked");
    // Compromised only after the receipt: still good (judged at the receipt's time).
    expect((await verify(await snapshot(Date.now(), [{ key_id: S.sender.keyId, since: Date.now() }]), pins())).code).toBe(0);
    // The attester key is a registry record: its revocation in the feed reaches the attester too.
    const att = await verify(await snapshot(Date.now(), [{ key_id: S.attester.keyId, since: at - 60_000 }]), pins());
    expect(att.code).toBe(1);
    expect(att.out).toContain("key_revoked");
  });

  it("refuses a snapshot without --max-age, a bad --max-age, and --max-age with no feed to date", async () => {
    const s = await snapshot(Date.now());
    expect((await verify(s, pins(), [])).err).toBe("--snapshot needs --max-age (for example --max-age 24h): an undated snapshot cannot fail closed");
    expect((await verify(s, pins(), ["--max-age", "soon"])).err).toBe("--max-age must be a positive duration such as 90m, 24h or 7d");
    expect((await verify(s, pins(), ["--max-age", "0h"])).code).toBe(2);
    const t = await run(["verify", "receipt", S.put("sb.json", S.rA), "--trust", S.put("trust-plain.json", S.trust), "--max-age", "1h"]);
    expect(t.code).toBe(2);
    expect(t.err).toBe("max age: trust.json has no revocation_feed to date");
    // --max-age alone dates a feed kept inside trust.json.
    const inTrust = { ...pins(), signers: S.trust.signers, revocation_feed: (await snapshot(Date.now() - 2 * 3600_000)).revocation_feed };
    const u = await run(["verify", "receipt", S.put("sc.json", S.rA), "--wire", S.put("sc.wire", S.wA), "--trust", S.put("trust-feed.json", inTrust), "--max-age", "1h"]);
    expect(u.err).toBe("trust.json: revocation_feed refused, older than the max age (stale_checkpoint)");
  });

  it("vernot snapshot pull pages the feed, fetches signed records, checks them and writes the file", async () => {
    const s = await snapshot(Date.now(), [{ key_id: "bb".repeat(32), since: Date.now() - 5000 }], 1);
    const tail = { ...s.revocation_feed[1], entries: [], consistency: [], since: 2 };
    const calls: string[] = [];
    const fake = (async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push(url);
      const u = new URL(url);
      if (u.pathname === "/api/vernot/revocations") {
        if (init?.headers?.["X-API-Key"] !== "k") return new Response("no", { status: 401 });
        const since = Number(u.searchParams.get("since"));
        return Response.json(s.revocation_feed.find((p) => p.since === since) ?? tail);
      }
      if (u.pathname === `/api/vernot/public-keys/${S.sender.keyId}`) return Response.json(s.signers[0]);
      return new Response("nf", { status: 404 });
    }) as unknown as typeof fetch;
    const out = join(S.dir, `pulled-${Date.now()}.json`);
    const trust = S.put("trust-pull.json", pins());
    const lines: string[] = [], errs: string[] = [];
    const io = { out: (x: string) => lines.push(x), err: (x: string) => errs.push(x) };
    const env = { VERNOT_API_KEY: "k", VERNOT_API_URL: "https://api.test" };
    const code = await main(["snapshot", "pull", "--trust", trust, "--signer", S.sender.keyId, "--out", out], io, { env, fetch: fake });
    expect(errs).toEqual([]);
    expect(code).toBe(0);
    expect(lines[0]).toMatch(/^saved registry snapshot dated .*: 2 revocations, 1 signer record: /);
    expect(calls.filter((c) => c.includes("/revocations")).length).toBe(3); // two pages, then an empty one
    expect((await run(["verify", "receipt", S.put("sd.json", S.rA), "--wire", S.put("sd.wire", S.wA), "--trust", trust, "--snapshot", out, "--max-age", "1h"])).code).toBe(0);
    // A pull whose answers do not verify under the pins writes nothing.
    const bad = join(S.dir, `pulled-bad-${Date.now()}.json`);
    const e2: string[] = [];
    const c2 = await main(["snapshot", "pull", "--trust", S.put("trust-pull-other.json", pins(K.other, K.feedKey)), "--signer", S.sender.keyId, "--out", bad],
      { out: () => {}, err: (x) => e2.push(x) }, { env, fetch: fake });
    expect(c2).toBe(1);
    expect(e2[0]).toBe("pulled snapshot refused: snapshot: signer 0: registry signature does not check out");
    expect(() => readFileSync(bad)).toThrow();
    expect((await main(["snapshot", "pull", "--trust", trust], { out: () => {}, err: () => {} }, { env: {}, fetch: fake }))).toBe(2);
  });
});

describe("vernot verify receipt --policy (stamp rules v2)", () => {
  const RULES = { max_bytes: 100_000, formats: ["NQ2"] };
  const stamped = async (rules: object) => {
    const { policyExt } = await import("../receipts/stampPolicy");
    const w = await encodeVernotNQ2({ id: `req_pol${Math.random().toString(36).slice(2, 11)}`, type: "agent_message", content: "policy", confidence: null, metadata: {}, timestamp: iso(S.t0), signature: "" } as VernotJ,
      S.sender.secretKey, S.sender.publicKey, S.sender.keyId);
    const r = await S.log.attest(w, { ext: policyExt(rules) });
    return { w, r };
  };

  it("shows the policy as ok when the rules match, and says what it re-ran", async () => {
    const { w, r } = await stamped(RULES);
    const trust = S.put("trust.json", S.trust);
    const res = await run(["verify", "receipt", S.put("p1.json", r), "--wire", S.put("p1.wire", w), "--trust", trust, "--policy", S.put("rules.json", RULES), "--json"]);
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out)).toMatchObject({ status: "ok", policy: { policy: "ok", checked: ["formats", "max_bytes"], unchecked: [] } });
    // The portal's settings shape works too.
    expect((await run(["verify", "receipt", S.put("p1.json", r), "--wire", S.put("p1.wire", w), "--trust", trust, "--policy", S.put("settings.json", { stamp_rules: RULES })])).code).toBe(0);
  });

  it("without --policy it reports not_supplied and still passes; with other rules it fails", async () => {
    const { w, r } = await stamped(RULES);
    const trust = S.put("trust.json", S.trust);
    const plain = await run(["verify", "receipt", S.put("p2.json", r), "--wire", S.put("p2.wire", w), "--trust", trust, "--json"]);
    expect(plain.code).toBe(0);
    expect(JSON.parse(plain.out).policy.policy).toBe("not_supplied");
    const other = await run(["verify", "receipt", S.put("p2.json", r), "--wire", S.put("p2.wire", w), "--trust", trust, "--policy", S.put("other.json", { max_bytes: 5 })]);
    expect(other.code).toBe(1);
    expect(other.out).toMatch(/policy_mismatch/);
  });

  it("fails a receipt whose wire the rules would have refused", async () => {
    const tight = { max_bytes: 10 };
    const { w, r } = await stamped(tight);
    const res = await run(["verify", "receipt", S.put("p3.json", r), "--wire", S.put("p3.wire", w), "--trust", S.put("trust.json", S.trust), "--policy", S.put("tight.json", tight)]);
    expect(res.code).toBe(1);
    expect(res.out).toMatch(/policy_rule_broken/);
  });

  it("a blind stamp's size rule is judged on the blind request, not the full wire", async () => {
    const { policyExt } = await import("../receipts/stampPolicy");
    const rules = { max_bytes: 2518 }; // exactly a blind request; a full NQ2 wire is bigger
    const w = await encodeVernotNQ2({ id: "req_blindpol001", type: "agent_message", content: "blind policy", confidence: null, metadata: {}, timestamp: iso(S.t0), signature: "" } as VernotJ,
      S.sender.secretKey, S.sender.publicKey, S.sender.keyId);
    const r = await S.log.attest(blindStampRequest(w, S.sender.publicKey), { ext: policyExt(rules) });
    const res = await run(["verify", "receipt", S.put("pb.json", r), "--wire", S.put("pb.wire", w), "--trust", S.put("trust.json", S.trust), "--policy", S.put("pb-rules.json", rules), "--json"]);
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out).policy.policy).toBe("ok");
  });

  it("refuses a bad policy file, and an old receipt shows nothing about policy", async () => {
    const trust = S.put("trust.json", S.trust);
    const bad = await run(["verify", "receipt", S.put("a.json", S.rA), "--wire", S.put("a.wire", S.wA), "--trust", trust, "--policy", S.put("bad.json", { regex: ".*" })]);
    expect(bad.code).toBe(2);
    expect(bad.err).toMatch(/--policy: Unknown rule/);
    const old = await run(["verify", "receipt", S.put("a.json", S.rA), "--wire", S.put("a.wire", S.wA), "--trust", trust, "--policy", S.put("r.json", RULES), "--json"]);
    expect(old.code).toBe(0);
    expect(JSON.parse(old.out).policy).toBeUndefined();
  });
});
