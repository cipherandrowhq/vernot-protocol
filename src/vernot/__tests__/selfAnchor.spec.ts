// @reads none (only files it makes itself)
// Self-run anchoring: real TSA tokens of 4 Dec 2026, the finished Bitcoin proofs for them, and post-quantum tokens made here.
import { beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ml_dsa44, ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_sha2_128f } from "@noble/post-quantum/slh-dsa.js";
import V from "../../../test-vectors/anchor/vectors.json";
import F from "../../../test-vectors/anchor/ots-finished.json";
import { anchorFile, checkFileAnchor, finishFileAnchor, tsaPin, type FileAnchor } from "../selfAnchor";
import { pqTsa, type Alg } from "./pqTsa";
import { jcs } from "../jcs";
import { main } from "../../../kit/vernot-sdk/bin/vernot";
import { anchorCommand } from "../../../kit/vernot-sdk/bin/anchor";

const un64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const vec = (n: string) => un64((V as unknown as Record<string, string>)[n]);
const NONCE = () => Uint8Array.from({ length: 8 }, (_, i) => 0x11 * (i + 1));
/** The bytes the recorded tokens are over. */
const FILE = new TextEncoder().encode(jcs({ type: "vernot-anchor-v1", checkpoints: ["vernot anchor test vector"] }));
const REPLIES = F.replies as Record<string, string>;

function net(o: { down?: string[]; extra?: Record<string, Uint8Array> } = {}) {
  const calls: Array<{ url: string; body?: Uint8Array }> = [];
  const by: Record<string, Uint8Array> = {
    "freetsa.org": vec("freetsa.tsr"), "timestamp.digicert.com": vec("digicert.tsr"), "timestamp.sectigo.com": vec("sectigo.tsr"),
    "a.pool.opentimestamps.org": vec("ots-a.bin"), "b.pool.opentimestamps.org": vec("ots-b.bin"), ...o.extra,
  };
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, body: init.body as Uint8Array | undefined });
    const u = new URL(url), fin = REPLIES[`${u.host}/${u.pathname.split("/").pop()}`];
    if (o.down?.includes(u.host)) return new Response("down", { status: 503 });
    const b = fin ? un64(fin) : by[u.host];
    return b ? new Response(b as BodyInit) : new Response("no", { status: 404 });
  };
  return { fetch, calls };
}
const make = (o = {}) => anchorFile("a.txt", FILE, { ...net(), nonce: NONCE, ...o });

describe("dating a file", () => {
  it("keeps two tokens and the Bitcoin proof, and sends only the digest", async () => {
    const n = net();
    const r = await make(n);
    expect(r).toMatchObject({ vernot_file_anchor: 1, name: "a.txt", size: FILE.length, sha256: V.digest });
    expect(r.tsa.map((t) => t.name)).toEqual(["freetsa", "digicert"]);
    expect(n.calls.length).toBe(4);
    for (const c of n.calls) expect(Buffer.from(c.body!).includes(Buffer.from(V.digest, "hex"))).toBe(true);
    for (const c of n.calls) expect(c.body!.length).toBeLessThan(80);
    const v = await checkFileAnchor(JSON.parse(JSON.stringify(r)), FILE);
    expect(v).toMatchObject({ ok: true, bitcoin: { state: "pending", blocks: [] } });
    expect(v.existed_by).toMatch(/^2026-12-04T09:16:0/);
  });

  it("works with one authority, says so when asked for two, and fails with none", async () => {
    const r = await make(net({ down: ["freetsa.org", "timestamp.digicert.com"] }));
    expect(r.tsa.map((t) => t.name)).toEqual(["sectigo"]);
    expect((await checkFileAnchor(r, FILE)).ok).toBe(true);
    expect(await checkFileAnchor(r, FILE, { minTsa: 2 })).toMatchObject({ ok: false, reason: "too_few_tsa" });
    await expect(make(net({ down: ["freetsa.org", "timestamp.digicert.com", "timestamp.sectigo.com"] }))).rejects.toMatchObject({ code: "no_tsa" });
  });

  it("still dates the file when no calendar answers", async () => {
    const r = await make(net({ down: ["a.pool.opentimestamps.org", "b.pool.opentimestamps.org"] }));
    expect(r.ots).toBeNull();
    expect(await checkFileAnchor(r, FILE)).toMatchObject({ ok: true, bitcoin: { state: "none" } });
  });
});

