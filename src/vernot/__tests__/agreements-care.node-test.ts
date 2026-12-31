// What the simple calls do when something is lost, changed or not who it says it is.
import { describe, expect, it } from "vitest";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agreements } from "../agreements";
import { B, H, T0, W, X, folder, iso, own, trust, two } from "./rt/kit";

const by = { finishBy: iso(T0 + 24 * H) };
async function going(t = two(), price = "5.00 USD") {
  const a = await t.buyer.offer({ ...own(price), ...by });
  await t.worker.answer(a.link!, "accept", trust);
  return { ...t, id: a.id, link: a.link! };
}

describe("agreements, with care", () => {
  it("accepts by the company's website only if that website lists the key, and shows the website, not only the name typed in", async () => {
    const site = (f: (u: string, i?: RequestInit) => Promise<Response>) => async (u: string, i?: RequestInit) => (u.includes("/owner-check") ? new Response(JSON.stringify(u.includes("domain=acme.com") && u.includes(B.keyId) ? { owner_verified: true, owner_domain: "acme.com" } : { owner_verified: false })) : f(u, i));
    const t = two({ domain: "acme.com", name: "Acme" }, {}, site), a = await t.buyer.offer({ ...own("5.00 USD"), ...by });
    await expect(t.worker.answer(a.link!, "accept")).rejects.toThrow(/acme\.com lists the key/);
    await expect(t.worker.answer(a.link!, "accept", { website: "acme-pay.com" })).rejects.toThrow(/does not list/);
    await expect(t.worker.answer(a.link!, "accept", { trust: X.keyId })).rejects.toThrow(/not by the one you trust/);
    await expect(t.worker.answer(a.link!, "accept", { website: "acme.com", id: "0".repeat(64) })).rejects.toThrow(/not the one you read/);
    expect(await t.worker.list()).toEqual([]);
    expect(await t.worker.answer(a.link!, "accept", { website: "https://acme.com" })).toMatchObject({ status: "working", other: { name: "Acme", website: "acme.com" } });
    expect((await t.worker.list())[0].other.website).toBe("acme.com");
  });

  it("gives back the same agreement for the same reference, also when it is finished, and refuses other terms under it", async () => {
    const t = two(), o = { ...own("5.00 USD"), ...by, reference: "PO 7" }, a = await t.buyer.offer(o);
    await t.worker.answer(a.link!, "accept", trust);
    await t.worker.submit(a.id, "s", { price: "5.00 USD" }); await t.buyer.check(a.id, "s", { ok: true, how: "x" }); await t.worker.move(a.id, "finish"); await t.buyer.move(a.id, "confirm");
    expect(await agreements(t.bo).offer({ ...o, finishBy: iso(T0 + 30 * H) })).toMatchObject({ id: a.id, status: "confirmed" });
    await expect(t.buyer.offer({ ...o, ...own("6.00 USD") })).rejects.toThrow(/PO 7 is already used/);
    expect((await t.buyer.offer({ ...o, reference: "PO 8" })).id).not.toBe(a.id);
    // The reference is private: the other company never sees it.
    expect(JSON.stringify(await t.worker.read(a.id))).not.toContain("PO 7");
  });

  it("lets the buyer ask for more steps and time, inside the limit, and counts it only once the worker agrees", async () => {
    const t = await going(two({ monthlyLimit: "10.00 USD" })), more = { addSteps: [{ id: "extra", what: "Also this", price: "4.00 USD" }], finishBy: iso(T0 + 48 * H) };
    await expect(t.buyer.change(t.id, { addSteps: [{ id: "extra", what: "Also this", price: "6.00 USD" }] })).rejects.toThrow(/over the limit/);
    await expect(t.worker.change(t.id, more)).rejects.toThrow();
    await t.buyer.change(t.id, more);
    // Asked for already counts against the limit.
    await expect(t.buyer.offer({ ...own("2.00 USD", "Another"), ...by })).rejects.toThrow(/9\.00 USD of it/);
    expect((await t.worker.answer(t.id, "agree_change")).steps.map((s) => s.id)).toEqual(["s", "extra"]);
    expect(await t.buyer.read(t.id)).toMatchObject({ most: "9.00 USD", finish_by: more.finishBy });
  });

  it("leaves one above a set amount to a person, also when it grows past it later", async () => {
    const t = await going(two({ monthlyLimit: "50.00 USD", askAbove: "6.00 USD" })), one = (price: string) => ({ ...own(price, "Another"), ...by });
    await expect(t.buyer.offer(one("6.01 USD"))).rejects.toThrow(/A person has to send this one: it is over 6\.00 USD/);
    expect((await t.buyer.offer(one("6.00 USD"))).status).toBe("offered");
    await expect(t.buyer.change(t.id, { addSteps: [{ id: "extra", what: "Also this", price: "2.00 USD" }] })).rejects.toThrow(/A person has to send this one/);
    expect((await t.buyer.change(t.id, { finishBy: iso(T0 + 48 * H) })).asked).toBeTruthy();
    for (const askAbove of ["6.00 EUR", "six dollars"]) expect(() => agreements({ ...t.bo, folder: folder(), askAbove })).toThrow();
    // A person at a screen is that person.
    expect((await agreements({ ...t.bo, person: true, folder: folder() }).offer(one("20.00 USD"))).status).toBe("offered");
  });

  it("brings an agreement back from its link after the folder was lost, and does not let a stranger do that", async () => {
    const t = await going();
    await t.worker.start(t.id, "s", { price: "5.00 USD" });
    const again = agreements({ ...t.wo, folder: folder() });
    await expect(agreements({ ...t.wo, identity: X, folder: folder() }).takeIn(t.link)).rejects.toThrow(/signed nothing/);
    expect(await again.takeIn(t.link)).toMatchObject({ id: t.id, you: "worker", status: "working", steps: [{ status: "started" }] });
    // The link may leave out something this side signed, so nothing is signed before it says that nothing is missing.
    await expect(again.submit(t.id, "s", { price: "5.00 USD" })).rejects.toThrow(/say complete/);
    expect((await t.buyer.read(t.id)).steps[0].status).toBe("started");
    expect((await again.takeIn(t.link, { complete: true })).notice ?? "").not.toMatch(/say complete/);
    expect((await again.submit(t.id, "s", { price: "5.00 USD" })).steps[0].status).toBe("to_check");
    expect((await t.buyer.read(t.id)).status).not.toBe("forked");
  });

  it("goes on through files when the mailbox is gone", async () => {
    const t = await going(), dir = folder();
    t.cloud.rooms.clear();
    const v = await t.worker.submit(t.id, "s", { price: "5.00 USD" });
    expect(v).toMatchObject({ mailbox: "gone", steps: [{ status: "to_check" }] });
    expect(v.next.join()).toMatch(/Save this agreement to a file/);
    await t.worker.save(t.id, join(dir, "w.json"));
    expect((await t.buyer.takeIn(join(dir, "w.json"))).steps[0].status).toBe("to_check");
    await t.buyer.check(t.id, "s", { ok: true, how: "Looked at it" }); await t.buyer.save(t.id, join(dir, "b.json"));
    expect((await t.worker.takeIn(join(dir, "b.json"))).steps[0].status).toBe("ok");
    await expect(agreements({ ...t.wo, identity: X, folder: folder() }).takeIn(join(dir, "b.json"))).rejects.toThrow(/signed nothing/);
  });

  it("shows a damaged file, promises no money until it is dealt with, and takes the agreement in again", async () => {
    const t = await going(), f = readdirSync(t.bo.folder).find((x) => x.startsWith(t.id) && x.endsWith(".json"))!;
    writeFileSync(join(t.bo.folder, f), "{ not json");
    const b = agreements(t.bo);
    expect((await b.list())[0]).toMatchObject({ id: t.id, status: "damaged" });
    await expect(b.offer({ ...own("1.00 USD", "Another"), ...by })).rejects.toThrow(/can't be read/);
    expect(await b.takeIn(t.link)).toMatchObject({ id: t.id, status: "working" });
    expect((await b.offer({ ...own("1.00 USD", "Another"), ...by })).status).toBe("offered");
  });

  it("shows both sides a note, and says which files are only the worker's word", async () => {
    const t = await going(), p = join(folder(), "x.txt"); writeFileSync(p, "x");
    await t.worker.move(t.id, "note", { text: "Gate code changed" });
    await t.worker.submit(t.id, "s", { price: "5.00 USD", files: { report: p } }); rmSync(p);
    const v = await t.buyer.read(t.id);
    expect(v.notes).toEqual([{ by: "worker", text: "Gate code changed" }]);
    expect(v.steps[0]).toMatchObject({ files: [{ label: "report" }] });
    expect(v.steps[0].backed_by).toBeUndefined();
    expect(Date.parse(v.steps[0].arrived_at!)).toBeGreaterThan(0);
  });

  it("two calls at once on one agreement do not contradict each other", async () => {
    const t = await going(), again = agreements(t.wo);
    await Promise.all([t.worker.submit(t.id, "s", { price: "5.00 USD" }), again.submit(t.id, "s", { price: "5.00 USD" }), t.worker.move(t.id, "note", { text: "a" }), again.move(t.id, "note", { text: "b" })]);
    const v = await t.buyer.read(t.id);
    expect(v.status).not.toBe("forked"); expect(v.notes).toHaveLength(2); expect(W.keyId).toBe(v.other.key_id);
  });
});
