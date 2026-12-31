// Automatic yes rules and the company list: what an agent may agree to with nobody asked, and everything that must still wait.
import "./webLocks";
import { describe, expect, it } from "vitest";
import { agreements, type AgreementsOptions } from "../agreements";
import { readCompanyRules, readYesRules } from "../agreementRules";
import { readMoney } from "../agreements";
import { B, H, T0, W, X, delivery, folder, iso, own, two } from "./rt/kit";

const said = (p: Promise<unknown>) => p.then(() => "yes", (e: Error) => e.message), by = { finishBy: iso(T0 + 24 * H) };
const rule = (more = {}) => ({ from: "acme.com", most: "10.00 USD", total: "25.00 USD", per: "day" as const, ...more });
/** acme.com lists the buyer's key, and evil.com the key X. */
const site = (f: (u: string, i?: RequestInit) => Promise<Response>) => async (u: string, i?: RequestInit) => {
  const q = new URL(u);
  if (!q.pathname.endsWith("/owner-check")) return f(u, i);
  const lists: Record<string, string> = { "acme.com": B.keyId, "evil.com": X.keyId }, d = q.searchParams.get("domain")!;
  return Response.json({ owner_verified: lists[d] === q.searchParams.get("key_id"), owner_domain: d, keys: lists[d] ? [{ key_id: lists[d] }] : [] });
};
const start = (w: Partial<AgreementsOptions>, b: Partial<AgreementsOptions> = {}) => { const t = two({ domain: "acme.com", ...b }, w, site); return { ...t, offer: (price: string, title = "Work", more = {}) => t.buyer.offer({ ...own(price, title), ...by, ...more }) }; };

