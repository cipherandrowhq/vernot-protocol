// A job's own reference: sent with every receipt of its trail, and never lost while a message is on its way.
import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { Stamper } from "../stampQueue";
import { Trail, type StampMode } from "../trail";

const WIRE = new Uint8Array([0x11, 1, 2, 3]);
const landed = () => new Response(JSON.stringify({ stamped: true, receipt: {} }), { status: 200 });
const refOf = (init?: RequestInit) => new Headers(init?.headers).get("Vernot-Reference");
async function agent() { const identity = await createIdentity(); return vernot({ identity, peers: [publicRecord(identity)] }); }

describe("a trail's reference", () => {
  it.each(["best_effort", "required", "ends"] as StampMode[])("goes with every receipt, each job its own (%s)", async (stamp) => {
    const seen: Array<string | null> = [];
    const stamper = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: (async (_u: string, i?: RequestInit) => { if (_u.endsWith("/api/vernot/agent/stopped")) return new Response("{}", { status: 404 }); seen.push(refOf(i)); return landed(); }) as typeof fetch });
    const a = new Trail(await agent(), { stamper, stamp, reference: " INV-1042 " }), b = new Trail(await agent(), { stamper, stamp });
    b.reference = "INV-1043";
    for (const t of [a, b]) { await t.call("1", "pay", {}); await t.result("1", "ok"); await t.seal(); await t.flush(); }
    const each = stamp === "ends" ? 2 : 3;
    expect(seen.sort()).toEqual([...Array(each).fill("INV-1042"), ...Array(each).fill("INV-1043")]);
  });
  it("is refused at once when it could be an email address", async () => {
    const v = await agent(), t = new Trail(v);
    expect(() => new Trail(v, { reference: "jo@example.com" })).toThrow(/reference/);
    expect(() => { t.reference = "jo@example.com"; }).toThrow(/reference/);
    expect(t.reference).toBeUndefined();
  });
});

describe("a reference given while the same message is on its way", () => {
  const run = async (first: number) => {
    const seen: Array<string | null> = [], receipts: string[] = [];
    let s: Stamper;
    let go!: () => void;
    const added = new Promise<void>((r) => { go = r; });
    s = new Stamper({
      apiUrl: "https://api.test", apiKey: "k", blind: false, mode: "background", baseDelayMs: 2, onReceipt: (id) => receipts.push(id),
      fetch: (async (_u: string, i?: RequestInit) => { seen.push(refOf(i)); if (seen.length === 1) { await added; return first === 200 ? landed() : new Response("{}", { status: first }); } return landed(); }) as typeof fetch,
    });
    await s.stamp(WIRE);
    while (!seen.length) await new Promise((r) => setTimeout(r, 1));
    const again = s.submit(WIRE, { reference: "ORD-3" });
    await new Promise((r) => setTimeout(r, 5));
    go();
    await again;
    expect(await s.close({ timeoutMs: 2000 })).toBe(0);
    expect(seen).toEqual([null, "ORD-3"]);
    expect((await s.stats()).stamped).toBe(1);
    expect(receipts).toHaveLength(1);
  };
  it("goes on a second send when the message landed, counted once", () => run(200));
  it("is kept when the message has to be tried again", () => run(503));
});
