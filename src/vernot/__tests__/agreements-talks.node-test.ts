// Two agents trade offers before either is bound: the normal way through, and everything a limit, a round or a person stops.
import "./webLocks";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agreements, type AgreementsOptions } from "../agreements";
import type { Deal } from "../agreementTalks";
import { B, H, T0, W, X, folder, iso, own, two } from "./rt/kit";

const said = (p: Promise<unknown>) => p.then(() => "yes", (e: Error) => e.message);
const trust = { trust: B.keyId }, by = { finishBy: iso(T0 + 100 * H) };
const both = (b: Partial<AgreementsOptions> = {}, w: Partial<AgreementsOptions> = {}) => two({ monthlyLimit: "1000.00 USD", negotiate: "auto", ...b }, { negotiate: "auto", ...w });
const open = (t: ReturnType<typeof both>, more = {}, neg = {}) => t.buyer.offer({ ...own("200.00 USD"), ...by, ...more, negotiate: { limit: "250.00 USD", ...neg } });
/** To an agreed 240: 200, 260, 240. */
const agreed = async (t: ReturnType<typeof both>, neg = {}) => {
  const o = await open(t, {}, neg), c = await t.worker.talks.counter(o.link!, { price: "260.00 USD", limits: { limit: "230.00 USD" }, ...trust });
  await t.buyer.talks.counter(o.id, { price: "240.00 USD" });
  return { id: o.id, link: o.link!, wid: c.id };
};

describe("two agents agree on a price", () => {
  it("goes from the first offer to a signed agreement, and only the last one binds", async () => {
    const t = both(), a = await agreed(t);
    expect((await t.worker.read(a.id)).negotiation).toMatchObject({ status: "open", your_turn: true, left: { you: 2, them: 1 }, offers: [{ price: "200.00 USD" }, { price: "260.00 USD" }, { price: "240.00 USD" }] });
    expect((await t.worker.talks.deal(a.id)).negotiation).toMatchObject({ status: "agreed" });
    expect((await t.buyer.read(a.id)).status).toBe("offered");
    const made = await t.buyer.talks.deal(a.id);
    expect(made).toMatchObject({ status: "offered", most: "240.00 USD", you: "buyer" });
    const v = await t.worker.talks.deal(a.id);
    expect(v).toMatchObject({ id: made.id, status: "working", most: "240.00 USD" });
    expect((await t.buyer.read(made.id)).status).toBe("working");
    expect(await t.buyer.read(a.id)).toMatchObject({ status: "cancelled", negotiation: { status: "replaced", became: made.id }, next: [expect.stringContaining(made.id)] });
    // Asked again, on both sides, also after a restart: the same agreement, nothing new.
    for (const x of [t.buyer, t.worker, agreements(t.bo), agreements(t.wo)]) expect((await x.talks.deal(a.id)).id).toBe(made.id);
    expect((await t.buyer.list()).length).toBe(2);
  });
  it("works for whoever has the link, and the final offer goes to the one who answered", async () => {
    const t = both(), { to: _, ...rest } = own("200.00 USD"), o = await t.buyer.offer({ ...rest, ...by, code: true, negotiate: { limit: "250.00 USD" } });
    expect(await said(t.worker.talks.counter(o.link!, { price: "240.00 USD", ...trust }))).toMatch(/code/);
    const c = await t.worker.talks.counter(o.link!, { price: "240.00 USD", ...trust, code: o.code });
    await t.buyer.talks.deal(o.id);
    expect(await t.worker.talks.deal(c.id)).toMatchObject({ status: "working", most: "240.00 USD" });
  });
  it("a date can move alone, a template keeps its steps, and more steps keep their shares", async () => {
    const t = both(), o = await t.buyer.offer({ to: W.keyId, template: "delivery", details: { order: "1", from: "A", to: "B" }, price: "48.00 USD", ...by, negotiate: { limit: "60.00 USD", latest: iso(T0 + 200 * H) } });
    const c = await t.worker.talks.counter(o.link!, { finishBy: iso(T0 + 150 * H), ...trust });
    await t.buyer.talks.deal(o.id);
    expect(await t.worker.talks.deal(c.id)).toMatchObject({ finish_by: iso(T0 + 150 * H), most: "48.00 USD" });
    const p = await t.buyer.offer({ to: W.keyId, title: "Two", steps: [{ id: "a", what: "A", price: "10.00 USD" }, { id: "b", what: "B", price: "20.00 USD" }], ...by, negotiate: { limit: "40.00 USD" } });
    const d = await t.worker.talks.counter(p.link!, { price: "31.00 USD", ...trust });
    await t.buyer.talks.deal(p.id);
    expect((await t.worker.talks.deal(d.id)).steps.map((s) => s.most)).toEqual(["10.33 USD", "20.67 USD"]);
  });
  it("notes read as plain words, also in the history", async () => {
    const t = both(), o = await open(t);
    await t.worker.talks.counter(o.link!, { price: "240.00 USD", reason: "Fuel went up", ...trust });
    const v = await t.buyer.read(o.id);
    expect(JSON.stringify([v.notes, v.history])).not.toContain("vernot-talk");
    expect(v.notes!.at(-1)!.text).toMatch(/^Offers 240\.00 USD, finished by .* "Fuel went up" Nobody is bound yet\.$/);
  });
});