describe("automatic yes rules", () => {
  it("accepts what a rule covers with nobody naming the sender, up to the most for one agreement", async () => {
    const t = start({ yes: [rule()] });
    expect(await t.worker.answer((await t.offer("10.00 USD")).link!, "accept")).toMatchObject({ status: "working", other: { website: "acme.com" } });
    expect(await said(t.worker.answer((await t.offer("10.01 USD")).link!, "accept"))).toMatch(/over 10\.00 USD, the most for one agreement\. A person can open the link/);
  });
  it("many small ones can't get round it: the total from one company holds, also after a restart, and frees up with time", async () => {
    const t = start({ yes: [rule()] }), take = async (n: number) => said(t.worker.answer((await t.offer("9.00 USD", `Work ${n}`, { finishBy: iso(T0 + 100 * H) })).link!, "accept"));
    expect([await take(1), await take(2)]).toEqual(["yes", "yes"]);
    expect(await take(3)).toMatch(/over 25\.00 USD a day from this company/);
    expect(await said(agreements(t.wo).answer((await t.offer("9.00 USD", "Work 4")).link!, "accept"))).toMatch(/a day/);
    t.clock.b = t.clock.w = T0 + 25 * H;
    expect(await take(5)).toBe("yes");
  });
  it("ten at the same moment don't pass the total together", async () => {
    const t = start({ yes: [rule()] }), offers = await Promise.all(Array.from({ length: 6 }, (_, n) => t.offer("9.00 USD", `W${n}`)));
    const r = await Promise.all(offers.map((o, i) => said((i % 2 ? t.worker : agreements(t.wo)).answer(o.link!, "accept"))));
    expect(r.filter((x) => x === "yes")).toHaveLength(2);
  });
  it("work for no money needs a count, and the count holds for paid work too", async () => {
    const free = async (t: ReturnType<typeof start>, n: number, price?: string) => { const { price: _, steps: __, ...o } = own("1.00 USD", `Free ${n}`); return said(t.worker.answer((await t.buyer.offer({ ...o, ...by, steps: [{ id: "s", what: "Do it", ...(price ? { price } : {}) }] })).link!, "accept")); };
    expect(await free(start({ yes: [rule()] }), 1)).toMatch(/does not cover work for no money/);
    const t = start({ yes: [rule({ count: 2 })] });
    expect([await free(t, 1), await free(t, 2, "1.00 USD"), await free(t, 3)]).toEqual(["yes", "yes", expect.stringMatching(/already took 2 from this company in a day/)]);
    expect(await free(t, 4, "1.00 USD")).toMatch(/already took 2/);
    t.clock.b = t.clock.w = T0 + 24 * H - 1; // the day is not over
    expect(await free(t, 5)).not.toBe("yes");
    for (const count of [0, 1.5, "2", null]) expect(() => readYesRules([rule({ count })], readMoney)).toThrow(/count is a whole number/);
  });
  it("a typed name or website is not enough, and an agent that says it trusts the key can't get round the rules", async () => {
    const t = start({ yes: [rule()] }, { domain: undefined, name: "acme.com" }), o = await t.offer("5.00 USD");
    for (const x of [{}, { trust: B.keyId }]) expect(await said(t.worker.answer(o.link!, "accept", x))).toMatch(/no website confirms who it is/);
    const liar = start({ yes: [rule({ from: "evil.com" })] }, { domain: "evil.com" });
    expect(await said(liar.worker.answer((await liar.offer("5.00 USD")).link!, "accept", { trust: B.keyId }))).toMatch(/no website confirms/);
    expect((await t.buyer.read(o.id)).status).toBe("offered");
  });
  it("covers only the kinds it names: free words don't pass as a delivery", async () => {
    const t = start({ yes: [rule({ most: "50.00 USD", total: "500.00 USD", kinds: ["delivery"] })] });
    expect((await t.worker.answer((await t.buyer.offer({ ...delivery, ...by })).link!, "accept")).status).toBe("working");
    expect(await said(t.worker.answer((await t.offer("5.00 USD")).link!, "accept"))).toMatch(/another kind of work/);
  });
  it("an empty list means every yes waits for a person, and the person still says yes in one tap", async () => {
    const t = start({ yes: [] }), o = await t.offer("5.00 USD");
    expect(await said(t.worker.answer(o.link!, "accept", { website: "acme.com" }))).toMatch(/no rule covers acme\.com/);
    expect((await agreements({ ...t.wo, folder: folder(), person: true }).answer(o.link!, "accept")).status).toBe("working");
    expect((await t.worker.answer((await t.offer("6.00 USD")).link!, "decline")).status).toBe("declined");
  });
  it("changed terms are judged again, and work that grew counts in full", async () => {
    const t = start({ yes: [rule()] }), o = await t.offer("9.00 USD");
    await t.worker.answer(o.link!, "accept"); await t.buyer.read(o.id);
    await t.buyer.change(o.id, { addSteps: [{ id: "x", what: "More", price: "2.00 USD" }] });
    expect(await said(t.worker.answer(o.id, "agree_change"))).toMatch(/most for one agreement/);
    expect((await t.worker.answer(o.id, "refuse_change")).most).toBe("9.00 USD");
  });
  it("the account's rules take the place of the agent's own, and its top amount still wins", async () => {
    const t = start({ yes: [rule({ most: "10.00 USD" })], apiKey: "vk_test_w" });
    const o = await t.offer("8.00 USD");
    t.cloud.rules = { body: { yes: [rule({ most: "7.00 USD" })] } };
    expect(await said(t.worker.answer(o.link!, "accept"))).toMatch(/over 7\.00 USD/);
    t.cloud.rules = { body: { most: "5.00 USD", yes: [rule()] } };
    expect(await said(t.worker.answer(o.link!, "accept"))).toMatch(/limit of 5\.00 USD/);
    t.cloud.rules = { body: { yes: [{ from: "acme.com" }] } };
    expect(await said(t.worker.answer(o.link!, "accept"))).toMatch(/yes rule 1/);
  });
});

