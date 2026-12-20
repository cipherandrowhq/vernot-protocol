// Audit round 3, retest 5 (R3V-01): checkAnchor runs the Rekor split-view audit without a consistency
// check, so anchors of two forks whose sizes interleave (A4, B5, A6) read as one growing log.
// Secure behaviour asserted: the victim on fork B is told "fork". Fails on 12e5a48.
// Rekor answers are simulated with a test-only Rekor key (RekorTrust.rekorKey), as the client allows.
import { describe, expect, it } from "vitest";
import V from "../../../test-vectors/anchor/vectors.json";
import { TransparencyLog, MemoryLogStore } from "../transparencyLog";
import { RevocationFeedClient, buildFeed } from "../registryAuthority";
import { ANCHOR_TYPE, anchorDigest, type AnchorRecord, type AnchorStatement } from "../receipts/anchor";
import { importAnchorKey, spkiPem, type RekorEntry } from "../receipts/rekor";
import { jcs } from "../jcs";

const T = Date.parse("2026-12-04T10:00:00.000Z");
const ORIGIN = "vernot.example/revocations";
const feedV = (V as unknown as { feed: Record<string, string> }).feed;
const te = new TextEncoder();
const b64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const entry = (k: string) => ({ type: "revocation", key_id: k.padEnd(64, "0").slice(0, 64), revoked_at: "2026-12-04T09:00:00.000Z" });
const honest = [0, 1, 2].map((i) => ({ type: "revocation", key_id: String(i).repeat(64), revoked_at: "2026-12-04T09:00:00.000Z" }));

function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (v: Uint8Array) => { let i = 0; while (i < v.length - 1 && v[i] === 0) i++; let x = v.subarray(i); if (x[0] & 0x80) x = new Uint8Array([0, ...x]); return [0x02, x.length, ...x]; };
  const body = [...int(raw.subarray(0, 32)), ...int(raw.subarray(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

async function fakeRekor() {
  const kp = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const spki = new Uint8Array((await crypto.subtle.exportKey("spki", kp.publicKey)) as ArrayBuffer);
  let index = 0;
  return {
    key: b64(spki),
    async log(artifact: Uint8Array, anchor: Awaited<ReturnType<typeof importAnchorKey>>, integratedTime: number): Promise<RekorEntry> {
      const digest = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", artifact as BufferSource)));
      const body = b64(te.encode(JSON.stringify({ apiVersion: "0.0.1", kind: "hashedrekord", spec: {
        signature: { content: b64(await anchor.sign(artifact)), publicKey: { content: b64(te.encode(spkiPem(anchor.spki))) } },
        data: { hash: { algorithm: "sha256", value: digest } } } })));
      const e = { body, integratedTime, logID: "ab".repeat(32), logIndex: index++ };
      const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey, te.encode(jcs(e)) as BufferSource));
      // A real Rekor uuid is the RFC 6962 leaf hash of the body.
      const leaf = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([0, ...Uint8Array.from(atob(body), (c) => c.charCodeAt(0))]) as BufferSource)));
      return { ...e, uuid: leaf, signedEntryTimestamp: b64(rawToDer(sig)) };
    },
  };
}

async function anchorKey() {
  const kp = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return importAnchorKey(b64(new Uint8Array((await crypto.subtle.exportKey("pkcs8", kp.privateKey)) as ArrayBuffer)));
}

async function rec(statement: AnchorStatement, rekor: RekorEntry, tsa: AnchorRecord["tsa"] = []): Promise<AnchorRecord> {
  return { statement, digest: hex(await anchorDigest(statement)), ots: null, rekor, created_at: "2026-12-04T10:00:01.000Z", tsa };
}

