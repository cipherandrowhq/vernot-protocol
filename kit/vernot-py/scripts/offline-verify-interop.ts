// SPDX-License-Identifier: Apache-2.0
/**
 * Runs the TypeScript `vernot verify` command on saved files, for tests/test_offline_verify.py.
 *   npx tsx kit/vernot-py/scripts/offline-verify-interop.ts <empty dir>
 * Writes receipts, wires, trust files and anchor files into the folder, runs the command for each
 * case, and prints JSON: every case's arguments, exit code, stdout and stderr, plus verifyAnchor
 * results for recorded anchors (real TSA tokens and Rekor entries). The Python command must give
 * the same answers on the same files.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import V from "../../../test-vectors/anchor/vectors.json";
import RV from "../../../test-vectors/anchor/rekor.json";
import type { VernotJ } from "../../../src/vernot/core";
import { encodeVernotNQ2 } from "../../../src/vernot/encoderNQ";
import { StaticKeyResolver, type KeyRecord } from "../../../src/vernot/verifier";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../../../src/vernot/receipts/log";
import { blindRequestOf, blindStampRequest } from "../../../src/vernot/receipts/blind";
import { ANCHOR_TYPE, anchorDigest, buildOtsFile, verifyAnchor, type AnchorRecord, type AnchorStatement } from "../../../src/vernot/receipts/anchor";
import { REKOR_KEYS, REKOR_STAGING, importAnchorKey, type RekorEntry } from "../../../src/vernot/receipts/rekor";
import { signRecord, revocationEntry, buildFeed } from "../../../src/vernot/registryAuthority";
import { TransparencyLog, MemoryLogStore as FeedStore } from "../../../src/vernot/transparencyLog";
import type { Receipt } from "../../../src/vernot/receipts/attestation";
import { policyExt } from "../../../src/vernot/receipts/stampPolicy";
import { main } from "../../vernot-sdk/bin/vernot";

const ORIGIN = "receipts.example/vernot/v1";
const FEED_ORIGIN = "feed.example/revocations";
const tv = V as unknown as Record<string, string>;
const rv = RV as unknown as { pkcs8: string; entries: RekorEntry[] };
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const iso = (ms: number) => new Date(ms).toISOString();
const kp = (n: number) => { const k = ml_dsa44.keygen(new Uint8Array(32).fill(n)); return { ...k, keyId: createHash("sha256").update(k.publicKey).digest("hex") }; };
const rec = (k: ReturnType<typeof kp>): KeyRecord => ({ key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: "a", owner: "o",
  registered_at: "2026-12-01T00:00:00.000Z", expires_at: null, revoked_at: null });
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

async function realAnchor(st: AnchorStatement, names: string[], extra: Partial<AnchorRecord> = {}): Promise<AnchorRecord> {
  return { statement: st, digest: hex(await anchorDigest(st)), ots: null, created_at: "2026-12-04T09:16:06.000Z",
    tsa: names.map((n) => ({ name: n, url: "", nonce: tv.nonce, token: tv[`${n}.tsr`] })), ...extra };
}

async function run() {
  const dir = process.argv[2];
  if (!dir) throw new Error("usage: offline-verify-interop.ts <empty dir>");
  const put = (name: string, data: unknown) => {
    const p = join(dir, name);
    writeFileSync(p, typeof data === "string" || data instanceof Uint8Array ? data : JSON.stringify(data));
    return p;
  };

  const [sender, recipient, attester, logKey, registry, feedKey] = [0x71, 0x72, 0x73, 0x74, 0x75, 0x76].map(kp);
  let clock = Date.parse("2026-12-04T12:00:05.000Z");
  const now = () => clock;
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, checkpointReuseMs: 0, now, logKey,
    attester: new LocalAttester({ keyPair: attester, resolver: new StaticKeyResolver([rec(sender), rec(recipient)]), now }) });
  const msg = (content: string): VernotJ => ({ id: `req_${content.padEnd(12, "0").slice(0, 12)}`, type: "agent_message", content,
    confidence: null, metadata: {}, timestamp: "2026-12-04T12:00:00.000Z", signature: "" });
  const sign = (m: VernotJ) => encodeVernotNQ2(m, sender.secretKey, sender.publicKey, recipient.keyId);
  const wA = await sign(msg("alpha")), wB = await sign(msg("bravo")), wC = await sign(msg("charlie"));
  const rA = await log.attest(wA); clock += 1000;
  const rB = await log.attest(blindStampRequest(wB, sender.publicKey)); clock += 1000;
  const rC = await log.attest(wC); clock += 1000;
  const later = await log.checkpoint();
  const at = Date.parse(rA.attestation.attested_at);
  // A message with a compact (48-bit) id stamped blind before the id rule: blindStampRequest now refuses it,
  // but its receipt must still match its wire by digest, whatever the file is called.
  const wD = await sign({ ...msg("delta"), id: "req_0123456789ab" });
  clock += 1000;
  const rD = await log.attest(blindRequestOf(wD, sender.publicKey));

  const trust = {
    attester: { public_key: b64(attester.publicKey) },
    receipt_log: { public_key: b64url(logKey.publicKey), origin: ORIGIN },
    signers: [{ public_key: b64(sender.publicKey) }],
  };
  const T = put("trust.json", trust);

  // Signer records signed by the registry, one good and one with a broken signature.
  const stored = { key_id: sender.keyId, public_key_b64: b64(sender.publicKey), algorithm: "ML-DSA-44" as const, agent_id: "agent-1",
    owner: "owner-1", registered_at: "2026-12-01T00:00:00.000Z", expires_at: "2027-12-01T00:00:00.000Z", revoked_at: null };
  const signed = signRecord(stored as never, registry.secretKey, Date.parse("2026-12-04T11:00:00.000Z"));
  const badSigned = { ...signed, issued_at: "2026-12-04T11:00:01.000Z" };
  const regTrust = (s: unknown) => ({ ...trust, registry: { public_key: b64url(registry.publicKey) }, signers: [s] });

  // A revocation feed that revokes the sender as compromised from before the receipt.
  const feedClock = Date.parse("2026-12-05T08:00:00.000Z");
  const feedLog = new TransparencyLog(new FeedStore(), feedKey.secretKey, feedKey.publicKey, FEED_ORIGIN, () => feedClock);
  await feedLog.append(revocationEntry("aa".repeat(32), iso(feedClock - 7200_000), feedClock - 7200_000));
  await feedLog.append(revocationEntry(sender.keyId, iso(feedClock - 3600_000), feedClock - 3600_000, iso(at - 60_000)));
  const page1 = await buildFeed(feedLog, 0, 1);
  const page2 = await buildFeed(feedLog, 1);
  const feedTrust = { ...trust, revocation_log: { public_key: b64(feedKey.publicKey), origin: FEED_ORIGIN }, revocation_feed: [page1, page2] };
  const tamperedFeed = clone(feedTrust);
  tamperedFeed.revocation_feed[1].entries[0].entry = tamperedFeed.revocation_feed[1].entries[0].entry.replace("revocation", "revocatioN");

  // Registry snapshots (spec 12.4.1, draft), dated now so --max-age 1h holds while the Python side runs.
  const pinTrust = { ...trust, signers: [], registry: { public_key: b64url(registry.publicKey) }, revocation_log: { public_key: b64(feedKey.publicKey), origin: FEED_ORIGIN } };
  const PT = put("trust-pins.json", pinTrust);
  const realNow = Date.now();
  const snap = async (at: number, revokeSender: boolean) => {
    const l = new TransparencyLog(new FeedStore(), feedKey.secretKey, feedKey.publicKey, FEED_ORIGIN, () => at);
    await l.append(revocationEntry("aa".repeat(32), iso(at - 60_000), at - 60_000));
    if (revokeSender) await l.append(revocationEntry(sender.keyId, iso(at - 1000), at - 1000, iso(at - 86_400_000 * 400)));
    return { v: 1, signers: [signed], revocation_feed: [await buildFeed(l, 0, 1), await buildFeed(l, 1)] };
  };
  const fresh = await snap(realNow, false);
  const snapTamperedSigner = clone(fresh);
  snapTamperedSigner.signers[0].record.agent_id = "agent-2";
  const snapTamperedFeed = clone(fresh);
  snapTamperedFeed.revocation_feed[0].entries[0].entry = snapTamperedFeed.revocation_feed[0].entries[0].entry.replace("revocation", "revocatioN");
  const SN = put("snap-fresh.json", fresh);
  const S1H = ["--snapshot", SN, "--max-age", "1h"];

  // Anchors: real TSA tokens are bound to the recorded statement, so they can only fail to date our receipts.
  const ST: AnchorStatement = { type: ANCHOR_TYPE, checkpoints: ["vernot anchor test vector"] };
  const one = await realAnchor(ST, ["freetsa"]);
  const two = await realAnchor(ST, ["freetsa", "digicert"]);
  const ots = b64(buildOtsFile(new Uint8Array(Buffer.from(tv.digest, "hex")), [Buffer.from(tv["ots-a.bin"], "base64"), Buffer.from(tv["ots-b.bin"], "base64")]));
  const withOts = await realAnchor(ST, ["freetsa", "digicert"], { ots });
  const anchorKey = await importAnchorKey(rv.pkcs8);
  const withRekor = await realAnchor(ST, ["freetsa", "digicert"], { rekor: rv.entries[0] });
  const rekorTrust = { ...trust, rekor: { anchor_spki: b64(anchorKey.spki), rekor_key: REKOR_KEYS[REKOR_STAGING] } };
  const wrongRekorTrust = { ...trust, rekor: { anchor_spki: REKOR_KEYS[REKOR_STAGING], rekor_key: REKOR_KEYS[REKOR_STAGING] } };
  const tamperedA: Receipt = clone(rA);
  tamperedA.attestation.attested_at = iso(at - 60_000);
  const signer = (cs: number) => ({ ...trust, signers: [{ public_key: b64(sender.publicKey), revoked_at: iso(at + 3600_000), compromised_since: iso(cs) }] });

  // Folders.
  const rd = join(dir, "receipts"), wd = join(dir, "wires"), rd2 = join(dir, "only-missing");
  for (const d of [rd, wd, rd2]) mkdirSync(d);
  const tampered: Receipt = clone(rA);
  tampered.attestation.results = { ...tampered.attestation.results, extra: "pass" };
  writeFileSync(join(rd, "001.json"), JSON.stringify(rA));
  writeFileSync(join(rd, "002.json"), JSON.stringify(rB));
  writeFileSync(join(rd, "003.json"), JSON.stringify(rC));
  writeFileSync(join(rd, "004.json"), JSON.stringify(tampered));
  writeFileSync(join(rd, "005.json"), JSON.stringify(rC));
  writeFileSync(join(rd, "006.json"), "{not json");
  writeFileSync(join(rd, "notes.txt"), "ignored");
  writeFileSync(join(wd, "alpha.bin"), wA);
  writeFileSync(join(wd, "bravo.bin"), wB);
  writeFileSync(join(wd, "005.wire"), wA);
  writeFileSync(join(rd2, "001.json"), JSON.stringify(rA));
  writeFileSync(join(rd2, "003.json"), JSON.stringify(rC));
  const rd3 = join(dir, "compact-id"), wd3 = join(dir, "compact-id-wires");
  mkdirSync(rd3); mkdirSync(wd3);
  writeFileSync(join(rd3, "001.json"), JSON.stringify(rD));
  writeFileSync(join(wd3, "renamed.bin"), wD);
  const blindDir = join(dir, "blind-wires");
  mkdirSync(blindDir);
  writeFileSync(join(blindDir, "bravo.blind"), blindStampRequest(wB, sender.publicKey)); // a saved blind request matches by mu

  const A = put("a.json", rA), B = put("b.json", rB), C = put("c.json", rC), WA = put("a.wire", wA), WB = put("b.wire", wB), WC = put("c.wire", wC);
  const R = ["verify", "receipt"];
  // Stamp rules v2: receipts whose attestation carries the rules fingerprint, on a log of their own so the receipts above keep their positions.
  const plog = new ReceiptLog({ store: new MemoryLogStore(), origin: ORIGIN, checkpointReuseMs: 0, now, logKey,
    attester: new LocalAttester({ keyPair: attester, resolver: new StaticKeyResolver([rec(sender), rec(recipient)]), now }) });
  const POL = { max_bytes: 100_000, formats: ["NQ2"], signer_keys: [sender.keyId] };
  const TIGHT = { max_bytes: 10 };
  const wP = await sign(msg("policy1")), wQ = await sign(msg("policy2")), wT = await sign(msg("policy3"));
  const rP = await plog.attest(wP, { ext: policyExt(POL) }); clock += 1000;
  const rQ = await plog.attest(blindStampRequest(wQ, sender.publicKey), { ext: policyExt({ max_bytes: 2518 }) }); clock += 1000;
  const rT = await plog.attest(wT, { ext: policyExt(TIGHT) }); clock += 1000;
  const RP = put("pol.json", rP), RQ = put("polq.json", rQ), RT = put("polt.json", rT);
  const PR = put("rules.json", POL), PS = put("rules-settings.json", { stamp_rules: POL });

  const cases: Record<string, string[]> = {
    policy_ok_json: [...R, RP, "--wire", put("pol.wire", wP), "--trust", T, "--policy", PR, "--json"],
    policy_ok_settings: [...R, RP, "--wire", put("pol.wire", wP), "--trust", T, "--policy", PS],
    policy_blind_ok_json: [...R, RQ, "--wire", put("polq.wire", wQ), "--trust", T, "--policy", put("rules-b.json", { max_bytes: 2518 }), "--json"],
    policy_not_supplied_json: [...R, RP, "--wire", put("pol.wire", wP), "--trust", T, "--json"],
    policy_mismatch: [...R, RP, "--wire", put("pol.wire", wP), "--trust", T, "--policy", put("rules-other.json", { max_bytes: 5 })],
    policy_broken: [...R, RT, "--wire", put("polt.wire", wT), "--trust", T, "--policy", put("rules-tight.json", TIGHT)],
    policy_needs_wire_json: [...R, RP, "--trust", T, "--policy", PR, "--json"],
    policy_bad_file: [...R, RP, "--wire", put("pol.wire", wP), "--trust", T, "--policy", put("rules-bad.json", { regex: ".*" })],
    full_ok: [...R, A, "--wire", WA, "--trust", T],
    full_ok_json: [...R, A, "--wire", WA, "--trust", T, "--json"],
    blind_ok_json: [...R, B, "--wire", WB, "--trust", T, "--json"],
    blind_request_wire: [...R, B, "--wire", put("b.blind", blindStampRequest(wB, sender.publicKey)), "--trust", T, "--json"],
    tampered: [...R, put("t.json", tamperedA), "--wire", WA, "--trust", T],
    no_wire: [...R, C, "--trust", T],
    no_wire_warn: [...R, C, "--trust", T, "--warn-missing-wires"],
    no_wire_json: [...R, C, "--trust", T, "--json"],
    mismatch_json: [...R, A, "--wire", WC, "--trust", T, "--json"],
    revoked_before: [...R, A, "--wire", WA, "--trust", put("trust-rb.json", signer(at - 3600_000))],
    revoked_after: [...R, A, "--wire", WA, "--trust", put("trust-ra.json", signer(at + 3600_000))],
    revoked_before_no_wire: [...R, C, "--trust", put("trust-rb.json", signer(at - 3600_000))],
    unknown_signer: [...R, A, "--wire", WA, "--trust", put("trust-ns.json", { ...trust, signers: [] })],
    unknown_signer_no_wire: [...R, C, "--trust", put("trust-ns.json", { ...trust, signers: [] })],
    other_log: [...R, A, "--wire", WA, "--trust", put("trust-ol.json", { ...trust, receipt_log: { public_key: b64(feedKey.publicKey), origin: ORIGIN } })],
    revoked_attester_no_wire: [...R, C, "--trust", put("trust-rat.json", { ...trust, attester: { ...trust.attester, revoked_at: iso(at + 3600_000) } })],
    signed_record: [...R, A, "--wire", WA, "--trust", put("trust-sr.json", regTrust(signed)), "--json"],
    signed_record_bad: [...R, A, "--wire", WA, "--trust", put("trust-srb.json", regTrust(badSigned))],
    signed_record_no_registry: [...R, A, "--wire", WA, "--trust", put("trust-srn.json", { ...trust, signers: [signed] })],
    feed_revokes: [...R, A, "--wire", WA, "--trust", put("trust-feed.json", feedTrust), "--json"],
    feed_tampered: [...R, A, "--wire", WA, "--trust", put("trust-feed-bad.json", tamperedFeed)],
    feed_no_log: [...R, A, "--wire", WA, "--trust", put("trust-feed-nolog.json", { ...feedTrust, revocation_log: null })],
    snap_fresh: [...R, A, "--wire", WA, "--trust", PT, ...S1H, "--json"],
    snap_dir: ["verify", "dir", rd2, "--wires", wd, "--trust", PT, ...S1H, "--warn-missing-wires"],
    snap_stale: [...R, A, "--wire", WA, "--trust", PT, "--snapshot", put("snap-stale.json", await snap(realNow - 2 * 3600_000, false)), "--max-age", "1h"],
    snap_stale_longer_age: [...R, A, "--wire", WA, "--trust", PT, "--snapshot", put("snap-stale.json", await snap(realNow - 2 * 3600_000, false)), "--max-age", "1d"],
    snap_future: [...R, A, "--wire", WA, "--trust", PT, "--snapshot", put("snap-future.json", await snap(realNow + 3600_000, false)), "--max-age", "1h"],
    snap_tampered_signer: [...R, A, "--wire", WA, "--trust", PT, "--snapshot", put("snap-ts.json", snapTamperedSigner), "--max-age", "1h"],
    snap_tampered_feed: [...R, A, "--wire", WA, "--trust", PT, "--snapshot", put("snap-tf.json", snapTamperedFeed), "--max-age", "1h"],
    snap_wrong_log_key: [...R, A, "--wire", WA, "--trust", put("trust-pins-wl.json", { ...pinTrust, revocation_log: { public_key: b64(registry.publicKey), origin: FEED_ORIGIN } }), ...S1H],
    snap_wrong_registry: [...R, A, "--wire", WA, "--trust", put("trust-pins-wr.json", { ...pinTrust, registry: { public_key: b64(feedKey.publicKey) } }), ...S1H],
    snap_no_pins: [...R, A, "--wire", WA, "--trust", T, ...S1H],
    snap_revoked_after: [...R, A, "--wire", WA, "--trust", PT, "--snapshot", put("snap-rev.json", await snap(realNow, true)), "--max-age", "1h", "--json"],
    snap_no_max_age: [...R, A, "--wire", WA, "--trust", PT, "--snapshot", SN],
    snap_bad_max_age: [...R, A, "--wire", WA, "--trust", PT, "--snapshot", SN, "--max-age", "1w"],
    snap_unsigned_signer: [...R, A, "--wire", WA, "--trust", PT, "--snapshot", put("snap-us.json", { ...fresh, signers: [{ public_key: b64(sender.publicKey) }] }), "--max-age", "1h"],
    snap_with_trust_feed: [...R, A, "--wire", WA, "--trust", put("trust-pins-feed.json", { ...pinTrust, revocation_feed: [page1, page2] }), ...S1H],
    max_age_no_feed: [...R, A, "--wire", WA, "--trust", T, "--max-age", "1h"],
    max_age_trust_feed_stale: [...R, A, "--wire", WA, "--trust", put("trust-feed.json", feedTrust), "--max-age", "1h"],
    anchor_one_tsa_required: [...R, A, "--wire", WA, "--trust", T, "--anchors", put("anc-one.json", { anchors: [{ id: 1, ...one }] }), "--require-anchor"],
    anchor_one_tsa_soft: [...R, A, "--wire", WA, "--trust", T, "--anchors", put("anc-one.json", { anchors: [{ id: 1, ...one }] })],
    anchor_none_required: [...R, A, "--wire", WA, "--trust", T, "--require-anchor"],
    anchor_empty_required: [...R, A, "--wire", WA, "--trust", T, "--anchors", put("anc-empty.json", []), "--require-anchor", "--json"],
    anchor_other_statement: [...R, A, "--wire", WA, "--trust", T, "--anchors", put("anc-two.json", [two]), "--require-anchor", "--json"],
    anchor_with_ots: [...R, A, "--wire", WA, "--trust", T, "--anchors", put("anc-ots.json", { anchors: [{ id: 3, ...withOts }] }), "--require-anchor", "--json"],
    anchor_pins_one: [...R, A, "--wire", WA, "--trust", put("trust-pin.json", { ...trust, tsa_pins: ["52c54ba340885605314daa1857c8763b94087d05c636092938d4e2d1818e99b5"] }), "--anchors", put("anc-two.json", [two]), "--require-anchor"],
    anchor_min_one: [...R, A, "--wire", WA, "--trust", put("trust-min1.json", { ...trust, min_tsa: 1 }), "--anchors", put("anc-one.json", { anchors: [{ id: 1, ...one }] }), "--require-anchor"],
    anchor_rekor_missing: [...R, A, "--wire", WA, "--trust", put("trust-rekor.json", rekorTrust), "--anchors", put("anc-two.json", [two]), "--require-anchor"],
    anchor_rekor_ok: [...R, A, "--wire", WA, "--trust", put("trust-rekor.json", rekorTrust), "--anchors", put("anc-rekor.json", [withRekor]), "--require-anchor"],
    anchor_rekor_other_key: [...R, A, "--wire", WA, "--trust", put("trust-rekor-wrong.json", wrongRekorTrust), "--anchors", put("anc-rekor.json", [withRekor]), "--require-anchor"],
    dir_json: ["verify", "dir", rd, "--wires", wd, "--trust", T, "--json"],
    dir_text: ["verify", "dir", rd, "--wires", wd, "--trust", T],
    dir_anchors_text: ["verify", "dir", rd2, "--wires", wd, "--trust", T, "--anchors", put("anc-one.json", { anchors: [{ id: 1, ...one }] })],
    dir_only_missing: ["verify", "dir", rd2, "--wires", wd, "--trust", T],
    dir_only_missing_warn: ["verify", "dir", rd2, "--wires", wd, "--trust", T, "--warn-missing-wires"],
    dir_compact_blind_id: ["verify", "dir", rd3, "--wires", wd3, "--trust", T, "--json"],
    dir_blind_request: ["verify", "dir", rd, "--wires", blindDir, "--trust", T, "--json"],
    usage_no_wires: ["verify", "dir", rd, "--trust", T],
    usage_bogus: [...R, A, "--trust", T, "--bogus"],
    usage_no_trust: [...R, A],
    usage_missing_value: [...R, A, "--trust"],
    usage_wrong_cmd: ["check", "receipt", A, "--trust", T],
    trust_no_attester: [...R, A, "--trust", put("bad-trust.json", { receipt_log: trust.receipt_log })],
    trust_no_log: [...R, A, "--trust", put("bad-trust2.json", { attester: trust.attester })],
    trust_bad_key_id: [...R, A, "--trust", put("bad-trust3.json", { ...trust, attester: { ...trust.attester, key_id: "00" } })],
    trust_no_origin: [...R, A, "--trust", put("bad-trust4.json", { ...trust, receipt_log: { public_key: trust.receipt_log.public_key } })],
  };
  const results: Record<string, { args: string[]; code: number; out: string; err: string }> = {};
  for (const [name, args] of Object.entries(cases)) {
    const out: string[] = [], err: string[] = [];
    const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s) });
    results[name] = { args, code, out: out.join("\n"), err: err.join("\n") };
  }

  // verifyAnchor on recorded anchors.
  const check = async (r: AnchorRecord, pins?: string[], min?: number, rk?: { anchorSpki: Uint8Array; rekorKey?: string }) => {
    const v = await verifyAnchor(r, pins, min, rk);
    return { ok: v.ok, reason: v.reason ?? null, anchored_at: v.anchored_at ?? null, tsa: (v.tsa ?? []).map((t) => t.anchor_spki_sha256), ots: v.ots ?? null };
  };
  const st2: AnchorStatement = { type: ANCHOR_TYPE, checkpoints: ["other"] };
  const sectigo = await realAnchor(ST, ["freetsa", "sectigo", "digicert"]);
  const rk = { anchorSpki: anchorKey.spki, rekorKey: REKOR_KEYS[REKOR_STAGING] };
  const anchorChecks = {
    two: { rec: two, want: await check(two) },
    three: { rec: sectigo, want: await check(sectigo) },
    one: { rec: one, want: await check(one) },
    dup: { rec: { ...two, tsa: [two.tsa[0], two.tsa[0]] }, want: await check({ ...two, tsa: [two.tsa[0], two.tsa[0]] }) },
    edited: { rec: { ...two, statement: st2 }, want: await check({ ...two, statement: st2 }) },
    bad_nonce: { rec: { ...two, tsa: two.tsa.map((t) => ({ ...t, nonce: "99" })) }, want: await check({ ...two, tsa: two.tsa.map((t) => ({ ...t, nonce: "99" })) }) },
    with_ots: { rec: withOts, want: await check(withOts) },
    bad_ots: { rec: { ...withOts, ots: b64(new Uint8Array(40)) }, want: await check({ ...withOts, ots: b64(new Uint8Array(40)) }) },
    rekor_ok: { rec: withRekor, rekor: true, want: await check(withRekor, undefined, 2, rk) },
    rekor_missing: { rec: two, rekor: true, want: await check(two, undefined, 2, rk) },
    rekor_wrong_statement: { rec: { ...withRekor, statement: st2, digest: hex(await anchorDigest(st2)) }, rekor: true,
      want: await check({ ...withRekor, statement: st2, digest: hex(await anchorDigest(st2)) }, undefined, 2, rk) },
    malformed: { rec: { statement: null }, want: await check({ statement: null } as unknown as AnchorRecord) },
  };
  process.stdout.write(JSON.stringify({
    cases: results, anchor_checks: anchorChecks, anchor_spki: b64(anchorKey.spki), rekor_staging_key: REKOR_KEYS[REKOR_STAGING],
    attested_at: rA.attestation.attested_at, later_checkpoint: later, consistency_1_3: log.consistency(1, 3),
    receipt_a: rA, wire_a: b64(wA), trust,
  }));
}

run().catch((e) => { console.error(e); process.exit(1); });
