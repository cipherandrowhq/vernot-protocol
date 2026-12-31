// A link that shows nothing before a work email is confirmed, and a link the sender takes back.
import "./webLocks";
import { describe, expect, it } from "vitest";
import { agreements, HiddenAgreementError, type OfferInput } from "../agreements";
import { BrowserJobs } from "../jobFolder";
import { createIdentity } from "../sdk";
import { H, T0, iso, own, trust, two } from "./rt/kit";

const price = "5.00 USD", said = (p: Promise<unknown>) => p.then(() => "yes", (e: Error) => e.message);
const open = (more: Partial<OfferInput> = {}) => { const { to: _, ...o } = own(price); return { ...o, finishBy: iso(T0 + 24 * H), ...more }; };
const HIDE = { askEmail: "acme.com", hideUntilEmail: true };
function storage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } } as unknown as Storage;
}
async function person(t: ReturnType<typeof two>) {
  const seed = crypto.getRandomValues(new Uint8Array(32)), { identity: _, folder: __, ...o } = t.wo;
  return agreements({ ...o, identity: await createIdentity({ seed }), seed, person: true, name: "Sam", folder: new BrowserJobs(storage(), "vernot.job.") });
}
const roomOf = (t: ReturnType<typeof two>) => [...t.cloud.rooms.values()][0];

describe("a link that shows nothing until a work email is confirmed", () => {
  it("refuses to read or accept, then opens for the key that confirmed and for no other", async () => {
    const t = two(), o = await t.buyer.offer(open(HIDE)), sam = await person(t), eve = await person(t);
    const e = await sam.read(o.link!).catch((x) => x);
    expect(e).toBeInstanceOf(HiddenAgreementError); expect(e.site).toBe("acme.com");
    expect(await said(sam.answer(o.link!, "accept"))).toMatch(/only to people at acme\.com/);
    await sam.emailCode(o.link!, "sam@acme.com");
    expect(await said(sam.confirmEmail(o.link!, "000000"))).toMatch(/wrong/);
    expect(await said(sam.read(o.link!))).toMatch(/only to people/);
    await sam.confirmEmail(o.link!, "123456");
    expect((await sam.read(o.link!)).title).toBe(o.title);
    expect(await said(eve.read(o.link!))).toMatch(/only to people/);
    expect((await sam.answer(o.link!, "accept")).status).toBe("working");
    await sam.submit(o.id, "s", { price });
    expect((await t.buyer.check(o.id, "s", { ok: true })).payment?.status).toBe("okay");
    expect((await sam.read(o.id)).payment?.status).toBe("okay");
  });
  it("the sender still reads it, with a private link too, and never needs the code", async () => {
    const t = two(), { apiKey } = t.bo, seed = crypto.getRandomValues(new Uint8Array(32)), at = { ...t.bo, apiKey, seed, person: true, identity: await createIdentity({ seed }) };
    const b = agreements({ ...at, folder: new BrowserJobs(storage(), "vernot.job.") }), o = await b.offer(open(HIDE)), link = b.privateLink(o.id);
    expect((await b.read(o.id)).mailbox).toBeUndefined();
    const again = agreements({ ...at, folder: new BrowserJobs(storage(), "vernot.job.") });
    expect((await again.takeIn(link)).title).toBe(o.title);
    expect(roomOf(t).readers).toHaveLength(1);
  });
  it("the secret that opens it is asked for first, is not the key, and goes to no other mailbox", async () => {
    const t = two(), seen: (string | null)[] = [], f = t.cloud.fetch;
    t.cloud.fetch = (u, i) => { seen.push(new Headers(i?.headers).get("x-vernot-reader")); return f(u, i); };
    const b = agreements({ ...t.bo, fetch: (u, i) => t.cloud.fetch(u, i) }), plain = await b.offer(open());
    await b.read(plain.id);
    expect(seen.every((x) => x === null)).toBe(true);
    const o = await b.offer(open({ ...HIDE, title: "Other" })); await b.read(o.id);
    expect(seen.filter(Boolean).length).toBeGreaterThan(0);
  });
  it("needs a work email to ask for", async () => {
    expect(await said(two().buyer.offer(open({ hideUntilEmail: true })))).toMatch(/goes with askEmail/);
  });
  it("asking for the same work hidden is not answered with the link that shows it", async () => {
    const t = two(), a = await t.buyer.offer(open({ askEmail: "acme.com" })), b = await t.buyer.offer(open(HIDE));
    expect(b.id).not.toBe(a.id);
    expect((await t.buyer.offer(open(HIDE))).id).toBe(b.id);
  });
});