describe("the switch", () => {
  it("is off until a person sets it, on both sides", async () => {
    expect(await said(open(both({ negotiate: undefined })))).toMatch(/negotiating is off/);
    const t = both({}, { negotiate: undefined }), o = await open(t);
    expect(await said(t.worker.talks.counter(o.link!, { price: "240.00 USD", ...trust }))).toMatch(/negotiating is off/);
    expect((await t.worker.answer(o.link!, "accept", trust)).status).toBe("working");
  });
  it("an offer that was not opened to offers takes none", async () => {
    const t = both(), o = await t.buyer.offer({ ...own("200.00 USD"), ...by });
    expect(await said(t.worker.talks.counter(o.link!, { price: "240.00 USD", ...trust }))).toMatch(/did not open it to negotiation/);
  });
  it("an owner's rule on the account counts, the stricter of the two, and only it allows more rounds", async () => {
    let rule: object = { mode: "auto" };
    const o = (n?: number) => { const t = both({ negotiate: undefined }); t.cloud.rules = { body: { negotiate: rule } }; return open(t, {}, n ? { rounds: n } : {}); };
    expect((await o()).negotiation).toMatchObject({ left: { you: 2, them: 3 } });
    expect(await said(o(5))).toMatch(/up to 3 offers\. An owner of an Enterprise account can set more/);
    rule = { mode: "auto", rounds: 5 };
    expect((await o(5)).negotiation).toMatchObject({ left: { you: 4, them: 5 } });
    const u = both(); u.cloud.rules = { body: { negotiate: { mode: "off" } } };
    expect(await said(open(u))).toMatch(/negotiating is off/);
    u.cloud.rules = { body: { negotiate: { mode: "auto", rounds: 99 } } };
    expect(await said(open(u))).toMatch(/can't be read/);
  });
});

describe("rounds and time", () => {
  it("three offers each, then only yes or no, and nothing is owed", async () => {
    const t = both(), o = await open(t), w = await t.worker.talks.counter(o.link!, { price: "300.00 USD", ...trust });
    await t.buyer.talks.counter(o.id, { price: "210.00 USD" }); await t.worker.talks.counter(w.id, { price: "290.00 USD" });
    await t.buyer.talks.counter(o.id, { price: "220.00 USD" }); await t.worker.talks.counter(w.id, { price: "245.00 USD" });
    expect(await said(t.buyer.talks.counter(o.id, { price: "230.00 USD" }))).toMatch(/made all 3 of your offers/);
    expect((await t.buyer.talks.deal(o.id)).most).toBe("245.00 USD");
  });
  it("one at a time: nobody bids twice in a row", async () => {
    const t = both(), o = await open(t);
    expect(await said(t.buyer.talks.counter(o.id, { price: "210.00 USD" }))).toMatch(/wait for the other company/);
    const w = await t.worker.talks.counter(o.link!, { price: "300.00 USD", ...trust });
    expect(await said(t.worker.talks.counter(w.id, { price: "290.00 USD" }))).toMatch(/wait for the other company/);
  });
  it("ends by itself, and an agreed deal can still be finished after a night", async () => {
    const t = both(), o = await open(t, {}, { hours: 2 }), w = await t.worker.talks.counter(o.link!, { price: "240.00 USD", ...trust });
    const u = both(), a = await agreed(u, { hours: 2 }); await u.worker.talks.deal(a.id);
    t.clock.b = t.clock.w = u.clock.b = u.clock.w = T0 + 12 * H;
    expect(await said(t.buyer.talks.deal(o.id))).toMatch(/time for this negotiation is over/);
    expect(await said(t.worker.talks.counter(w.id, { price: "230.00 USD" }))).toMatch(/over|wait/);
    expect(await t.buyer.read(o.id)).toMatchObject({ status: "expired", negotiation: { status: "over" }, next: ["The time to agree ran out. Nothing is owed."] });
    await u.buyer.talks.deal(a.id);
    expect((await u.worker.talks.deal(a.id)).status).toBe("working");
  });
  it("either side can walk away", async () => {
    const t = both(), a = await agreed(t);
    await t.worker.answer(a.id, "decline", { reason: "Too little" });
    expect(await said(t.buyer.talks.deal(a.id))).toMatch(/nothing left to negotiate|declined/);
    expect((await t.buyer.read(a.id)).negotiation!.status).toBe("over");
  });
});

describe("private limits", () => {
  it("the buyer's agent can't offer or agree past the most, or later than the latest, and the refusal has no number", async () => {
    const t = both(), o = await open(t), w = await t.worker.talks.counter(o.link!, { price: "250.01 USD", ...trust });
    const no = [await said(t.buyer.talks.deal(o.id)), await said(t.buyer.talks.counter(o.id, { price: "250.02 USD" }))];
    for (const m of no) { expect(m).toMatch(/outside what a person allowed/); expect(m).not.toMatch(/\d/); }
    expect((await t.buyer.talks.counter(o.id, { price: "250.00 USD" })).negotiation!.offers.at(-1)!.price).toBe("250.00 USD");
    await t.worker.talks.counter(w.id, { price: "245.00 USD", finishBy: iso(T0 + 101 * H) });
    expect(await said(t.buyer.talks.deal(o.id))).toMatch(/too many offers were outside/);
  });
  it("the worker's agent can't go below its floor, and without one not below the first offer", async () => {
    const t = both(), o = await open(t);
    expect(await said(t.worker.talks.counter(o.link!, { price: "229.00 USD", limits: { limit: "230.00 USD" }, ...trust }))).toMatch(/outside/);
    const w = await t.worker.talks.counter(o.link!, { price: "260.00 USD", ...trust });
    await t.buyer.talks.counter(o.id, { price: "220.00 USD" });
    expect(await said(t.worker.talks.deal(w.id))).toMatch(/outside/);
    expect(await said(t.worker.talks.counter(w.id, { price: "221.00 USD", limits: { limit: "200.00 USD" } }))).toMatch(/limits are set once/);
    const u = both(), p = await open(u);
    expect(await said(u.worker.talks.counter(p.link!, { price: "199.00 USD", ...trust }))).toMatch(/outside/);
    expect(await said(u.worker.talks.counter(p.link!, { finishBy: iso(T0 + 90 * H), ...trust }))).toMatch(/outside/);
  });
  it("three tries past it and a person takes over", async () => {
    const t = both(), o = await open(t); await t.worker.talks.counter(o.link!, { price: "300.00 USD", ...trust });
    for (const p of ["299.00 USD", "280.00 USD", "260.00 USD"]) await said(t.buyer.talks.counter(o.id, { price: p }));
    expect(await said(t.buyer.talks.counter(o.id, { price: "210.00 USD" }))).toMatch(/person has to take over/);
    expect(await said(agreements(t.bo).talks.counter(o.id, { price: "210.00 USD" }))).toMatch(/take over/);
    await t.buyer.talks.setLimits(o.id, { limit: "300.00 USD" });
    expect(await said(t.buyer.talks.deal(o.id))).toBe("yes");
  });
  it("needs a limit from a person, and one that fits the first offer", async () => {
    expect(await said(open(both(), {}, { limit: undefined }))).toMatch(/person sets the most/);
    expect(await said(open(both(), {}, { limit: "199.00 USD" }))).toMatch(/already outside/);
    expect(await said(open(both(), {}, { limit: "250.00 EUR" }))).toMatch(/in USD/);
  });
  it("never leaves the folder: not in the mailbox, the saved file, a view or an error", async () => {
    const t = both(), o = await open(t, {}, { limit: "251.37 USD", latest: iso(T0 + 137 * H) }), errors: string[] = [];
    const w = await t.worker.talks.counter(o.link!, { price: "260.00 USD", limits: { limit: "231.19 USD" }, ...trust });
    errors.push(await said(t.buyer.talks.deal(o.id)), await said(t.buyer.talks.counter(o.id, { price: "255.00 USD" })));
    await t.buyer.talks.counter(o.id, { price: "240.00 USD" }); await t.worker.talks.deal(w.id); const made = await t.buyer.talks.deal(o.id); await t.worker.talks.deal(w.id);
    const seen = (dir: string) => readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.stringify(JSON.parse(readFileSync(join(dir, f), "utf8")).events)).join();
    const out = JSON.stringify([errors, await t.buyer.list(), await t.worker.list(), await t.buyer.read(o.id), await t.worker.read(w.id), await t.buyer.file(o.id), await t.buyer.file(made.id), await t.worker.file(w.id)]);
    for (const x of [out, seen(t.bo.folder as string), seen(t.wo.folder as string)]) for (const secret of ["251.37", "25137", "231.19", "23119", iso(T0 + 137 * H), String(T0 + 137 * H)]) expect(x).not.toContain(secret);
    // The saved file of the first offer does not open the mailbox of the final one either.
    expect(out).not.toMatch(/"link":"vernot/); expect(JSON.stringify(await t.buyer.file(o.id))).not.toContain(made.link!.split("#")[1]);
  });
});

describe("a person's yes", () => {
  it("by default a person sees exactly what was agreed, on each side, before that side signs it", async () => {
    const seen: Deal[] = [], yes = async (d: Deal) => { seen.push(d); return true; };
    const t = both({ negotiate: "ask", approveDeal: yes }, { negotiate: "ask", approveDeal: yes }), a = await agreed(t);
    await t.worker.talks.deal(a.id); await t.buyer.talks.deal(a.id); await t.worker.talks.deal(a.id);
    expect(seen).toMatchObject([{ you: "worker", price: "240.00 USD", changed: ["price 200.00 USD to 240.00 USD"] }, { you: "buyer", price: "240.00 USD", with: { key_id: W.keyId } }]);
  });
  it("no person, no deal; no, and it stops; and nothing is withdrawn or sent before the yes", async () => {
    const t = both({ negotiate: "ask" }, {}), a = await agreed(t); await t.worker.talks.deal(a.id);
    expect(await said(t.buyer.talks.deal(a.id))).toMatch(/person has to say yes to this deal first/);
    expect((await t.buyer.read(a.id)).status).toBe("offered");
    expect(await said(agreements({ ...t.bo, approveDeal: async () => false }).talks.deal(a.id))).toMatch(/said no/);
    const d = await t.buyer.talks.waiting(a.id);
    expect(await said(t.buyer.talks.yes(a.id, { ...d, price: "1.00 USD" }))).toMatch(/changed since/);
    await t.buyer.talks.yes(a.id, d);
    expect((await t.buyer.talks.deal(a.id)).most).toBe("240.00 USD");
  });
  it("wins over automatic yes rules while negotiating, and a yes from a person is enough where a rule covers nothing", async () => {
    const t = both({}, { negotiate: "ask", yes: [{ from: B.keyId, most: "500.00 USD", total: "900.00 USD", per: "day" }] }), a = await agreed(t);
    expect(await said(t.worker.talks.deal(a.id))).toMatch(/person has to say yes/);
    const u = both({}, { negotiate: "ask", yes: [], approveDeal: async () => true }), b = await agreed(u);
    await u.worker.talks.deal(b.id); await u.buyer.talks.deal(b.id);
    expect((await u.worker.talks.deal(b.id)).status).toBe("working");
    const w = both({}, { yes: [] }), c = await open(w);
    // Said with the first offer, not once both have agreed.
    expect(await said(w.worker.talks.counter(c.link!, { price: "240.00 USD", ...trust }))).toMatch(/only accepts on its own what a person's rules cover/);
  });
  it("another split of the payments or other proof always needs a person, also on auto", async () => {
    const t = both(), o = await t.buyer.offer({ to: W.keyId, title: "Two", steps: [{ id: "a", what: "A", price: "10.00 USD", files: ["photo"] }, { id: "b", what: "B", price: "20.00 USD" }], ...by, negotiate: { limit: "40.00 USD" } });
    await t.worker.talks.counter(o.link!, { steps: { a: { price: "25.00 USD", files: [] }, b: { price: "5.00 USD" } }, ...trust });
    expect(await said(t.buyer.talks.deal(o.id))).toMatch(/person has to say yes/);
    expect((await t.buyer.talks.waiting(o.id)).changed).toEqual(["files for a: photo to none"]);
    await t.buyer.talks.yes(o.id, await t.buyer.talks.waiting(o.id)); await t.buyer.talks.deal(o.id);
    expect((await t.worker.talks.deal(o.id).catch((e: Error) => e.message))).toMatch(/person has to say yes/);
  });
  it("a person at a screen needs no limit: the tap is the yes", async () => {
    const t = both({ person: true, monthlyLimit: undefined, negotiate: undefined }, { person: true, negotiate: undefined }), o = await open(t, {}, { limit: undefined });
    const w = await t.worker.talks.counter(o.link!, { price: "900.00 USD" });
    await t.buyer.talks.deal(o.id);
    expect(await t.worker.talks.deal(w.id)).toMatchObject({ status: "working", most: "900.00 USD" });
  });
});

describe("every limit an agreement always has still wins", () => {
  it("the monthly limit, the amount to ask above, the owner's top amount and the company list, before anything is withdrawn", async () => {
    for (const [o, why] of [[{ monthlyLimit: "230.00 USD" }, /over the limit a person set/], [{ askAbove: "230.00 USD" }, /A person has to send this one/]] as const) {
      const t = both(o), x = await open(t); await t.worker.talks.counter(x.link!, { price: "240.00 USD", ...trust });
      expect(await said(t.buyer.talks.deal(x.id))).toMatch(why); expect((await t.buyer.read(x.id)).status).toBe("offered");
      expect(await said(t.buyer.talks.counter(x.id, { price: "235.00 USD" }))).toMatch(why);
    }
    const t = both(), a = await agreed(t); await t.worker.talks.deal(a.id);
    t.cloud.rules = { body: { most: "230.00 USD" } };
    expect(await said(t.buyer.talks.deal(a.id))).toMatch(/limit of 230\.00 USD/);
    t.cloud.rules = { body: { companies: { blocked: [W.keyId] } } };
    expect(await said(t.buyer.talks.deal(a.id))).not.toBe("yes");
    expect((await t.buyer.read(a.id)).status).toBe("offered");
    t.cloud.rules = undefined as never;
  });
  it("the first offer and the final one are not both counted", async () => {
    const t = both({ monthlyLimit: "250.00 USD" }), a = await agreed(t); await t.worker.talks.deal(a.id);
    expect((await t.buyer.talks.deal(a.id)).most).toBe("240.00 USD");
  });
});
void X; void folder;
