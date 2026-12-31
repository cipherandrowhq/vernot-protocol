// Approval by amount: an agent signs nothing over it until the people an owner named said yes to exactly that.
import "./webLocks";
import { describe, expect, it } from "vitest";
import { answerAsk, askTarget, readApprovalSteps, readAskLink, stepFor, type AgreementAsk } from "../agreementApprovals";
import { agreements, readMoney, type AgreementsOptions } from "../agreements";
import { JobRefusedError } from "../job";
import { createIdentity } from "../sdk";
import { B, H, T0, W, iso, own, two } from "./rt/kit";

const [ann, bob, eve] = await Promise.all([1, 2, 3].map(() => createIdentity()));
const said = (p: Promise<unknown>) => p.then(() => "yes", (e: Error) => e.message), by = { finishBy: iso(T0 + 200 * H) };
const steps = [{ over: "5.00 USD", sets: [{ n: 1, of: [ann.keyId, bob.keyId] }] }, { over: "20.00 USD", sets: [{ n: 1, of: [ann.keyId] }, { n: 1, of: [bob.keyId] }] }];
const start = (b: Partial<AgreementsOptions> = {}) => { const t = two({ apiKey: "vk_test_b", monthlyLimit: "900.00 USD", ...b }, { apiKey: "vk_test_w" }); t.cloud.rules = { body: { approve_over: steps } }; return t; };
/** Asks, and gives back what the person sees. */
const asked = async (p: Promise<unknown>): Promise<AgreementAsk> => { const e = await p.then(() => { throw new Error("it was signed"); }, (x) => x as JobRefusedError); if (!e.approvalLink) throw e; return readAskLink(e.approvalLink)!; };
type T = ReturnType<typeof start>;
const answer = async (t: T, a: AgreementAsk, who: typeof ann, o: Parameters<typeof answerAsk>[2] = {}) => { const k = askTarget(a); t.cloud.answers.set(k, [...(t.cloud.answers.get(k) ?? []), await answerAsk(who, a, { now: () => t.clock.b, ...o })]); };

