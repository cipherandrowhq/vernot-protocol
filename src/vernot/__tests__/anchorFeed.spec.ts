// PRO-04 retest: a feed client checks its checkpoint against a public timestamp anchor; a fork is reported.
// The anchored checkpoint (size 3) and its TSA tokens are recorded in test-vectors/anchor/vectors.json.
import { describe, expect, it } from "vitest";
import V from "../../../test-vectors/anchor/vectors.json";
import { TransparencyLog, MemoryLogStore } from "../transparencyLog";
import { RevocationFeedClient, buildFeed } from "../registryAuthority";
import { ANCHOR_TYPE, anchorDigest, type AnchorRecord } from "../receipts/anchor";

const T = Date.parse("2026-12-04T10:00:00.000Z");
const ORIGIN = "vernot.example/revocations";
const feedV = (V as unknown as { feed: Record<string, string> }).feed;
const entry = (i: number, tag = "") => ({ type: "revocation", key_id: (String(i) + tag).padEnd(64, "0").slice(0, 64), revoked_at: "2026-12-04T09:00:00.000Z" });

async function anchorRecord(): Promise<AnchorRecord> {
  const statement: AnchorRecord["statement"] = { type: ANCHOR_TYPE, checkpoints: [feedV.note] };
  const hex = [...(await anchorDigest(statement))].map((x) => x.toString(16).padStart(2, "0")).join("");
  return {
    statement, digest: hex, ots: null, created_at: "2026-12-04T10:00:01.000Z",
    tsa: ["freetsa", "digicert"].map((n) => ({ name: n, url: "", nonce: "1122334455667788", token: feedV[`${n}.tsr`] })),
  };
}

async function client(entries: Array<Record<string, string>>) {
  const log = TransparencyLog.fromSeed(new MemoryLogStore(), new Uint8Array(32).fill(7), ORIGIN, () => T + 60_000);
  for (const e of entries) await log.append(e);
  const c = new RevocationFeedClient(log.publicKey, ORIGIN, { now: () => T + 61_000 });
  expect(await c.apply(await buildFeed(log, 0))).toMatchObject({ ok: true });
  return { c, log };
}

describe("revocation feed vs public anchor (PRO-04)", () => {
  it("the recorded entries match the anchored checkpoint", () => {
    expect(feedV.note.startsWith(`${ORIGIN}\n3\n`)).toBe(true);
  });

  it("accepts a client whose checkpoint extends the anchored one", async () => {
    const honest = [0, 1, 2].map((i) => entry(i)).map((e, i) => ({ ...e, key_id: String(i).repeat(64) }));
    const { c, log } = await client([...honest, entry(3), entry(4)]);
    const ok = await c.checkAnchor(await anchorRecord(), await log.consistencyProof(3, 5));
    expect(ok).toMatchObject({ ok: true });
    expect((ok as { anchored_at: string }).anchored_at.startsWith("2026-12-04")).toBe(true);
  });

  it("reports a fork: the operator served this client a different history", async () => {
    const forked = [0, 1].map((i) => ({ ...entry(i), key_id: String(i).repeat(64) }));
    const { c, log } = await client([...forked, entry(2, "x"), entry(3), entry(4)]);
    expect(await c.checkAnchor(await anchorRecord(), await log.consistencyProof(3, 5))).toEqual({ ok: false, reason: "fork" });
  });

  it("refuses an anchor whose tokens do not verify, and one for another log", async () => {
    const honest = [0, 1, 2].map((i) => ({ ...entry(i), key_id: String(i).repeat(64) }));
    const { c, log } = await client(honest);
    const rec = await anchorRecord();
    const one = { ...rec, tsa: rec.tsa.slice(0, 1) };
    expect(await c.checkAnchor(one, [])).toEqual({ ok: false, reason: "bad_anchor:too_few_tsa" });
    const other = new RevocationFeedClient(TransparencyLog.fromSeed(new MemoryLogStore(), new Uint8Array(32).fill(8), ORIGIN).publicKey, ORIGIN, { now: () => T });
    expect(await other.checkAnchor(rec, [])).toEqual({ ok: false, reason: "not_synced" });
    expect(await c.checkAnchor(rec, await log.consistencyProof(3, 3))).toMatchObject({ ok: true });
  });

  it("with a pinned anchor key, an anchor missing from Rekor is refused", async () => {
    const honest = [0, 1, 2].map((i) => ({ ...entry(i), key_id: String(i).repeat(64) }));
    const { c, log } = await client(honest);
    const kp = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const spki = new Uint8Array((await crypto.subtle.exportKey("spki", kp.publicKey)) as ArrayBuffer);
    const r = await c.checkAnchor(await anchorRecord(), await log.consistencyProof(3, 3), undefined, { trust: { anchorSpki: spki }, entries: [], anchors: [] });
    expect(r).toEqual({ ok: false, reason: "bad_anchor:not_in_rekor" });
  });
});