describe("the company list", () => {
  it("refuses a blocked company on both sides, by website or key, even when a rule says yes", async () => {
    for (const block of [["https://www.acme.com/"], [B.keyId]]) {
      const t = start({ yes: [rule()], companies: { block } });
      expect(await said(t.worker.answer((await t.offer("5.00 USD")).link!, "accept", { website: "acme.com" }))).toMatch(/does not deal with/);
    }
    const t = start({}, { companies: { block: [W.keyId] } });
    expect(await said(t.offer("5.00 USD"))).toMatch(/does not deal with/);
    expect(t.cloud.rooms.size).toBe(0);
  });
  it("with only approved ones: others are refused, and an open link has to ask for a work email there", async () => {
    const t = start({ companies: { only: true, allow: ["other.com"] } }, { companies: { only: true, allow: ["other.com", W.keyId] } });
    expect(await said(t.worker.answer((await t.offer("5.00 USD")).link!, "accept", { website: "acme.com" }))).toMatch(/not on the list/);
    const { to: _, ...open } = own("5.00 USD", "Open");
    expect(await said(t.buyer.offer({ ...open, ...by }))).toMatch(/ask for a work email/);
    expect(await said(t.buyer.offer({ ...open, ...by, askEmail: "bad.com" }))).toMatch(/bad\.com is not on the list/);
    expect((await t.buyer.offer({ ...open, ...by, askEmail: "other.com" })).status).toBe("offered");
  });
  it("a blocked company that takes an open offer: the buyer is told, nothing is okay to pay, and lifting the block frees it", async () => {
    const t = start({}, { apiKey: "vk_test_b" }), { to: _, ...open } = own("5.00 USD", "Open");
    t.cloud.rules = { body: { companies: { block: [W.keyId] } } };
    const o = await t.buyer.offer({ ...open, ...by });
    await t.worker.answer(o.link!, "accept", { website: "acme.com" });
    expect(await t.buyer.read(o.id)).toMatchObject({ company_barred: true, notice: expect.stringMatching(/does not deal with.*until a person has looked/) });
    const step = (await t.worker.read(o.id)).steps[0].id;
    await t.worker.start(o.id, step, { price: "5.00 USD" }); await t.worker.submit(o.id, step, { result: { ok: 1 } }); await t.buyer.read(o.id);
    expect((await t.buyer.check(o.id, step, { ok: true })).payment).toMatchObject({ status: "held", why: expect.stringMatching(/does not deal/) });
    expect(JSON.stringify(await t.buyer.list())).not.toContain('"okay"');
    expect(await said(t.buyer.move(o.id, "paid", { text: "ref" }))).toMatch(/A person has to do this one/);
    t.cloud.rules = { body: {} };
    expect((await t.buyer.read(o.id)).payment).toMatchObject({ status: "okay" });
  });
  it("the account's list and the agent's own both count, for a person too when it is set here", async () => {
    const t = start({}, { companies: { block: ["bad.com"] } });
    t.cloud.rules = { body: { companies: { block: [W.keyId] } } };
    expect(await said(t.offer("5.00 USD"))).toMatch(/does not deal with/);
    expect(await said(agreements({ ...t.bo, person: true, companies: { block: [W.keyId] } }).offer({ ...own("5.00 USD"), ...by }))).toMatch(/does not deal with/);
  });
});

it("a rule with a mistake is refused, never left out", () => {
  for (const [r, why] of [[{}, /a list/], [[{ ...rule(), form: 1 }], /no "form"/], [[rule({ from: "not a site" })], /from is/], [[rule({ most: "10" })], /money/], [[rule({ total: "5.00 EUR" })], /same currency/], [[rule({ per: "year" })], /per is/], [[rule({ kinds: [] })], /kinds/], [[rule({ kinds: ["anything"] })], /kinds/], [[{ from: "acme.com", most: "1.00 USD", per: "day" }], /most and total/]] as const) expect(() => readYesRules(r, readMoney)).toThrow(why);
  for (const r of [[], { only: "yes" }, { allow: "acme.com" }, { block: ["nope"] }, { blok: [] }]) expect(() => readCompanyRules(r)).toThrow(/company rules/);
});
