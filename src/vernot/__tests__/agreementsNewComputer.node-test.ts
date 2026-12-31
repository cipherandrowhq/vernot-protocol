// A buyer who comes back with only a file or a read only link is told what its first computer says.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { agreements } from "../agreements";
import { openItem, parseJobLink, roomPostHash, roomPostSecret, roomReadKey, sealItem } from "../jobRoom";
import { H, T0, W, folder, iso, own, trust, two } from "./rt/kit";

async function blocked() {
  const t = two({ apiKey: "vk_test_b" }), { to: _, ...open } = own("50.00 USD");
  t.cloud.rules = { body: { companies: { block: [W.keyId] } } } as never;
  const o = await t.buyer.offer({ ...open, finishBy: iso(T0 + 100 * H) } as never);
  await t.worker.answer(o.link!, "accept", { ...trust, ...(o.code ? { code: o.code } : {}) });
  await t.worker.submit(o.id, "s", { price: "50.00 USD" }); await t.buyer.read(o.id); await t.buyer.check(o.id, "s", { ok: true, how: "x" });
  const file = join(folder(), "a.json"); writeFileSync(file, JSON.stringify(await t.buyer.file(o.id)));
  return { t, o, file };
}

it("a file taken in on the first computer doesn't make it forget who took the offer", async () => {
  const { t, o, file } = await blocked();
  expect((await t.buyer.read(o.id)).company_barred).toBe(true);
  expect((await t.buyer.takeIn(file)).payment?.status).toBe("held");
  expect((await t.buyer.list()).find((x) => x.id === o.id)?.payment?.status).toBe("held");
});

it("a read only link holds the payment back too, and keeps nothing", async () => {
  const { t, o } = await blocked(), p = parseJobLink(o.link!)!;
  const base = o.link!.split("#")[0], view = `${base}#${p.id}.v${await roomReadKey(p.key)}`, other = agreements({ ...t.bo, folder: folder() });
  expect(parseJobLink(view)?.kind).toBe("view");
  const v = await other.read(view);
  expect([v.payment?.status, v.company_barred, typeof v.agreed_at]).toEqual(["held", true, "string"]);
  expect(await other.list()).toEqual([]);
});

/** A second mailbox with the entries before the buyer's no, as the other company could make it. */
async function refusedCopy() {
  const t = two({ apiKey: "vk_test_b" }), day = 24 * H, o = await t.buyer.offer({ ...own("50.00 USD"), finishBy: iso(T0 + 10 * day) } as never);
  await t.worker.answer(o.link!, "accept", trust); await t.worker.submit(o.id, "s", { price: "50.00 USD" }); await t.buyer.read(o.id);
  const p = parseJobLink(o.link!)!, room = t.cloud.rooms.get(p.id)!, before = [...room.items]; await t.buyer.check(o.id, "s", { ok: false, reason: "broken" });
  const key = "k".repeat(p.key.length), id = "Z".repeat(p.id.length), from = await roomReadKey(p.key), to = await roomReadKey(key);
  t.cloud.rooms.set(id, { post: roomPostHash(await roomPostSecret(key)), by: "Bearer vk_other", emails: [], items: await Promise.all(before.map(async (x) => ({ ...x, ct: await sealItem(id, to, (await openItem(p.id, from, x.ct)) as never) }))) });
  t.clock.b = t.clock.w = T0 + 30 * day; t.cloud.now = () => T0 + 30 * day;
  return { t, o, link: o.link!.replace(p.id, id).replace(p.key, key), view: `${o.link!.split("#")[0]}#${id}.v${to}` };
}
it("on a computer without a copy, a mailbox this account did not make is never okay to pay, by either link, also later", async () => {
  const { t, link, view } = await refusedCopy(), other = agreements({ ...t.bo, folder: folder() });
  for (const l of [link, view]) { const v = await other.read(l); expect([v.payment?.status, v.notice]).toEqual(["held", expect.stringMatching(/did not make this link's mailbox/)]); }
  const v = await other.takeIn(link); expect(v.payment?.status).toBe("held");
  expect((await other.read(v.id)).payment?.status).toBe("held"); expect((await other.list())[0].payment?.status).toBe("held");
  await expect(other.move(v.id, "paid", { text: "ref" })).rejects.toThrow(/did not make this link's mailbox/);
});
it("while VERNOT doesn't say who made the mailbox the payment waits, and its answer frees it", async () => {
  const t = two({ apiKey: "vk_test_b" }), o = await t.buyer.offer({ ...own("50.00 USD"), finishBy: iso(T0 + 100 * H) } as never);
  await t.worker.answer(o.link!, "accept", trust); await t.worker.submit(o.id, "s", { price: "50.00 USD" }); await t.buyer.read(o.id); await t.buyer.check(o.id, "s", { ok: true, how: "x" });
  let mute = true; const other = agreements({ ...t.bo, folder: folder(), fetch: (async (u: string, i?: RequestInit) => { if (mute && u.includes("after=999999999")) throw new TypeError("fetch failed"); return t.cloud.fetch(u, i); }) as never });
  expect((await other.takeIn(o.link!)).payment?.status).toBe("held"); mute = false;
  const v = await other.read(o.id); expect([v.payment?.status, v.notice]).toEqual(["okay", undefined]);
});
it("a copy that was whole keeps signing, and doesn't move to a mailbox its account did not make", async () => {
  const { t, o, link } = await refusedCopy(), file = join(folder(), "a.json"), dir = folder(), other = agreements({ ...t.bo, folder: dir });
  writeFileSync(file, JSON.stringify(await t.buyer.file(o.id))); await other.takeIn(file, { complete: true });
  const v = await other.takeIn(link); expect([v.link, v.payment?.status === "okay", v.notice]).toEqual([undefined, false, expect.stringMatching(/goes on without it/)]);
  expect((await other.takeIn(o.link!)).link).toBe(o.link); await other.move(o.id, "note", { text: "hi" });
  expect((await t.worker.read(o.id)).notes?.at(-1)).toMatchObject({ by: "buyer", text: "hi" });
});
it("a worker's own copy and link stay when somebody sends another mailbox with the same entries", async () => {
  const { t, o, link } = await refusedCopy(); await t.worker.read(o.id); await t.worker.takeIn(link); expect((await t.worker.read(o.id)).link).toBe(o.link);
});
