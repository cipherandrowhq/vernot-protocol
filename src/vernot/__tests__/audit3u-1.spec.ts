// Audit round 3, retest 4 (PRO-04 residual): checkAnchor has no recency bound, so an operator that
// forks the feed after an anchor can keep a client "anchored" by serving only pre-fork anchors.
// Secure behaviour asserted: an anchor far older than the client's checkpoint is not reported as ok.
// Fails on b22c798. Uses the recorded TSA tokens in test-vectors/anchor/vectors.json.
import { describe, expect, it } from "vitest";
import V from "../../../test-vectors/anchor/vectors.json";
import { TransparencyLog, MemoryLogStore } from "../transparencyLog";
import { RevocationFeedClient, buildFeed } from "../registryAuthority";
import { ANCHOR_TYPE, anchorDigest, type AnchorRecord } from "../receipts/anchor";

const ORIGIN = "vernot.example/revocations";
const feedV = (V as unknown as { feed: Record<string, string> }).feed;
// 16 days after the recorded TSA genTime (2026-12-04).
const LATER = Date.parse("2026-12-20T10:00:00.000Z");
const entry = (i: number) => ({ type: "revocation", key_id: String(i).repeat(64), revoked_at: "2026-12-04T09:00:00.000Z" });

async function anchorRecord(): Promise<AnchorRecord> {
  const statement: AnchorRecord["statement"] = { type: ANCHOR_TYPE, checkpoints: [feedV.note] };
  const hex = [...(await anchorDigest(statement))].map((x) => x.toString(16).padStart(2, "0")).join("");
  return {
    statement, digest: hex, ots: null, created_at: "2026-12-04T10:00:01.000Z",
    tsa: ["freetsa", "digicert"].map((n) => ({ name: n, url: "", nonce: "1122334455667788", token: feedV[`${n}.tsr`] })),
  };
}

describe("PRO-04 residual: anchor recency (audit3u-1)", () => {
  it("does not report ok for an anchor 16 days older than the client's checkpoint", async () => {
    // Honest prefix (the anchored size-3 tree), then 40 entries the operator could have forked anywhere in.
    const log = TransparencyLog.fromSeed(new MemoryLogStore(), new Uint8Array(32).fill(7), ORIGIN, () => LATER);
    for (let i = 0; i < 3; i++) await log.append(entry(i));
    for (let i = 3; i < 43; i++) await log.append({ ...entry(i), key_id: `f${i}`.padEnd(64, "0") });
    const c = new RevocationFeedClient(log.publicKey, ORIGIN, { now: () => LATER + 1000 });
    expect(await c.apply(await buildFeed(log, 0))).toMatchObject({ ok: true });

    const r = await c.checkAnchor(await anchorRecord(), await log.consistencyProof(3, 43));
    // Today: { ok: true, anchored_at: "2026-12-04..." }. The client is told it matches a public anchor,
    // though the anchor says nothing about the 16 days of history after it.
    expect(r.ok).toBe(false);
  });
});

describe("retest 4 fixes (R3U-04, R3U-06)", () => {
  it("verifyAnchor returns ok:false on malformed records instead of throwing", async () => {
    const { verifyAnchor } = await import("../receipts/anchor");
    const rec = await anchorRecord();
    expect(await verifyAnchor({ ...rec, tsa: "x" as never })).toMatchObject({ ok: false });
    expect(await verifyAnchor({ ...rec, tsa: [{ name: "a", url: "", nonce: "11", token: "%%%" }] })).toMatchObject({ ok: false, reason: "too_few_tsa" });
    expect(await verifyAnchor({ ...rec, ots: "%%%" })).toMatchObject({ ok: false, reason: "bad_ots" });
    expect(await verifyAnchor(null as never)).toMatchObject({ ok: false });
  });

  it("two disagreeing checkpoints for one log in a statement read as a fork", async () => {
    const { anchoredCheckpoint } = await import("../receipts/anchor");
    const log = TransparencyLog.fromSeed(new MemoryLogStore(), new Uint8Array(32).fill(7), ORIGIN, () => LATER);
    for (let i = 0; i < 3; i++) await log.append({ ...entry(i), key_id: `z${i}`.padEnd(64, "0") });
    const rec = { statement: { type: ANCHOR_TYPE, checkpoints: [feedV.note, await log.checkpoint()] } } as AnchorRecord;
    expect(anchoredCheckpoint(rec, log.publicKey, ORIGIN)).toBeNull();
  });
});
