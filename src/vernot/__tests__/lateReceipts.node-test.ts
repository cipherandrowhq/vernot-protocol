// @reads none (only files it makes itself)
/** A receipt that comes after an outage, also in the next run, is kept beside the trail and read back with it. */
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createIdentity } from "../sdk";
import { fileStampStore } from "../stampFiles";
import { Stamper } from "../stampQueue";
import { Trail } from "../trail";
import { loadTrail, TrailFile } from "../trailFile";

const me = await createIdentity({ seed: new Uint8Array(32).fill(9) }), cfg = { identity: me, peers: [] };
const stamperIn = (dir: string, up: { now: boolean }) => new Stamper({
  apiUrl: "https://cloud.example", apiKey: "vn_test_abcdefgh", signerPublicKey: me.publicKey, store: fileStampStore(join(dir, "queue")), mode: "background",
  fetch: (async () => { if (!up.now) throw new Error("no network"); return Response.json({ stamped: true, receipt: { id: "r" } }); }) as never,
});
const trailTo = (path: string, stamper: Stamper) => { const f = new TrailFile(path); return new Trail(cfg, { stamper, stopCheck: false, onSigned: f.signed, onRecord: f.add, onLateReceipt: f.late }); };
const states = (path: string) => loadTrail(path).map((r) => r.stamp?.status);

it("the next run keeps the receipts of the last one, once, and one that came in time is not kept twice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "late-")), one = join(dir, "one.jsonl"), late = join(dir, "late-receipts.ndjson"), up = { now: false };
  const a = stamperIn(dir, up), t = trailTo(one, a);
  await t.call("a", "pay", { amount: 5 }); await t.result("a", "paid"); await t.flush(); await a.close({ timeoutMs: 50 });
  expect(states(one)).toEqual(["pending", "pending"]);

  up.now = true;
  const b = stamperIn(dir, up);
  for (const n of ["two", "three"]) trailTo(join(dir, `${n}.jsonl`), b);
  await b.close({ timeoutMs: 5_000 });
  expect(states(one)).toEqual(["stamped", "stamped"]);
  expect(loadTrail(one)[0].stamp!.receipt).toEqual({ id: "r" });
  expect(readFileSync(late, "utf8").trim().split("\n")).toHaveLength(2);

  const other = mkdtempSync(join(tmpdir(), "late-")), c = stamperIn(other, up), u = trailTo(join(other, "t.jsonl"), c);
  await u.call("a", "pay", { amount: 5 }); await u.flush(); await c.close({ timeoutMs: 5_000 });
  expect(states(join(other, "t.jsonl"))).toEqual(["stamped"]); expect(existsSync(join(other, "late-receipts.ndjson"))).toBe(false);
});