describe("checking a record", () => {
  it("refuses another file, a swapped digest, a repeated token, a cut Bitcoin proof and junk", async () => {
    const r = await make();
    const other = FILE.slice(); other[0] ^= 1;
    expect((await checkFileAnchor(r, other)).reason).toBe("wrong_file");
    const od = Buffer.from(await crypto.subtle.digest("SHA-256", other)).toString("hex");
    expect((await checkFileAnchor({ ...r, sha256: od }, other)).reason).toBe("too_few_tsa");
    expect((await checkFileAnchor({ ...r, tsa: [r.tsa[0], r.tsa[0]] }, FILE, { minTsa: 2 })).reason).toBe("too_few_tsa");
    expect((await checkFileAnchor({ ...r, ots: r.ots!.slice(0, -8) }, FILE)).reason).toBe("bad_ots");
    for (const bad of [null, [], "x", {}, { ...r, tsa: "x" }, { ...r, ots: 5 }, { ...r, ots: undefined }, { ...r, sha256: "zz" }, { ...r, vernot_file_anchor: 2 }]) {
      expect((await checkFileAnchor(bad, FILE)).reason).toBe("bad_record");
    }
    expect((await checkFileAnchor({ ...r, tsa: [null, 5, { token: "%%", nonce: "00" }] }, FILE)).reason).toBe("too_few_tsa");
  });
});

describe("finishing the Bitcoin proof", () => {
  it("fetches the real finished proofs and leads to the real blocks", async () => {
    const r = await make();
    const f = await finishFileAnchor(r, net());
    expect(f).toMatchObject({ finished: 2, waiting: 0 });
    const v = await checkFileAnchor(f.record, FILE);
    expect(v.bitcoin).toEqual({ state: "in_block", blocks: F.blocks, checked: false });
    expect(await finishFileAnchor(f.record, net())).toMatchObject({ finished: 0, waiting: 0 });
  });

  it("keeps the waiting half when only one calendar is ready", async () => {
    const f = await finishFileAnchor(await make(), net({ down: ["bob.btc.calendar.opentimestamps.org"] }));
    expect(f).toMatchObject({ finished: 1, waiting: 1 });
    expect((await checkFileAnchor(f.record, FILE)).bitcoin).toEqual({ state: "in_block", blocks: [F.blocks[0]], checked: false });
    expect(await finishFileAnchor(f.record, net())).toMatchObject({ finished: 1, waiting: 0 });
  });

  it("never calls a host that is not a known calendar", async () => {
    const r = await make(), host = "alice.btc.calendar.opentimestamps.org";
    const evil = Buffer.from(r.ots!, "base64").toString("latin1").replace(host, "alice.btc.calendar.opentimestamps.0rg");
    const n = net();
    expect(await finishFileAnchor({ ...r, ots: Buffer.from(evil, "latin1").toString("base64") }, n)).toMatchObject({ finished: 1, waiting: 1 });
    expect(n.calls.every((c) => new URL(c.url).host.endsWith("opentimestamps.org"))).toBe(true);
  });

  it("keeps the record when a calendar answers with junk", async () => {
    const r = await make();
    const f = await finishFileAnchor(r, { fetch: async () => new Response(new Uint8Array([0xf0, 1, 2, 3])) });
    expect(f).toEqual({ record: r, finished: 0, waiting: 2 });
  });
});

const N = "2.16.840.1.101.3.4.3.";
const DIGEST = new Uint8Array(Buffer.from(V.digest, "hex"));
const algs: Array<[string, Alg]> = [["ML-DSA-44", { oid: `${N}17`, ...ml_dsa44 }], ["ML-DSA-65", { oid: `${N}18`, ...ml_dsa65 }], ["SLH-DSA-SHA2-128f", { oid: `${N}21`, ...slh_dsa_sha2_128f }]];

