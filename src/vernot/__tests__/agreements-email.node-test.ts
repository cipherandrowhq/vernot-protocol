// "Ask for a work email at acme.com": nobody accepts without one, the record keeps the check, and Cloud's word decides.
import "./webLocks";
import { describe, expect, it } from "vitest";
import { agreements } from "../agreements";
import { BrowserJobs } from "../jobFolder";
import { createIdentity } from "../sdk";
import { H, T0, iso, own, trust, two } from "./rt/kit";

const price = "5.00 USD", said = (p: Promise<unknown>) => p.then(() => "yes", (e: Error) => e.message);
const open = (more = {}) => { const { to: _, ...o } = own(price); return { ...o, finishBy: iso(T0 + 24 * H), ...more }; };
function storage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } };
}
async function person(t: ReturnType<typeof two>) {
  const seed = crypto.getRandomValues(new Uint8Array(32)), { identity: _, folder: __, ...o } = t.wo;
  return agreements({ ...o, identity: await createIdentity({ seed }), seed, person: true, name: "Sam", folder: new BrowserJobs(storage(), "vernot.job.") });
}

describe("an offer that asks for a work email", () => {
  it("is accepted only after the code, and both sides hold the check without the address", async () => {
    const t = two(), o = await t.buyer.offer(open({ askEmail: "https://www.Acme.com/" })), sam = await person(t);
    expect(o.work_email).toEqual({ site: "acme.com" });
    expect((await sam.read(o.link!)).work_email).toEqual({ site: "acme.com" });
    expect(await said(sam.answer(o.link!, "accept"))).toMatch(/asks for a work email at acme\.com/);
    expect((await t.buyer.read(o.id)).status).toBe("offered");
    await sam.emailCode(o.link!, "sam@acme.com");
    expect(await said(sam.confirmEmail(o.link!, "000000"))).toMatch(/That code is wrong/);
    expect(await sam.confirmEmail(o.link!, "123 456")).toMatchObject({ site: "acme.com" });
    expect((await sam.read(o.link!)).work_email?.confirmed_at).toBeTruthy();
    const s = await sam.answer(o.link!, "accept"), b = await t.buyer.read(o.id), check = { what: "work_email", of: "worker", value: "acme.com", by: "VERNOT Cloud", at: expect.any(String) };
    expect([s.checks, b.checks, b.notice, b.work_email]).toEqual([[check], [check], undefined, undefined]);
    expect(JSON.stringify([s, b, await t.buyer.list()])).not.toContain("sam@");
    await sam.submit(o.id, "s", { price });
    expect((await t.buyer.check(o.id, "s", { ok: true })).payment?.status).toBe("okay");
    expect((await t.buyer.list())[0].payment?.status).toBe("okay");
  });
  it("declining and asking for a change need no email", async () => {
    const t = two(), o = await t.buyer.offer(open({ askEmail: "acme.com" })), sam = await person(t);
    await sam.answer(o.link!, "ask", { reason: "Friday?" });
    expect((await sam.answer(o.link!, "decline")).status).toBe("declined");
  });
  it("a yes that only claims an email is shown to the buyer and its money is held", async () => {
    const t = two(), o = await t.buyer.offer(open({ askEmail: "acme.com" })), sam = await person(t), room = [...t.cloud.rooms.values()][0];
    await sam.emailCode(o.link!, "sam@acme.com"); await sam.confirmEmail(o.link!, "123456"); await sam.answer(o.link!, "accept");
    room.emails.length = 0; // What Cloud would say had it never sent a code.
    expect((await t.buyer.read(o.id)).notice).toMatch(/no record of it/);
    await sam.submit(o.id, "s", { price });
    expect((await t.buyer.check(o.id, "s", { ok: true })).payment).toMatchObject({ status: "held" });
    expect((await t.buyer.list())[0].payment).toMatchObject({ status: "held" });
  });
  it("is part of what makes two offers the same one, works for a named key, and refuses public mail", async () => {
    const t = two(), a = await t.buyer.offer(open()), b = await t.buyer.offer(open({ askEmail: "acme.com" }));
    expect(b.id).not.toBe(a.id);
    expect((await t.buyer.offer(open({ askEmail: "acme.com" }))).id).toBe(b.id);
    const c = await t.buyer.offer({ ...own(price, "Other"), finishBy: iso(T0 + 24 * H), askEmail: "acme.com" });
    expect(await said(t.worker.answer(c.link!, "accept", trust))).toMatch(/work email/);
    await t.worker.emailCode(c.link!, "bo@acme.com"); await t.worker.confirmEmail(c.link!, "123456");
    expect((await t.worker.answer(c.link!, "accept", trust)).status).toBe("working");
    for (const x of ["gmail.com", "not a site"]) expect(await said(t.buyer.offer(open({ askEmail: x })))).toMatch(/gmail|like acme/);
  });
  it("one without the option saves only that somebody with the link said yes", async () => {
    const t = two(), o = await t.buyer.offer(open()), sam = await person(t);
    expect((await sam.answer(o.link!, "accept")).checks).toBeUndefined();
    expect(t.cloud.mails).toEqual([]);
  });
});
