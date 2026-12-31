// What was right when it was signed keeps its saved agreement open, whatever time the mailbox gives it later.
import { expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agreements } from "../agreements";
import { H, T0, W, iso, trust, two } from "./rt/kit";

const D = 24 * H;
it("a payment that the mailbox's times speak against stays in the buyer's record, with a word about it", async () => {
  let down = false; const t = two({ apiKey: "vk_test_b", fetch: (async (u: string, i: RequestInit = {}) => { if (down) throw new TypeError("fetch failed"); return t.cloud.fetch(u, i); }) as never });
  const at = (d: number) => { t.clock.b = t.clock.w = T0 + d * D; t.cloud.now = () => T0 + d * D; };
  const o = await t.buyer.offer({ to: W.keyId, title: "Work", steps: [{ id: "a", what: "A", price: "20.00 USD" }], finishBy: iso(T0 + 10 * D) });
  await t.worker.answer(o.link!, "accept", trust); await t.buyer.read(o.id);
  // The work was in the mailbox before the buyer's cancel, which had not seen it, so silence approves it.
  at(1); await t.worker.submit(o.id, "a", { price: "20.00 USD" }); down = true; await t.buyer.move(o.id, "cancel"); at(2); down = false; await t.buyer.read(o.id);
  at(20); await t.buyer.move(o.id, "paid", { text: "ref" });
  // Without the times of the worker's entries nobody can tell which came first, and the payment does not fit any more.
  const file = join(t.bo.folder, `${o.id}.json`), k = JSON.parse(readFileSync(file, "utf8")) as { events: { message: { content: string } }[]; posted: Record<string, number>; link?: string };
  const own = Object.keys(k.posted).filter((h) => k.posted[h] > T0 + 1.5 * D);
  k.posted = Object.fromEntries(own.map((h) => [h, k.posted[h]])); delete k.link; writeFileSync(file, JSON.stringify(k));
  const v = await agreements(t.bo).read(o.id);
  expect([v.payment?.status, v.notice]).toEqual(["sent", expect.stringMatching(/not by when the mailbox had each entry/)]);
});