describe("post-quantum time-stamp tokens, from an authority you add", () => {
  for (const [name, alg] of algs) {
    it(`${name}: accepts it under the pin of its certificate only, and refuses a changed one`, async () => {
      const t = await pqTsa(alg), tok = await t.token(DIGEST), pins = [await tsaPin(t.cert)];
      const own = { tsas: [{ name: "mine", url: "https://tsa.example/tsr" }], pins };
      const r = await make({ ...net({ extra: { "tsa.example": tok } }), ...own });
      expect(r.tsa.map((x) => x.name)).toEqual(["mine", "freetsa"]);
      expect((await checkFileAnchor(r, FILE, { pins, minTsa: 2 })).ok).toBe(true);
      expect((await checkFileAnchor(r, FILE)).tokens.length).toBe(1);
      const bad = tok.slice(); bad[bad.length - 40] ^= 1;
      await expect(make({ ...net({ extra: { "tsa.example": bad } }), ...own })).rejects.toMatchObject({ code: "own_tsa_failed" });
    });
  }
  it("refuses a key that says it is another algorithm", async () => {
    const t = await pqTsa(algs[0][1], { spkiOid: `${N}18` }), pins = [await tsaPin(t.cert)];
    await expect(make({ ...net({ extra: { "tsa.example": await t.token(DIGEST) } }), tsas: [{ name: "mine", url: "https://tsa.example/tsr" }], pins })).rejects.toMatchObject({ code: "own_tsa_failed" });
  });
});

describe("vernot anchor and vernot verify-anchor", () => {
  let dir: string, file: string;
  const run = async (f: (io: { out: (s: string) => void; err: (s: string) => void }) => Promise<number>) => {
    const out: string[] = [], err: string[] = [];
    return { code: await f({ out: (s) => out.push(s), err: (s) => err.push(s) }), out: out.join("\n"), err: err.join("\n") };
  };
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "anchor-")); file = join(dir, "a.txt"); writeFileSync(file, FILE); });

  it("writes the record, keeps an older one, finishes it, and checks it offline", async () => {
    const deps = { ...net(), nonce: NONCE };
    const a = await run((io) => anchorCommand([file], {}, io, deps));
    expect(a).toMatchObject({ code: 0, err: "" });
    expect(a.out).toContain("dated by freetsa and digicert, sent to Bitcoin");
    const again = await run((io) => anchorCommand([file], {}, io, deps));
    expect(again.code).toBe(1);
    expect(again.err).toContain("already exists");
    expect((await run((io) => main(["verify-anchor", file], io))).out).toContain("sent, not finished yet");
    expect((await run((io) => anchorCommand([`${file}.anchor.json`], { finish: true }, io, deps))).out).toContain("Bitcoin proof finished");
    expect(readdirSync(dir).sort()).toEqual(["a.txt", "a.txt.anchor.json"]);
    const v = await run((io) => main(["verify-anchor", file, "--min-tsa", "2", "--ots-out", join(dir, "a.ots")], io));
    expect(v.code).toBe(0);
    expect(v.out).toContain(`block 978747, Merkle root ${F.blocks[1].merkle_root}`);
    expect(readFileSync(join(dir, "a.ots")).subarray(1, 15).toString()).toBe("OpenTimestamps");
    const j = await run((io) => main(["verify-anchor", file, "--json"], io));
    expect(JSON.parse(j.out)).toMatchObject({ ok: true, sha256: V.digest });
  });

  it("exits 1 for another file, 2 for bad usage or an unreadable record", async () => {
    const other = join(dir, "b.txt"); writeFileSync(other, "b");
    const v = await run((io) => main(["verify-anchor", other, "--anchor", `${file}.anchor.json`], io));
    expect(v).toMatchObject({ code: 1 });
    expect(v.out).toContain("wrong_file");
    expect((await run((io) => main(["verify-anchor", other], io))).code).toBe(2);
    expect((await run((io) => main(["verify-anchor", file, "--min-tsa", "0"], io))).code).toBe(2);
    expect((await run((io) => main(["anchor"], io))).code).toBe(2);
    expect((await run((io) => main(["anchor", file, "--tsa", "https://tsa.example"], io))).code).toBe(2);
    expect((await run((io) => main(["anchor", file, "--trust", "x"], io))).code).toBe(2);
    expect((await run((io) => anchorCommand([dir], {}, io, net()))).err).toContain("put a folder in a zip");
  });
});
