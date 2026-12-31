// "Extra private": one choice for sensitive work.
import "./webLocks";
import { describe, expect, it } from "vitest";
import { agreements, type Agreements, type OfferInput } from "../agreements";
import { type Job, type JobDesk } from "../job";
import { b64url } from "../receipts/link";
import { fetchRoom, joinJobRoom, parseJobLink, readerFor, roomPostSecret, roomReadKey, sealItem } from "../jobRoom";
import { B, H, T0, W, X, folder, iso, own, two } from "./rt/kit";

const price = "5.00 USD", said = (p: Promise<unknown>) => p.then(() => "yes", (e: Error) => e.message);
const open = (more: Partial<OfferInput> = {}) => { const { to: _, ...o } = own(price); return { ...o, finishBy: iso(T0 + 24 * H), ...more }; };
const PRIVATE = { askEmail: "acme.com", extraPrivate: true };

describe("Extra private: the choice", () => {
  it("hides the link until a work email is confirmed, and always comes with a code", async () => {
    const t = two(), o = await t.buyer.offer(open(PRIVATE));
    expect(o.code).toMatch(/^\S{6,}$/);
    expect(o.work_email).toMatchObject({ site: "acme.com", hides_terms: true });
    expect([...t.cloud.rooms.values()][0].readers).toHaveLength(1);
    expect(await said(t.worker.read(o.link!))).toMatch(/only to people at acme\.com/);
    await t.worker.emailCode(o.link!, "sam@acme.com"); await t.worker.confirmEmail(o.link!, "123456");
    expect(await said(t.worker.answer(o.link!, "accept", { trust: o.your_key_id }))).toMatch(/needs the code/);
    expect(await said(t.worker.answer(o.link!, "accept", { trust: o.your_key_id, code: "WRONG-CODE" }))).toMatch(/code is not right/);
    expect((await t.worker.answer(o.link!, "accept", { trust: o.your_key_id, code: o.code })).status).toBe("working");
  });
  it("needs the website of the company it is for, and can't be loosened or negotiated", async () => {
    const { buyer } = two();
    expect(await said(buyer.offer(open({ extraPrivate: true })))).toMatch(/needs askEmail/);
    expect(await said(buyer.offer(open({ ...PRIVATE, hideUntilEmail: false })))).toMatch(/always hides/);
    expect(await said(buyer.offer(open({ ...PRIVATE, code: false })))).toMatch(/always hides/);
    expect(await said(buyer.offer(open({ ...PRIVATE, negotiate: { hours: 24 } } as Partial<OfferInput>)))).toMatch(/can't be negotiated/);
  });
  it("asked twice it is one offer, and never the plain one", async () => {
    const { buyer } = two(), plain = await buyer.offer(open()), a = await buyer.offer(open(PRIVATE));
    expect(a.id).not.toBe(plain.id);
    expect((await buyer.offer(open(PRIVATE))).id).toBe(a.id);
  });
  it("an owner can ask for it on every offer", async () => {
    const t = two(); t.cloud.rules = { body: { extra_private: true } };
    expect(await said(t.buyer.offer(open()))).toMatch(/wants every offer Extra private/);
    expect(t.cloud.rooms.size).toBe(0);
    expect((await t.buyer.offer(open(PRIVATE))).status).toBe("offered");
  });
});

const DAY = 24 * H, deskOf = (a: Agreements) => (a as unknown as { desk(): JobDesk }).desk();
type World = ReturnType<typeof two>;
const taken = async (t: World, more: Partial<OfferInput> = {}, who: Agreements = t.worker) => {
  const o = await t.buyer.offer(open({ ...PRIVATE, finishBy: iso(T0 + 60 * DAY), ...more }));
  await who.emailCode(o.link!, "sam@acme.com"); await who.confirmEmail(o.link!, "123456");
  return o;
};
const accept = async (t: World, more: Partial<OfferInput> = {}) => { const o = await taken(t, more); await t.worker.answer(o.link!, "accept", { trust: o.your_key_id, code: o.code }); return o; };
/** Everything the link's key opens, as somebody Cloud let in would get it. */
const withLink = async (t: World, link: string) => {
  const p = parseJobLink(link)!, secret = await roomPostSecret(p.key);
  return { p, secret, items: (await fetchRoom({ apiUrl: "https://cloud.test", fetch: t.cloud.fetch as never, id: p.id, read: await roomReadKey(p.key), reader: readerFor(B)!(secret) })).items };
};

describe("Extra private: the new key", () => {
  it("both work on as always, and the link shows nothing written after both signed", async () => {
    const t = two(), o = await accept(t);
    expect((await t.buyer.read(o.id)).extra_private?.since).toMatch(/^20/);
    await t.buyer.move(o.id, "note", { text: "The secret is in the safe" });
    expect((await t.worker.read(o.id)).notes).toEqual([{ by: "buyer", text: "The secret is in the safe" }]);
    await t.worker.submit(o.id, "s", { price });
    const done = await t.buyer.check(o.id, "s", { ok: true });
    expect(done.payment?.status).toBe("okay"); expect(done.notice).toBeUndefined(); expect((await t.worker.read(o.id)).payment?.status).toBe("okay");
    const { items } = await withLink(t, o.link!), kinds = items.map((x) => Object.keys(x.item ?? {}).find((k) => k !== "v"));
    expect(kinds.filter((k) => k === "event")).toHaveLength(2);
    expect(kinds.filter((k) => k === "sealed").length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(items)).not.toContain("secret is in");
  });
  it("whoever else reads the link is told it is private: no state, no money, also when one side left an entry readable", async () => {
    const t = two(), o = await accept(t), eve = agreements({ ...t.wo, identity: X, folder: folder() });
    await eve.emailCode(o.link!, "eve@acme.com"); await eve.confirmEmail(o.link!, "123456");
    // The worker's own program can post its result unlocked while the buyer's "no" stays locked.
    const { p } = await withLink(t, o.link!); await t.worker.submit(o.id, "s", { price });
    const job = await fromFolder(t.wo, o.id), read = await roomReadKey(p.key);
    for (const e of job.log.events().slice(2)) t.cloud.rooms.get(p.id)!.items.push({ n: t.cloud.rooms.get(p.id)!.items.length + 1, at: iso(T0), ct: await sealItem(p.id, read, { v: 1, event: e.envelope }) });
    const v = await eve.read(o.link!);
    expect(v).toMatchObject({ status: "private", used: null, you: "neither" });
    expect([v.payment, v.notes, v.history, v.asked]).toEqual([undefined, undefined, undefined, undefined]);
    expect(v.steps.map((s) => s.status)).toEqual(["private"]); expect(v.next.join()).toMatch(/only they can read/);
    // The two companies still read every one of them.
    expect((await t.buyer.read(o.id)).steps[0].status).toBe("to_check");
  });
  it("a second copy of the folder, and a folder that was lost, read all of it with the same key", async () => {
    const t = two(), o = await accept(t); await t.worker.submit(o.id, "s", { price }); await t.buyer.check(o.id, "s", { ok: true });
    const again = agreements({ ...t.wo, folder: folder() }), v = await again.takeIn(o.link!);
    expect([v.status, v.steps[0].status, v.payment?.status]).toEqual(["working", "ok", "okay"]);
    const b2 = agreements({ ...t.bo, folder: folder() });
    expect((await b2.read(o.link!)).steps[0].status).toBe("ok"); await b2.takeIn(o.link!); expect((await b2.read(o.id)).payment?.status).toBe("okay");
  });
  it("works for an offer to one named key, with no code", async () => {
    const t = two(), o = await t.buyer.offer({ ...own(price), ...PRIVATE, finishBy: iso(T0 + DAY) });
    expect(o.code).toBeUndefined();
    await t.worker.emailCode(o.link!, "sam@acme.com"); await t.worker.confirmEmail(o.link!, "123456");
    await t.worker.answer(o.link!, "accept", { trust: B.keyId }); await t.worker.submit(o.id, "s", { price });
    expect((await t.buyer.read(o.id)).steps[0].status).toBe("to_check");
  });
  it("a question before the yes stays readable, or nobody could read the yes", async () => {
    const t = two(), o = await taken(t), net = t.cloud.fetch;
    await t.worker.answer(o.link!, "ask", { reason: "Can it be Monday?", trust: o.your_key_id, code: o.code });
    await t.worker.answer(o.link!, "accept", { trust: o.your_key_id, code: o.code });
    void net; const v = await t.buyer.read(o.id); expect([v.status, v.notes?.length]).toEqual(["working", 1]);
  });
  it("a note from before the buyer knew of the yes goes in locked, and both keep one record", async () => {
    const t = two(), o = await taken(t);
    t.cloud.down = true; await t.buyer.move(o.id, "note", { text: "Written offline" }); t.cloud.down = false;
    await t.worker.answer(o.link!, "accept", { trust: o.your_key_id, code: o.code }); await t.buyer.read(o.id);
    expect((await t.worker.read(o.id)).notes).toEqual([{ by: "buyer", text: "Written offline" }]);
    expect(JSON.stringify((await withLink(t, o.link!)).items)).not.toContain("Written offline");
  });
  it("a saved file is whole and checks by itself", async () => {
    const t = two(), o = await accept(t); await t.worker.submit(o.id, "s", { price }); const f = await t.buyer.file(o.id);
    expect(f.events).toHaveLength(4);
  });
});

/** The saved copy of one side, as its own job. */
async function fromFolder(o: World["wo"], id: string): Promise<Job> { return (agreements(o) as unknown as { one(id: string, f: (h: { job: Job }) => Promise<Job>): Promise<Job> }).one(id, async (h) => h.job); }

describe("Extra private: what doesn't open", () => {
  it("counts for nothing, is counted aloud, and the time of an entry is that of the first item that opens", async () => {
    const t = two(), o = await accept(t), { p } = await withLink(t, o.link!), read = await roomReadKey(p.key), room = t.cloud.rooms.get(p.id)!;
    const put = async (sealed: string, at: number) => room.items.push({ n: room.items.length + 1, at: iso(at), ct: await sealItem(p.id, read, { v: 1, sealed }) });
    await put(b64url(crypto.getRandomValues(new Uint8Array(900))), T0 - DAY); await put("nonsense!", T0 - DAY);
    const v = await t.buyer.read(o.id); expect(v.extra_private?.unopened).toBe(2); expect(v.notice).toMatch(/2 entries .*can't be opened/); expect(v.status).toBe("working");
    await t.worker.submit(o.id, "s", { price });
    const w = await t.buyer.read(o.id); expect(w.extra_private?.unopened).toBe(2);
    expect(Date.parse(w.steps[0].arrived_at!)).toBeGreaterThanOrEqual(T0 - 1000);
    expect((await t.worker.read(o.id)).steps[0].arrived_at).toBe(w.steps[0].arrived_at);
  });
  it("one put in before the yes is looked at again after it", async () => {
    const t = two(), o = await taken(t), { p } = await withLink(t, o.link!), room = t.cloud.rooms.get(p.id)!;
    room.items.push({ n: room.items.length + 1, at: iso(T0), ct: await sealItem(p.id, await roomReadKey(p.key), { v: 1, sealed: "AAAA" }) });
    expect((await t.buyer.read(o.id)).extra_private).toEqual({});
    await t.worker.answer(o.link!, "accept", { trust: o.your_key_id, code: o.code });
    expect((await t.buyer.read(o.id)).extra_private?.unopened).toBe(1);
  });
});

describe("Extra private: a wrong key in the acceptance", () => {
  /** A company whose own program signs a yes with a `check` that fits nothing, and hands work in at once. */
  async function cheat(t: World) {
    const o = await t.buyer.offer({ ...own(price), ...PRIVATE, finishBy: iso(T0 + 60 * DAY) });
    await t.worker.emailCode(o.link!, "sam@acme.com"); const { site, at } = await t.worker.confirmEmail(o.link!, "123456");
    const desk = deskOf(t.worker), room = await joinJobRoom(o.link!, { apiUrl: "https://cloud.test", fetch: t.cloud.fetch as never, reader: readerFor(W) });
    const [who] = await room.people(W.keyId); desk.trust(who.record);
    const { job } = await room.sync(desk), raw = job as unknown as { put(e: string, f: object): Promise<unknown> }, half = job!.log.offer.body.terms as { private: never };
    const { privateYes } = await import("../jobPrivate"), yes = privateYes(W, job!.id, half.private);
    await raw.put("accept", { checks: [{ what: "work_email", of: "worker", value: site, by: "VERNOT Cloud", at }], private: { ...yes, check: b64url(new Uint8Array(32)) } });
    await job!.begin("s", {}, { amount: 500 }); await job!.end("s", null);
    // Its own program would lock with a key only it knows.
    const p = parseJobLink(o.link!)!, read = await roomReadKey(p.key), mine = t.cloud.rooms.get(p.id)!;
    for (const [i, e] of job!.log.events().slice(1).entries()) { const n = mine.items.length + 1; mine.items.push({ n, at: iso(T0), ct: await sealItem(p.id, read, i ? { v: 1, sealed: b64url(crypto.getRandomValues(new Uint8Array(700))) } : { v: 1, event: e.envelope }) }); job!.log.hadAt(e.hash, T0); }
    return { o, job: job!, desk, room };
  }
  it("is said at once, an agent goes no further, and one cancel keeps silence from ever costing anything, on both sides", async () => {
    const t = two(), { o, job, desk } = await cheat(t), v = await t.buyer.read(o.id);
    expect(v.extra_private).toMatchObject({ wrong_key: true }); expect(v.notice).toMatch(/private key in their acceptance is wrong.*Cancel it before 20/);
    for (const f of [() => t.buyer.check(o.id, "s", { ok: true }), () => t.buyer.move(o.id, "end_early", { price: "1.00 USD" }), () => t.buyer.change(o.id, { finishBy: iso(T0 + 70 * DAY) }), () => t.buyer.answer(o.id, "agree_end")]) expect(await said(f())).toMatch(/private key|nothing was handed in/);
    const c = await t.buyer.move(o.id, "cancel");
    expect(c.status).toBe("disputed"); expect(c.cancelled_by).toEqual(["buyer"]); expect(c.notice).toMatch(/dispute is signed/);
    // The cheat reads both, and by its own copy nothing is owed, however long everyone is silent.
    const theirs = await joinJobRoom(o.link!, { apiUrl: "https://cloud.test", fetch: t.cloud.fetch as never, reader: readerFor(W) });
    await theirs.sync(desk);
    t.clock.w = t.clock.b = T0 + 50 * DAY;
    expect(job.state().disputes).toEqual(["buyer"]); expect(job.state().pay?.status).not.toBe("okay"); expect(job.state().steps.s.unanswered).toBeUndefined();
    expect((await t.buyer.read(o.id)).payment?.status).not.toBe("okay");
  });
  it("the same when it says it is finished, and the list says the money is held", async () => {
    const t = two(), { o } = await cheat(t);
    await t.buyer.read(o.id); expect((await t.buyer.list()).find((x) => x.id === o.id)?.extra_private).toMatchObject({ wrong_key: true });
  });
});

describe("Extra private: the record's own rules", () => {
  it("a yes with no key, a change to the key, and an older package each stop with a plain sentence", async () => {
    const t = two(), o = await taken(t, {}), desk = deskOf(t.buyer);
    const job = await desk.draft({ to: W.keyId, title: "x", steps: [{ id: "a", kind: "agreement@1", by: "worker", input: { text: "t" } }], finishBy: iso(T0 + DAY), private: true });
    expect(job.log.wouldRefuse("worker", "accept", {}, T0)).toMatch(/Extra private, and the yes to it has no key/);
    const plain = await desk.draft({ to: W.keyId, title: "x", steps: [{ id: "a", kind: "agreement@1", by: "worker", input: { text: "t" } }], finishBy: iso(T0 + DAY) });
    expect(plain.log.wouldRefuse("worker", "accept", { private: {} }, T0)).toMatch(/not Extra private/);
    void o;
  });
});
