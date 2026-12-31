// @reads none (only files it makes itself)
// Edge cases in the npm package: a clock put back, one message that always fails, a shared queue, odd arguments, files cut short.
import { describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadOrCreateIdentity } from "../identityFile";
import { createIdentity, publicRecord } from "../sdk";
import { spendLimit, SpendLimitError } from "../spendLimit";
import { Stamper, type QueuedStamp, type StamperConfig } from "../stampQueue";
import { Trail, verifyTrail } from "../trail";

const wire = (i: number) => new Uint8Array([0x11, 1, 2, i]);
const landed = () => new Response(JSON.stringify({ stamped: true, receipt: { x: 1 } }));
const down = async () => { throw new Error("down"); };
const make = (fetch: () => Promise<Response>, more: Partial<StamperConfig> = {}) =>
  new Stamper({ apiUrl: "https://api.test", apiKey: "k", blind: false, baseDelayMs: 100_000, fetch: fetch as unknown as typeof globalThis.fetch, ...more });

describe("the stamp queue", () => {
  it("is not frozen when the clock is put back", async () => {
    let now = 1e12, up = false;
    const s = make(async () => { if (!up) throw new Error("down"); return landed(); }, { now: () => now });
    await s.stamp(wire(1));
    now -= 86_400_000; up = true;
    expect(await s.flush()).toBe(0);
  });

  it.each([408, 425])("sends a message again after %i", async (status) => {
    expect((await make(async () => new Response("", { status })).stamp(wire(1))).status).toBe("pending");
  });

  it("close() sends the rest when one message always fails", async () => {
    let up = false;
    const s = make((async (_u: string, i: RequestInit) => {
      if (!up) return down();
      return (i.body as Uint8Array)[3] === 0 ? new Response("", { status: 500 }) : landed();
    }) as unknown as () => Promise<Response>, { baseDelayMs: 5, maxDelayMs: 100_000, random: () => 1 });
    vi.spyOn(s as unknown as { kick: () => void }, "kick").mockImplementation(() => {});
    for (let i = 0; i < 5; i++) await s.stamp(wire(i));
    up = true;
    expect(await s.close({ timeoutMs: 200 })).toBe(1);
  });

  it.each([[402, "cap_reached"], [422, "rejected"]])("submit() says why when another process sent the stamp and the service refused it: %i", async (code, status) => {
    let items: QueuedStamp[] = [];
    const store = { load: () => items.map((x) => ({ ...x })), save: (x: QueuedStamp[]) => { items = x; } };
    const no = async () => new Response(JSON.stringify({ reject_reason: "key_unknown", next: "register" }), { status: code });
    const a = make(no, { store, mode: "background" });
    vi.spyOn(a as unknown as { kick: () => void }, "kick").mockImplementation(() => {});
    const out = a.submit(wire(1));
    await vi.waitFor(() => expect(items).toHaveLength(1));
    await make(no, { store }).flush({ force: true });
    await a.flush();
    expect(await out).toMatchObject(code === 422 ? { status, reason: "key_unknown", httpStatus: 422, next: "register" } : { status });
  });

  it("submit() does not call a stamp another process sent refused because its own API key is", async () => {
    let items: QueuedStamp[] = [];
    const store = { load: () => items.map((x) => ({ ...x })), save: (x: QueuedStamp[]) => { items = x; } };
    const a = make(async () => new Response("{}", { status: 401 }), { store, mode: "background" });
    vi.spyOn(a as unknown as { kick: () => void }, "kick").mockImplementation(() => {});
    const out = a.submit(wire(1));
    await vi.waitFor(() => expect(items).toHaveLength(1));
    await make(async () => landed(), { store }).flush({ force: true });
    await a.flush();
    expect(await out).toMatchObject({ status: "pending", reason: "already_sent" });
  });

  it("does not bring back what another process finished", async () => {
    let items: QueuedStamp[] = [], up = false;
    const store = { load: () => items.map((x) => ({ ...x })), save: (x: QueuedStamp[]) => { items = x; } };
    const b = make(async () => landed(), { store });
    const a = make(async () => { if (up) await b.flush({ force: true }); return new Response("", { status: 503 }); }, { store });
    await a.stamp(wire(1));
    up = true;
    await a.flush({ force: true });
    expect(items).toEqual([]);
  });

  it.each([["stamped", true], ["pending", false]])("submit() is %s when another process sent the stamp and the service then answers: %s", async (status, answers) => {
    let items: QueuedStamp[] = [], sends = 0;
    const store = { load: () => items.map((x) => ({ ...x })), save: (x: QueuedStamp[]) => { items = x; } };
    const a = make(async () => { sends++; return answers ? landed() : down(); }, { store, mode: "background" });
    vi.spyOn(a as unknown as { kick: () => void }, "kick").mockImplementation(() => {});
    const out = a.submit(wire(1));
    while (!items.length) await new Promise((r) => setTimeout(r, 1));
    await make(async () => landed(), { store }).flush({ force: true });
    await a.flush();
    expect(await out).toMatchObject(answers ? { status, receipt: { x: 1 } } : { status, reason: "already_sent" });
    expect(sends).toBe(1);
    expect(await a.stats()).toEqual({ stamped: 0, dropped: 0, pending: 0 });
  });

  it.each([[402, "cap_reached"], [422, "rejected"]])("stampMany hands over the receipts of earlier requests (%i)", async (status, said) => {
    const s = make((async (_u: string, i: RequestInit) => {
      const n = (JSON.parse(i.body as string) as { wires: string[] }).wires.length;
      return n < 100 ? new Response("{}", { status }) : new Response(JSON.stringify({ stamped: true, receipts: Array.from({ length: n }, (_, k) => ({ receipt: { n: k } })) }));
    }) as unknown as () => Promise<Response>);
    const r = await s.stampMany(Array.from({ length: 130 }, (_, i) => wire(i)));
    expect(r.status).toBe(said);
    const got = (r as { stamped: Array<{ index: number; receipt: unknown }> }).stamped;
    expect(got).toHaveLength(100);
    expect(got[7]).toEqual({ index: 7, receipt: { n: 7 } });
  });
});