describe("R3V-01: Rekor audit in checkAnchor misses forks of different sizes (audit3v-1)", () => {
  it("reports a fork when the published anchors interleave two histories", async () => {
    const rk = await fakeRekor();
    const ak = await anchorKey();
    const trust = { anchorSpki: ak.spki, rekorKey: rk.key };
    const mk = async (tag: string, n: number) => {
      const l = TransparencyLog.fromSeed(new MemoryLogStore(), new Uint8Array(32).fill(7), ORIGIN, () => T + 30_000);
      for (const e of honest) await l.append(e);
      for (let i = 0; i < n; i++) await l.append(entry(`${tag}${i}`));
      return l;
    };
    // Fork A (everyone else) and fork B (the victim): same honest size-3 prefix, then different entries.
    const forkA = await mk("a", 3);
    const forkB = await mk("b", 2);
    const st = async (cp: string): Promise<AnchorStatement> => ({ type: ANCHOR_TYPE, checkpoints: [cp] });
    const st0: AnchorStatement = { type: ANCHOR_TYPE, checkpoints: [feedV.note] }; // honest size 3, TSA-stamped
    const stA4 = await st(await forkA.checkpoint(4));
    const stB5 = await st(await forkB.checkpoint(5));
    const stA6 = await st(await forkA.checkpoint(6));
    const t0 = Math.floor(T / 1000);
    const e0 = await rk.log(te.encode(jcs(st0)), ak, t0);
    const eA4 = await rk.log(te.encode(jcs(stA4)), ak, t0 + 10);
    const eB5 = await rk.log(te.encode(jcs(stB5)), ak, t0 + 20);
    const eA6 = await rk.log(te.encode(jcs(stA6)), ak, t0 + 30);
    const tsa = ["freetsa", "digicert"].map((n) => ({ name: n, url: "", nonce: "1122334455667788", token: feedV[`${n}.tsr`] }));
    const r0 = await rec(st0, e0, tsa);
    // The operator publishes every anchor it logged (the union), so nothing is "unpublished".
    const anchors = [r0, await rec(stA4, eA4), await rec(stB5, eB5), await rec(stA6, eA6)];
    const entries = [e0, eA4, eB5, eA6];

    const victim = new RevocationFeedClient(forkB.publicKey, ORIGIN, { now: () => T + 61_000 });
    expect(await victim.apply(await buildFeed(forkB, 0))).toMatchObject({ ok: true });
    // The operator serves whatever proofs it can; none links fork A's size 4 to fork B's size 5.
    const consistency = async (m: number, n: number) => (n === 5 ? forkB : forkA).consistencyProof(m, n);
    const r = await victim.checkAnchor(r0, await forkB.consistencyProof(3, 5), undefined, { trust, entries, anchors, consistency });
    // Today: { ok: true }. Size 4 (fork A) then 5 (fork B) then 6 (fork A) passes the "size never goes down" test.
    expect(r).toEqual({ ok: false, reason: "fork" });
  });

  it("passes an honest history that grows with valid consistency proofs, and needs the proofs", async () => {
    const rk = await fakeRekor();
    const ak = await anchorKey();
    const trust = { anchorSpki: ak.spki, rekorKey: rk.key };
    const l = TransparencyLog.fromSeed(new MemoryLogStore(), new Uint8Array(32).fill(7), ORIGIN, () => T + 30_000);
    for (const e of honest) await l.append(e);
    for (let i = 0; i < 3; i++) await l.append(entry(`h${i}`));
    const st0: AnchorStatement = { type: ANCHOR_TYPE, checkpoints: [feedV.note] };
    const st4: AnchorStatement = { type: ANCHOR_TYPE, checkpoints: [await l.checkpoint(4)] };
    const st6: AnchorStatement = { type: ANCHOR_TYPE, checkpoints: [await l.checkpoint(6)] };
    const t0 = Math.floor(T / 1000);
    const e0 = await rk.log(te.encode(jcs(st0)), ak, t0), e4 = await rk.log(te.encode(jcs(st4)), ak, t0 + 10), e6 = await rk.log(te.encode(jcs(st6)), ak, t0 + 20);
    const tsa = ["freetsa", "digicert"].map((n) => ({ name: n, url: "", nonce: "1122334455667788", token: feedV[`${n}.tsr`] }));
    const r0 = await rec(st0, e0, tsa);
    const anchors = [r0, await rec(st4, e4), await rec(st6, e6)];
    const c = new RevocationFeedClient(l.publicKey, ORIGIN, { now: () => T + 61_000 });
    expect(await c.apply(await buildFeed(l, 0))).toMatchObject({ ok: true });
    const consistency = (m: number, n: number) => l.consistencyProof(m, n);
    expect(await c.checkAnchor(r0, await l.consistencyProof(3, 6), undefined, { trust, entries: [e0, e4, e6], anchors, consistency })).toMatchObject({ ok: true });
    expect(await c.checkAnchor(r0, await l.consistencyProof(3, 6), undefined, { trust, entries: [e0, e4, e6], anchors })).toEqual({ ok: false, reason: "needs_consistency" });
    // A junk entry under the anchor key (bad signed entry timestamp) fails the audit instead of being skipped (R3V-03).
    const junk = { ...e4, signedEntryTimestamp: e6.signedEntryTimestamp };
    expect(await c.checkAnchor(r0, await l.consistencyProof(3, 6), undefined, { trust, entries: [e0, junk, e6], anchors, consistency })).toEqual({ ok: false, reason: "bad_entry" });
  });
});