describe("approval by amount", () => {
  it("under it nobody is asked; over it nothing is signed until the right person says yes", async () => {
    const t = start(), i = { ...own("8.00 USD"), ...by };
    expect((await t.buyer.offer({ ...own("5.00 USD", "Small"), ...by })).status).toBe("offered");
    const rooms = t.cloud.rooms.size, a = await asked(t.buyer.offer(i));
    expect(a).toMatchObject({ what: "offer", agent: B.keyId, total: "8.00 USD", with: { key: W.keyId }, terms: { title: expect.any(String) } });
    await answer(t, a, eve);
    expect(await said(t.buyer.offer(i))).toMatch(/1 more person has to say yes/);
    expect(t.cloud.rooms.size).toBe(rooms);
    await answer(t, a, bob);
    const o = await t.buyer.offer(i);
    expect(o.status).toBe("offered");
    expect(t.buyer.approvals(o.id)).toHaveLength(1);
  });
  it("Cloud and the other company never see who approved, or what", async () => {
    const t = start(), i = { ...own("8.00 USD", "Secret work"), ...by };
    await answer(t, await asked(t.buyer.offer(i)), ann);
    const o = await t.buyer.offer(i);
    expect(t.cloud.asks).toEqual([{ key_id: B.keyId, target: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    await t.worker.answer(o.link!, "decline"); await t.buyer.read(o.id);
    expect(JSON.stringify(await t.buyer.file(o.id))).not.toContain(ann.keyId);
  });
  it("a larger one needs both people, and the same person twice is one", async () => {
    const t = start(), i = { ...own("30.00 USD"), ...by }, a = await asked(t.buyer.offer(i));
    await answer(t, a, ann); await answer(t, a, ann);
    expect(await said(t.buyer.offer(i))).toMatch(/1 more person/);
    await answer(t, a, bob);
    expect((await t.buyer.offer(i)).status).toBe("offered");
  });
  it("a yes is for exactly those terms, once, for a week, and a no ends it", async () => {
    const t = start(), i = { ...own("8.00 USD"), ...by }, a = await asked(t.buyer.offer(i));
    await answer(t, a, ann);
    for (const other of [{ ...own("9.00 USD"), ...by }, { ...own("8.00 USD", "Other work"), ...by }, { ...i, finishBy: iso(T0 + 48 * H) }, { ...i, to: undefined }]) expect(await said(t.buyer.offer(other))).toMatch(/has to say yes first/);
    const o = await t.buyer.offer(i);
    await t.buyer.move(o.id, "cancel");
    expect(await said(t.buyer.offer(i))).toMatch(/has to say yes first/);
    const j = { ...own("8.00 USD", "Later"), ...by }, late = await asked(t.buyer.offer(j));
    await answer(t, late, ann); t.clock.b += 8 * 24 * H;
    expect(await said(t.buyer.offer({ ...j }))).not.toBe("yes");
    t.clock.b = T0;
    const k = { ...own("8.00 USD", "Refused"), ...by }, no = await asked(t.buyer.offer(k));
    await answer(t, no, bob, { decision: "denied" }); await answer(t, no, ann);
    expect(await said(t.buyer.offer(k))).toMatch(/said no/);
  });
  it("a made up answer counts for nothing: another key under Ann's name, a changed yes, somebody's yes for another agent", async () => {
    const t = start(), i = { ...own("8.00 USD"), ...by }, a = await asked(t.buyer.offer(i)), k = askTarget(a);
    const real = await answerAsk(ann, a, { now: () => T0 }), fake = await answerAsk(eve, a, { now: () => T0 });
    const other = await answerAsk(ann, { ...a, agent: W.keyId }, { now: () => T0 });
    t.cloud.answers.set(k, [{ key: fake.key, approval: { ...fake.approval, approver: ann.keyId } }, { key: { ...(fake.key as object), key_id: ann.keyId }, approval: { ...fake.approval, approver: ann.keyId } }, { ...real, approval: { ...real.approval, signed_at: new Date(T0 + 1000).toISOString() } }, other, null, "x"]);
    expect(await said(t.buyer.offer(i))).toMatch(/has to say yes first/);
  });
  it("counts for a yes to work and for changes that cost more too", async () => {
    const t = start(), o = await t.buyer.offer({ ...own("4.00 USD"), ...by });
    await t.worker.answer(o.link!, "accept", { trust: B.keyId }); await t.buyer.read(o.id);
    const more = { addSteps: [{ id: "x", what: "More", price: "4.00 USD" }] };
    const a = await asked(t.buyer.change(o.id, more));
    expect(a).toMatchObject({ what: "change", total: "8.00 USD", job: o.id });
    await answer(t, a, ann); await t.buyer.change(o.id, more);
    const w = await asked(t.worker.answer(o.id, "agree_change"));
    expect(w).toMatchObject({ what: "change", agent: W.keyId, total: "8.00 USD" });
    await answer(t, w, bob);
    expect((await t.worker.answer(o.id, "agree_change")).most).toBe("8.00 USD");
    t.cloud.rules = undefined;
    const big = await t.buyer.offer({ ...own("9.00 USD", "Big"), ...by });
    t.cloud.rules = { body: { approve_over: steps } };
    const y = await asked(t.worker.answer(big.link!, "accept", { trust: B.keyId }));
    expect(y).toMatchObject({ what: "accept", job: big.id });
    await answer(t, y, bob);
    expect((await t.worker.answer(big.link!, "accept", { trust: B.keyId })).status).toBe("working");
  });
  it("no answer from the server, a rule it can't read or an unknown currency never means yes", async () => {
    const t = start(), i = { ...own("8.00 USD"), ...by }, was = t.cloud.fetch;
    const gone = agreements({ ...t.bo, fetch: async (u: string, x?: RequestInit) => (String(u).includes("/approvals") ? Response.json({ error: "not_found" }, { status: 404 }) : was(u, x)) } as AgreementsOptions);
    expect(await said(gone.offer(i))).toMatch(/can't carry them yet/);
    t.cloud.rules = { body: { approve_over: [{ over: "5.00 USD", sets: [] }] } };
    expect(await said(t.buyer.offer(i))).toMatch(/can't be read/);
    expect(stepFor(readApprovalSteps(steps, readMoney), 1, "EUR", readMoney)?.over).toBe("20.00 USD");
    expect(readAskLink("https://dash.vernot.dev/#agreement-yes=nope")).toBeNull();
  });
});
