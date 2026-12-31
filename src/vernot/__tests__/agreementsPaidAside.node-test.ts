// A payment signed offline on an offer to end it that had been taken back meanwhile (red team Z1).
import { expect, it } from "vitest";
import { agreements } from "../agreements";
import { H, T0, W, folder, iso, trust, two } from "./rt/kit";

const D = 24 * H;
async function crossed() {
  let down = false; const t: ReturnType<typeof two> = two({ apiKey: "vk_test_b", fetch: (async (u: string, i: RequestInit = {}) => { if (down) throw new TypeError("fetch failed"); return t.cloud.fetch(u, i); }) as never });
  const at = (d: number) => { t.clock.b = t.clock.w = T0 + d * D; t.cloud.now = () => T0 + d * D; };
  const o = await t.buyer.offer({ to: W.keyId, title: "Work", steps: [{ id: "a", what: "A", price: "17.00 USD" }, { id: "b", what: "B", price: "14.00 USD" }], finishBy: iso(T0 + 10 * D) });
  await t.worker.answer(o.link!, "accept", trust); at(1); await t.worker.submit(o.id, "a", { price: "17.00 USD" }); await t.worker.move(o.id, "end_early", { price: "27.00 USD" }); await t.buyer.read(o.id);
  down = true; const off = (p: Promise<unknown>) => p.catch(() => undefined);
  at(1.1); await off(t.buyer.answer(o.id, "agree_end")); await off(t.buyer.move(o.id, "paid", { text: "wire 1" })); at(1.2); await t.worker.submit(o.id, "b", { price: "14.00 USD" });
  at(20); down = false; await t.buyer.read(o.id); return { t, o, person: agreements({ ...t.bo, person: true }) };
}
it("the buyer reads both amounts, what to do and nothing that is okay to pay, also in its list", async () => {
  const { t, o } = await crossed(), v = await t.buyer.read(o.id);
  expect(v.payment).toMatchObject({ status: "held", amount: "31.00 USD", already_signed: "27.00 USD", why: expect.stringMatching(/already signed that it paid 27\.00 USD, on an offer to end it.*A person compares/) });
  expect(v.next.join(" ")).toMatch(/Pay nothing before a person has looked/); expect(v.next.join(" ")).not.toMatch(/The money is owed/);
  expect((await t.buyer.list()).find((x) => x.id === o.id)!.payment!.status).toBe("held");
});
it("the worker still reads what is owed, and what the buyer signed, in money", async () => {
  const { t, o } = await crossed(), v = await t.worker.read(o.id);
  expect(v.payment).toMatchObject({ status: "okay", amount: "31.00 USD", already_signed: "27.00 USD", why: expect.stringMatching(/also signed that it paid 27\.00 USD on an offer/) });
});
it("an agent can't sign that it is paid, a person can, once, with a new reference", async () => {
  const { t, o, person } = await crossed();
  for (const text of ["wire 1", "wire 2", undefined]) await expect(t.buyer.move(o.id, "paid", text ? { text } : {})).rejects.toThrow(/person/i);
  expect((await person.move(o.id, "paid", { text: "wire 2" })).payment).toMatchObject({ status: "sent", amount: "31.00 USD" });
  expect((await person.move(o.id, "paid", { text: "wire 2" })).payment!.status).toBe("sent");
  expect((await t.buyer.read(o.id)).history!.filter((h) => /paid/.test(h.did))).toHaveLength(2);
  expect((await t.worker.move(o.id, "received")).payment!.status).toBe("received"); expect((await t.buyer.read(o.id)).payment!.status).toBe("received");
});
it("so can a person at the terminal, with the agent's own key", async () => {
  const { t, o } = await crossed(); expect((await t.buyer.read(o.id)).next.join(" ")).toContain(`agreement paid ${o.id}`);
  expect((await t.buyer.move(o.id, "paid", { person: true, text: "wire 2" })).payment!.status).toBe("sent");
});
it("what is okay to pay by the mailbox's times is signed as paid in full, and nothing more is said to be owed", async () => {
  let down = false; const t: ReturnType<typeof two> = two({ apiKey: "vk_test_b", fetch: (async (u: string, i: RequestInit = {}) => { if (down) throw new TypeError("fetch failed"); return t.cloud.fetch(u, i); }) as never });
  const at = (d: number) => { t.clock.b = t.clock.w = T0 + d * D; t.cloud.now = () => T0 + d * D; };
  const o = await t.buyer.offer({ to: W.keyId, title: "Work", steps: [{ id: "a", what: "A", price: "17.00 USD" }], finishBy: iso(T0 + 10 * D) }); await t.worker.answer(o.link!, "accept", trust);
  at(1); await t.worker.submit(o.id, "a", { price: "17.00 USD" }); await t.buyer.read(o.id); down = true; at(5); await t.buyer.move(o.id, "dispute", { text: "wrong" }); at(20); down = false; await t.buyer.read(o.id); at(60);
  expect((await t.buyer.read(o.id)).payment).toMatchObject({ status: "okay", amount: "17.00 USD" });
  const p = (await t.buyer.move(o.id, "paid", { text: "wire" })).payment!; expect(p).toMatchObject({ status: "sent", amount: "17.00 USD" }); expect(p.owed).toBeUndefined();
  for (const a of [t.worker, agreements(t.bo), agreements({ ...t.bo, folder: folder() })]) { const v = await a.read(a === t.worker ? o.id : o.link!); expect(v.payment!.status).toBe("sent"); expect(v.payment!.owed).toBeUndefined(); }
});
