// Anchoring of log checkpoints (audit PRO-04): real TSA tokens and OTS calendar replies from 4 Dec 2026.
import { describe, expect, it } from "vitest";
import V from "../../../test-vectors/anchor/vectors.json";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { signCheckpoint } from "../receipts/checkpoint";
import { MerkleTree, MemoryNodeStore } from "../receipts/merkle";
import {
  ANCHOR_TYPE, anchorDigest, anchoredCheckpoint, buildOtsFile, consistentWithAnchor, makeAnchor, readOtsFile, verifyAnchor,
  type AnchorRecord, type AnchorStatement,
} from "../receipts/anchor";

const vec = (n: string) => Uint8Array.from(atob((V as unknown as Record<string, string>)[n.includes(".") ? n : `${n}.tsr`]), (c) => c.charCodeAt(0));
const hexBytes = (h: string) => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)));
const DIGEST = hexBytes("9222078d30b8793a077cf4e097ec206877b12ef3769bb732a3349e52f6e90a6f");
const NONCE = () => Uint8Array.from({ length: 8 }, (_, i) => 0x11 * (i + 1));

describe("OpenTimestamps file", () => {
  it("builds a .ots file over two calendar replies and walks it to the pending attestations", async () => {
    const file = buildOtsFile(DIGEST, [vec("ots-a.bin"), vec("ots-b.bin")]);
    const s = await readOtsFile(file, DIGEST);
    expect(s.pending.length).toBe(2);
    expect(s.pending.every((u) => u.startsWith("https://"))).toBe(true);
    await expect(readOtsFile(file, DIGEST.map((x, i) => (i === 0 ? x ^ 1 : x)))).rejects.toThrow(/wrong digest/);
    const cut = file.slice(0, file.length - 3);
    await expect(readOtsFile(cut, DIGEST)).rejects.toThrow();
  });
});

describe("anchor record", () => {
  it("makeAnchor keeps two verified TSA tokens and the OTS file; verifyAnchor accepts it", async () => {
    const st: AnchorStatement = { type: ANCHOR_TYPE, checkpoints: ["vernot anchor test vector"] };
    const d = await anchorDigest(st);
    const replay = await fakeNetwork(d);
    const rec = await makeAnchor(st, { fetch: replay.fetch, nonce: NONCE });
    expect(rec.tsa.map((t) => t.name)).toEqual(["freetsa", "digicert"]);
    expect(rec.ots).not.toBeNull();
    const v = await verifyAnchor(rec);
    expect(v).toMatchObject({ ok: true });
    expect(v.ots?.pending.length).toBe(2);
  });

  it("falls back to the spare TSA when one is down, and refuses with fewer than two", async () => {
    const st: AnchorStatement = { type: ANCHOR_TYPE, checkpoints: ["vernot anchor test vector"] };
    const d = await anchorDigest(st);
    const net = await fakeNetwork(d, ["timestamp.digicert.com"]);
    const rec = await makeAnchor(st, { fetch: net.fetch, nonce: NONCE });
    expect(rec.tsa.map((t) => t.name)).toEqual(["freetsa", "sectigo"]);
    const dead = await fakeNetwork(d, ["timestamp.digicert.com", "timestamp.sectigo.com"]);
    await expect(makeAnchor(st, { fetch: dead.fetch, nonce: NONCE })).rejects.toThrow(/fewer than two/);
  });

  it("anchors with any two of the three TSAs, whichever one is down", async () => {
    const st: AnchorStatement = { type: ANCHOR_TYPE, checkpoints: ["vernot anchor test vector"] };
    const d = await anchorDigest(st);
    const cases: Array<[string, string[]]> = [
      ["freetsa.org", ["digicert", "sectigo"]],
      ["timestamp.digicert.com", ["freetsa", "sectigo"]],
      ["timestamp.sectigo.com", ["freetsa", "digicert"]],
    ];
    for (const [down, want] of cases) {
      const net = await fakeNetwork(d, [down]);
      const rec = await makeAnchor(st, { fetch: net.fetch, nonce: NONCE });
      expect(rec.tsa.map((t) => t.name)).toEqual(want);
      expect((await verifyAnchor(rec)).ok).toBe(true);
    }
  });

  it("verifyAnchor refuses an edited statement, one TSA, or a duplicated TSA", async () => {
    const st: AnchorStatement = { type: ANCHOR_TYPE, checkpoints: ["vernot anchor test vector"] };
    const rec = await makeAnchor(st, { fetch: (await fakeNetwork(await anchorDigest(st))).fetch, nonce: NONCE });
    expect(await verifyAnchor({ ...rec, statement: { ...st, checkpoints: ["other"] } })).toMatchObject({ ok: false, reason: "wrong_digest" });
    expect(await verifyAnchor({ ...rec, tsa: rec.tsa.slice(0, 1) })).toMatchObject({ ok: false, reason: "too_few_tsa" });
    expect(await verifyAnchor({ ...rec, tsa: [rec.tsa[0], rec.tsa[0]] })).toMatchObject({ ok: false, reason: "too_few_tsa" });
  });
});

