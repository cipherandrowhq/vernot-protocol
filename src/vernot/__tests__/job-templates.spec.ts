import { beforeAll, describe, expect, it } from "vitest";
import { createIdentity, publicRecord, vernot, type VernotIdentity } from "../sdk";
import { codeHash, fileProof, jobDesk, newStepCode, outcome, type Job, type StepKind } from "../job";
import { dataPurchase, delivery, inspection, JOB_TEMPLATES, purchase, serviceVisit, type TemplateOffer } from "../jobTemplates";
import { payWebhook } from "../jobPay";
import { generateSigningKey, verifyWebhook } from "../webhooks";

const T0 = Date.parse("2027-01-15T14:00:00.000Z"), file = (l: string) => fileProof(l, new TextEncoder().encode(l));
let buyer: VernotIdentity, worker: VernotIdentity;
beforeAll(async () => { [buyer, worker] = await Promise.all([1, 2].map((n) => createIdentity({ seed: new Uint8Array(32).fill(n) }))); });

/** Runs a template to the point where the money is owed. */
async function run(o: TemplateOffer, bs: StepKind[], ws: StepKind[], work: (j: Job) => Promise<void>) {
  const peers = [publicRecord(buyer), publicRecord(worker)], mk = (identity: VernotIdentity, steps: StepKind[]) => jobDesk({ vernot: vernot({ identity, peers, now: () => T0 }), steps });
  const B = mk(buyer, bs), W = mk(worker, ws), bj = await B.offer({ to: worker.keyId, finishBy: "2027-01-16T14:00:00.000Z", ...o }), wj = (await W.receive(bj.record())).job!;
  await wj.accept(); await work(wj); await B.receive(wj.record()); await bj.checkResults(); await W.receive(bj.record());
  await wj.finish(); await B.receive(wj.record());
  expect(bj.state()).toMatchObject({ status: "done", pay: { status: "okay", amount: o.maxTotal } });
  return bj;
}
const seen = { verify: () => "Looked at it" };

describe("ready made jobs run from offer to okay to pay", () => {
  it("delivery, and your own payment system gets one signed message", async () => {
    const code = newStepCode(), price = 4800, currency = "USD";
    const j = await run(delivery({ order: "1042", from: "Unit 3", to: "Suite 4B", maxWeightKg: 20, code: codeHash(code), price, currency }), delivery.tools({ dropoff: seen }),
      delivery.tools({ pickup: () => ({ parcels: 1 }), dropoff: () => outcome({ door: "4B" }, { proof: { files: [file("photo")], code } }) }), async (w) => {
        await expect(w.do("pickup", { order: "1042", weight_kg: 30 })).rejects.toThrow(/weight_kg breaks max/);
        await expect(w.do("pickup", { order: "7", weight_kg: 3 })).rejects.toThrow(/order breaks eq/);
        await w.do("pickup", { order: "1042", weight_kg: 3 });
        await expect(w.do("dropoff", { order: "1042" })).rejects.toThrow(/say what step dropoff costs/);
        await w.do("dropoff", { order: "1042" }, { amount: price });
      });
    const key = generateSigningKey(), got: { headers: Record<string, string>; body: string }[] = [];
    let up = false;
    const send = payWebhook({ url: "https://pay.acme.example/vernot", endpointId: "acme-pay", keys: [key], now: () => T0, fetch: async (_u, i) => { got.push({ headers: i.headers as never, body: i.body as string }); return up ? Response.json({ ref: "tr_9" }) : new Response("busy", { status: 503 }); } });
    await expect(j.pay(send)).rejects.toThrow(/answered 503/);
    up = true;
    expect(await j.pay(send)).toEqual({ status: "sent", amount: price, ref: "tr_9" });
    expect(new Set(got.map((g) => g.headers["webhook-id"]))).toEqual(new Set([`vernot-job-${j.id}`]));
    const check = (endpointId: string) => verifyWebhook({ endpointId, body: got[1].body, headers: got[1].headers }, { keys: [key], now: () => T0 });
    expect(await check("acme-pay")).toMatchObject({ ok: true });
    expect(await check("other")).toMatchObject({ ok: false });
    expect(JSON.parse(got[1].body)).toMatchObject({ type: "job.okay_to_pay", data: { amount: price, currency, to: { key_id: worker.keyId } } });
    expect(() => payWebhook({ url: "http://pay.acme.example", endpointId: "x", keys: [key] })).toThrow(/https/);
  });
  it("purchase", async () => {
    await run(purchase({ item: "Office chair", quantity: 4, price: 60000, currency: "EUR" }), purchase.tools({ supply: seen }), purchase.tools({ supply: () => outcome({ shipped: 4 }, { proof: { files: [file("invoice")] } }) }),
      async (w) => { await expect(w.do("supply", { item: "Office chair", quantity: 5 }, { amount: 60000 })).rejects.toThrow(/quantity/); await w.do("supply", { item: "Office chair", quantity: 4 }, { amount: 60000 }); });
  });
  it("data or API purchase, never more rows than agreed", async () => {
    const o = dataPurchase({ dataset: "Port traffic", request: { port: "Miami", month: "2026-12" }, maxRows: 500, price: 1200, currency: "USD" });
    let rows = 900;
    const ws = dataPurchase.tools({ deliver: () => outcome({ rows }, { proof: { files: [file("data")] } }) });
    await run(o, dataPurchase.tools({ deliver: seen }), ws, async (w) => {
      expect(await w.do("deliver", { dataset: "Port traffic" }, { amount: 1200 })).toMatchObject({ ok: false, reason: "bad_result" });
      rows = 412;
      expect(await w.do("deliver", { dataset: "Port traffic" }, { amount: 1200 })).toMatchObject({ ok: true });
    });
  });
  it("inspection", async () => {
    await run(inspection({ site: "Roof, 12 Main St", checklist: ["Gutters", "Tiles"], price: 25000, currency: "USD" }), inspection.tools({ report: seen }), inspection.tools({ arrive: () => ({}), report: () => outcome({ result: "fail", notes: "Two tiles loose" }, { proof: { files: [file("report")] } }) }),
      async (w) => { await w.do("arrive"); await w.do("report", {}, { amount: 25000 }); });
  });
  it("service visit", async () => {
    await run(serviceVisit({ site: "Suite 4B", work: "Replace the filter and test the unit.", price: 12000, currency: "USD" }), serviceVisit.tools({ work: seen }), serviceVisit.tools({ arrive: () => ({}), work: () => outcome({}, { proof: { files: [file("before"), file("after")] } }) }),
      async (w) => { await w.do("scope"); await w.do("arrive"); await w.do("work", {}, { amount: 12000 }); });
  });
  it("says what is wrong instead of making a bad job", () => {
    expect(() => delivery({ order: "1", from: "a", to: "b", price: 48.5, currency: "USD" })).toThrow(/whole number/);
    expect(() => delivery.tools({ drop: () => 1 } as never)).toThrow(/there is no step "drop", only pickup, dropoff/);
    expect(new Set(JOB_TEMPLATES.map((t) => t.id)).size).toBe(5);
  });
});