describe("a call whose arguments have no exact JSON form", () => {
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  it.each([[{ id: 2 ** 60, to: "Ann" }], [{ x: "\ud83d", to: "Ann" }], [loop], [2 ** 60], [["\ud83d"]]])("is still signed", async (args) => {
    const id = await createIdentity(), peers = [publicRecord(id)], t = new Trail({ identity: id, peers });
    await t.call("a", "send", args);
    await t.result("a", "ok");
    const rep = await verifyTrail(t.records, peers);
    expect(rep).toMatchObject({ ok: true, records: 2, unansweredCalls: [] });
  });

  it("keeps the other arguments as they are", async () => {
    const id = await createIdentity(), t = new Trail({ identity: id, peers: [publicRecord(id)] }, { redactable: true });
    expect((await t.call("a", "send", { id: 2 ** 60, to: "Ann", n: 3 })).values?.arguments).toEqual({ id: "1152921504606847000", to: "Ann", n: 3 });
  });

  it("is refused when a spending limit covers the tool", async () => {
    const id = await createIdentity(), limit = spendLimit({ tools: { buy: "price" }, perCall: 50 });
    const t = new Trail({ identity: id, peers: [publicRecord(id)] }, { limit });
    await expect(t.call("a", "buy", { price: 10, order: 2 ** 60 })).rejects.toThrow();
  });
});

// The workers test pool keeps no real disk between calls for these.
const onNode = typeof navigator === "undefined" || navigator.userAgent !== "Cloudflare-Workers";
describe.runIf(onNode)("files cut short", () => {
  const withHome = async (fn: (dir: string) => unknown) => {
    const dir = mkdtempSync(join(tmpdir(), "vernot-edge-"));
    vi.stubEnv("VERNOT_HOME", dir);
    try { await fn(dir); } finally { vi.unstubAllEnvs(); }
  };
  const limit = () => spendLimit({ name: "edge", tools: { buy: "price" }, perMonth: 100 });

  it("a torn line does not block the month's total, a damaged one still does", () => withHome((dir) => {
    limit().check("buy", { price: 10 });
    const f = join(dir, "spend", readdirSync(join(dir, "spend"))[0]);
    writeFileSync(f, `${readFileSync(f, "utf8")}{"id":"abc","at":"20`);
    limit().check("buy", { price: 20 });
    limit().check("buy", { price: 70 });
    expect(() => limit().check("buy", { price: 1 })).toThrow(/over the limit/);
    writeFileSync(f, readFileSync(f, "utf8").replace('"amount"', 'amount"'));
    expect(() => limit().check("buy", { price: 1 })).toThrow(SpendLimitError);
  }));

  it("a key file another process is still writing is waited for", () => withHome(async (dir) => {
    const p = join(dir, "id.json"), other = join(dir, "other.json"), key = (await loadOrCreateIdentity(other)).keyId;
    // No hard links: the other process has made the file, empty, and writes it a moment later.
    const fs = process.getBuiltinModule("node:fs"), link = fs.linkSync;
    fs.linkSync = () => {
      writeFileSync(p, "");
      setTimeout(() => writeFileSync(p, readFileSync(other)), 100);
      throw Object.assign(new Error("not here"), { code: "EPERM" });
    };
    try { expect((await loadOrCreateIdentity(p)).keyId).toBe(key); } finally { fs.linkSync = link; }
  }));

  it("an empty key file is replaced, and a key file appears whole", () => withHome(async (dir) => {
    const p = join(dir, "keys", "id.json");
    mkdirSync(join(dir, "keys"));
    writeFileSync(p, "");
    const a = await loadOrCreateIdentity(p);
    expect((await loadOrCreateIdentity(p)).keyId).toBe(a.keyId);
    const q = join(dir, "keys", "two.json");
    const both = await Promise.all([1, 2, 3, 4].map(() => loadOrCreateIdentity(q)));
    expect(new Set(both.map((x) => x.keyId)).size).toBe(1);
    expect(existsSync(q) && readdirSync(join(dir, "keys")).sort()).toEqual(["id.json", "two.json"]);
  }));
});
