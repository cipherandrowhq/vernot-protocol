// The top amount an owner of the account sets for one agent: asked before an offer and before a yes.
import "./webLocks";
import { describe, expect, it } from "vitest";
import { agreements } from "../agreements";
import { H, T0, iso, own, trust, two } from "./rt/kit";

const said = (p: Promise<unknown>) => p.then(() => "yes", (e: Error) => e.message), by = { finishBy: iso(T0 + 24 * H) };
const most = (m: string) => ({ body: { most: m } });

describe("an owner's limit for one agent", () => {
  it("stops an offer above it before anything is signed or a mailbox is made", async () => {
    const t = two(); t.cloud.rules = most("20.00 USD");
    expect(await said(t.buyer.offer({ ...own("20.01 USD"), ...by }))).toMatch(/set a limit of 20\.00 USD for this agent, and this is 20\.01 USD/);
    expect([t.cloud.rooms.size, (await t.buyer.list()).length]).toEqual([0, 0]);
    expect((await t.buyer.offer({ ...own("20.00 USD"), ...by })).status).toBe("offered");
  });
  it("the lower of it and the agent's own monthly limit wins", async () => {
    const t = two(); t.cloud.rules = most("500.00 USD");
    expect(await said(t.buyer.offer({ ...own("100.01 USD"), ...by }))).toMatch(/over the limit a person set/);
  });
  it("stops a yes above it, and changed terms that go above it, on the side that does the work", async () => {
    const t = two({}, { apiKey: "vk_test_w" }), o = await t.buyer.offer({ ...own("10.00 USD"), ...by });
    t.cloud.rules = most("9.00 USD");
    expect(await said(t.worker.answer(o.link!, "accept", trust))).toMatch(/limit of 9\.00 USD/);
    expect((await t.buyer.read(o.id)).status).toBe("offered");
    t.cloud.rules = most("12.00 USD");
    await t.worker.answer(o.link!, "accept", trust);
    t.cloud.rules = most("50.00 USD"); await t.buyer.read(o.id); await t.buyer.change(o.id, { addSteps: [{ id: "more", what: "More", price: "5.00 USD" }] });
    t.cloud.rules = most("12.00 USD");
    expect(await said(t.worker.answer(o.id, "agree_change"))).toMatch(/limit of 12\.00 USD/);
    expect((await t.worker.answer(o.id, "refuse_change")).most).toBe("10.00 USD");
  });
  it("when the limit can't be read, is in other money, or is a rule we don't know, nothing is signed", async () => {
    const t = two(), go = () => said(t.buyer.offer({ ...own("1.00 USD"), ...by }));
    for (const [rules, why] of [[{ status: 500, body: {} }, /did not say which limit/], [{ status: 404, body: { error: "unknown_key" } }, /not one of them yet/], [most("5.00 EUR"), /limit in EUR/], [{ body: { most: "5" } }, /money looks like/], [{ body: { yes: null } }, /a list/], [{ body: { companies: null } }, /company rules/], [{ body: { approve_over: null } }, /can.t be read/], [{ body: { later_rule: [] } }, /Update the package/], [{ status: 401, body: { error: "unauthorized" } }, /unauthorized/]] as const) {
      t.cloud.rules = rules as never; expect(await go()).toMatch(why);
    }
    expect(t.cloud.rooms.size).toBe(0);
    t.cloud.rules = { body: {} }; expect(await go()).toBe("yes");
  });
  it("does not ask for a company with no account, or for a person who sees the total", async () => {
    const t = two(), o = await t.buyer.offer({ ...own("10.00 USD"), ...by });
    t.cloud.rules = most("1.00 USD");
    expect((await t.worker.answer(o.link!, "accept", trust)).status).toBe("working");
    const { monthlyLimit: _, ...p } = t.bo;
    expect((await agreements({ ...p, person: true }).offer({ ...own("10.00 USD", "Other"), ...by })).status).toBe("offered");
  });
});