describe("a link the sender takes back", () => {
  it("shows nothing any more, and keeps the sender's own signed cancel", async () => {
    const t = two(), o = await t.buyer.offer(open()), sam = await person(t);
    await sam.read(o.link!);
    expect(await t.buyer.cancelLink(o.id, "Wrong company")).toMatchObject({ status: "cancelled", mailbox: "gone" });
    expect(t.cloud.rooms.size).toBe(0);
    expect(await said(sam.answer(o.link!, "accept"))).toMatch(/nothing behind this link any more/);
    expect((await t.buyer.cancelLink(o.id)).status).toBe("cancelled");
  });
  it("a delete that failed is tried again at the next look, and says so until it worked", async () => {
    const t = two(), o = await t.buyer.offer(open()), f = t.cloud.fetch; let broken = true;
    const buyer = agreements({ ...t.bo, fetch: async (u, i) => (broken && i?.method === "DELETE" ? new Response("{}", { status: 503 }) : f(u, i)) });
    const v = await buyer.cancelLink(o.id);
    expect(v.status).toBe("cancelled"); expect(v.mailbox).toBeUndefined(); expect(v.notice).toMatch(/may still open/);
    expect((await buyer.read(o.id)).notice).toMatch(/may still open/); expect(t.cloud.rooms.size).toBe(1);
    broken = false;
    expect((await buyer.read(o.id)).mailbox).toBe("gone"); expect(t.cloud.rooms.size).toBe(0);
  });
  it("never deletes a mailbox that has not had the cancel, since a yes may be in it", async () => {
    const t = two(), o = await t.buyer.offer(open()), sam = await person(t), f = t.cloud.fetch; let cut = false, deleted = 0;
    const buyer = agreements({ ...t.bo, fetch: async (u, i) => {
      if (i?.method === "DELETE") deleted++;
      if (cut && i?.method === "POST" && u.endsWith("/items")) { cut = false; await sam.answer(o.link!, "accept"); return new Response("{}", { status: 503 }); }
      return f(u, i);
    } });
    cut = true; await said(buyer.cancelLink(o.id));
    await said(buyer.read(o.id));
    expect(deleted).toBe(0); expect(t.cloud.rooms.size).toBe(1);
  });
  it("a yes that lands just before the delete is found, not wiped", async () => {
    const t = two(), o = await t.buyer.offer({ ...own(price), finishBy: iso(T0 + 24 * H) }), f = t.cloud.fetch; let sent = 0, land!: () => void, landed!: () => void;
    const go = new Promise<void>((r) => { land = r; }), there = new Promise<void>((r) => { landed = r; });
    // The worker read the offer before the cancel; its yes is on the way while the sender cancels. The first entry is the key.
    const worker = agreements({ ...t.wo, fetch: async (u, i) => { if (!(i?.method === "POST" && u.endsWith("/items") && ++sent >= 2)) return f(u, i); await go; const r = await f(u, i); if (r.ok) landed(); return r; } });
    const yes = worker.answer(o.link!, "accept", trust).catch((e) => e);
    while (sent < 2) await new Promise((r) => setTimeout(r, 5));
    let tries = 0;
    const buyer = agreements({ ...t.bo, fetch: async (u, i) => { if (i?.method === "DELETE" && !tries++) { land(); await there; } return f(u, i); } });
    expect(await said(buyer.cancelLink(o.id))).toMatch(/accepted just before you cancelled/);
    await yes;
    expect([tries, t.cloud.rooms.size]).toEqual([1, 1]);
    expect((await worker.read(o.id)).status).toBe((await buyer.read(o.id)).status);
  });
  it("no work is handed in on a yes that never arrived", async () => {
    const t = two(), o = await t.buyer.offer({ ...own(price), finishBy: iso(T0 + 24 * H) }), f = t.cloud.fetch; let sent = 0;
    const w = agreements({ ...t.wo, fetch: (u, i) => { if (i?.method === "POST" && u.endsWith("/items") && ++sent === 2) t.cloud.rooms.clear(); return f(u, i); } });
    await w.answer(o.link!, "accept", trust);
    expect(await said(w.start(o.id, "s", { price }))).toMatch(/don't start the work/);
    expect(await said(w.submit(o.id, "s", { price }))).toMatch(/don't start the work/);
  });
  it("is refused after a yes, without an answer, and for the other side", async () => {
    const t = two(), o = await t.buyer.offer(open()), sam = await person(t);
    t.cloud.down = true;
    expect(await said(t.buyer.cancelLink(o.id))).toMatch(/did not answer/);
    t.cloud.down = false;
    await sam.answer(o.link!, "accept");
    expect(await said(sam.cancelLink(o.id))).toMatch(/only the company that sent/);
    expect(await said(t.buyer.cancelLink(o.id))).toMatch(/accepted already/);
    expect([(await t.buyer.read(o.id)).status, t.cloud.rooms.size]).toEqual(["working", 1]);
  });
  it("a yes that lands after that says it did not reach the company", async () => {
    const t = two(), o = await t.buyer.offer({ ...own(price), finishBy: iso(T0 + 24 * H) }), f = t.cloud.fetch; let sent = 0;
    // The mailbox goes between reading the offer and sending the yes. The first entry is the key.
    const w = agreements({ ...t.wo, fetch: (u, i) => { if (i?.method === "POST" && u.endsWith("/items") && ++sent === 2) t.cloud.rooms.clear(); return f(u, i); } });
    const v = await w.answer(o.link!, "accept", trust);
    expect(v.mailbox).toBe("gone"); expect(v.notice).toMatch(/did not reach it/); expect(v.next.join()).toMatch(/don't start|new link/);
  });
  it("a cancelled or declined offer tells the account it is over", async () => {
    const t = two(), o = await t.buyer.offer({ ...own(price), finishBy: iso(T0 + 24 * H) });
    await t.worker.answer(o.link!, "decline"); await t.buyer.read(o.id);
    expect(roomOf(t).ended).toBe(true);
  });
  it("a confirmed one is over only once it is marked paid, so both can still sign about the money", async () => {
    const t = two(), o = await t.buyer.offer({ ...own(price), finishBy: iso(T0 + 24 * H) });
    await t.worker.answer(o.link!, "accept", trust); await t.worker.submit(o.id, "s", { price }); await t.buyer.check(o.id, "s", { ok: true });
    await t.worker.move(o.id, "finish"); await t.buyer.move(o.id, "confirm");
    expect(t.cloud.hits.some((h) => h.path.endsWith("/finished"))).toBe(true); expect(roomOf(t).ended).toBeUndefined();
    await t.buyer.move(o.id, "paid", { text: "bank 1" });
    expect(roomOf(t).ended).toBe(true);
  });
});