describe("fork check against an anchored checkpoint", () => {
  const kp = ml_dsa44.keygen(new Uint8Array(32).fill(9));
  const origin = "log.example/revocations/v1";
  function tree(leaves: string[]) {
    const t = new MerkleTree(new MemoryNodeStore());
    for (const l of leaves) t.appendLeafHash(new Uint8Array(32).fill(l.charCodeAt(0)));
    return t;
  }
  const note = (t: MerkleTree, n: number) => signCheckpoint({ origin, size: n, root: t.root(n), time: "2026-12-04T10:00:00.000Z" }, kp.secretKey, kp.publicKey);

  it("accepts a held checkpoint that extends the anchored one and refuses a fork", () => {
    const honest = tree(["a", "b", "c", "d", "e"]);
    const rec = { statement: { type: ANCHOR_TYPE, checkpoints: ["junk", note(honest, 3)] } } as AnchorRecord;
    const anchored = anchoredCheckpoint(rec, kp.publicKey, origin)!;
    expect(anchored.size).toBe(3);
    const held = anchoredCheckpoint({ statement: { type: ANCHOR_TYPE, checkpoints: [note(honest, 5)] } } as AnchorRecord, kp.publicKey, origin)!;
    expect(consistentWithAnchor(anchored, held, honest.consistencyProof(3, 5))).toBe(true);
    // The operator signs a different history for this client.
    const fork = tree(["a", "b", "X", "d", "e"]);
    const forked = anchoredCheckpoint({ statement: { type: ANCHOR_TYPE, checkpoints: [note(fork, 5)] } } as AnchorRecord, kp.publicKey, origin)!;
    expect(consistentWithAnchor(anchored, forked, fork.consistencyProof(3, 5))).toBe(false);
    expect(consistentWithAnchor(anchored, forked, honest.consistencyProof(3, 5))).toBe(false);
    expect(consistentWithAnchor(held, anchored, [])).toBe(false);
  });
});

/** Replays the recorded answers (all over DIGEST with the fixed nonce); `down` hosts answer 503. */
async function fakeNetwork(d: Uint8Array, down: string[] = []) {
  expect(d).toEqual(DIGEST);
  const tokens: Record<string, Uint8Array> = {
    "freetsa.org": vec("freetsa.tsr"), "timestamp.digicert.com": vec("digicert.tsr"), "timestamp.sectigo.com": vec("sectigo.tsr"),
  };
  return {
    fetch: async (url: string) => {
      const host = new URL(url).host;
      if (down.includes(host)) return new Response("down", { status: 503 });
      if (tokens[host]) return new Response(tokens[host]);
      if (host.endsWith("opentimestamps.org")) return new Response(vec(host.startsWith("a.") ? "ots-a.bin" : "ots-b.bin"));
      return new Response("no", { status: 404 });
    },
  };
}
