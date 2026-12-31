// What happens when a job does not go to plan: part done, late, no answer, no budget, a stolen key, two copies out of step.
import { beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { createIdentity, publicRecord, vernot, type VernotIdentity } from "../sdk";
import { defineStep, jobDesk, JobRefusedError, outcome, verifyJob, type JobDeskOptions, type JobStep, type OfferOptions } from "../job";
import type { KeyRecord } from "../verifier";
import { trackResult } from "../jobTrack";

const T0 = Date.parse("2027-01-15T14:00:00.000Z"), H = 3600_000, iso = (ms: number) => new Date(ms).toISOString();
let store: VernotIdentity, courier: VernotIdentity, jane: VernotIdentity;
beforeAll(async () => { [store, courier, jane] = await Promise.all([1, 2, 3].map((n) => createIdentity({ seed: new Uint8Array(32).fill(n) }))); });
const step = (id: string, max = 1000): JobStep => ({ id, kind: "site.check@1", by: "worker", max_amount: max, proof: { other_side: true } });
const code = async (p: Promise<unknown>) => { const e = await p.then(() => null, (x) => x); expect(e).toBeInstanceOf(JobRefusedError); return (e as JobRefusedError).code; };

async function setup(o: Partial<OfferOptions> = {}, so: Partial<JobDeskOptions> = {}, co: Partial<JobDeskOptions> = {}) {
  const clock = { t: T0 }, stolen = new Map<string, string>();
  const list = [publicRecord(store), publicRecord(courier)];
  const peers = { resolve: async (id: string): Promise<KeyRecord | null> => { const r = list.find((x) => x.key_id === id); return r ? { ...r, revoked_at: stolen.get(id) ?? null } : null; } };
  const saved: Record<string, unknown[]> = {};
  const mk = (identity: VernotIdentity, x: Partial<JobDeskOptions>, tag: string) => jobDesk({ vernot: vernot({ identity, peers, now: () => clock.t }), save: (_id, r) => { saved[tag] = r; }, steps: [defineStep({ kind: "site.check@1", run: ({ amount }) => outcome({ seen: true }, { spent: amount }), verify: () => "Looked" })], ...x });
  const S = mk(store, so, "buyer"), C = mk(courier, co, "worker");
  const sj = await S.offer({ to: courier.keyId, title: "Check two sites", steps: [step("a"), step("b")], maxTotal: 2000, currency: "USD", finishBy: iso(T0 + 4 * H), pay: { when: "proof" }, ...o });
  const cj = (await C.receive(sj.record())).job!;
  const sync = async () => { const x = await S.receive(cj.record()), y = await C.receive(sj.record()); return [...x.refused, ...y.refused].map((r) => r.reason); };
  const one = async (id: string) => { await cj.do(id, {}, { amount: 1000 }); await sync(); };
  const check = async () => { await sj.checkResults(); await sync(); };
  return { S, C, sj, cj, clock, peers, stolen, saved, sync, one, check, mk };
}
const same = async (w: Awaited<ReturnType<typeof setup>>) => { expect(await w.sync()).toEqual([]); expect(w.cj.state()).toEqual(w.sj.state()); expect((await verifyJob([...w.sj.record()].reverse(), w.peers, { now: () => w.clock.t })).ok).toBe(true); };

describe("ending early for part of the money", () => {
  it("half the work, half the price, once both sign, and it is paid once", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check();
    await w.sj.close({ amount: 1000, reason: "Site B is closed today" }); await w.sync();
    expect(w.cj.state()).toMatchObject({ status: "working", closing: { amount: 1000, reason: "Site B is closed today" }, pay: { status: "held" } });
    expect(await code(w.sj.pay(() => {}))).toMatch(/not okay to pay/);
    await w.cj.agreeClose(); await w.sync();
    expect(w.sj.state()).toMatchObject({ status: "closed", closed: { amount: 1000 }, pay: { status: "okay", amount: 1000 } });
    expect(w.sj.ended).toBe(true);
    let paid = 0; await w.sj.pay((p) => { paid += p.amount; }); await w.sj.pay((p) => { paid += p.amount; });
    expect(paid).toBe(1000);
    expect(await code(w.cj.do("b", {}, { amount: 1000 }))).toBe("closed");
    expect(await code(w.sj.cancel())).toBe("closed");
    expect(trackResult(w.sj.state(), "buyer")).toBe("cancelled");
    await same(w);
  });
  it("settles a cancelled job and a dispute, but not a dispute the worker had not seen", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check(); await w.sj.cancel("No longer needed"); await w.sync();
    expect(w.sj.state().pay).toMatchObject({ status: "held", amount: 1000 });
    await w.cj.dispute("You owe us for site A"); await w.sync();
    await w.sj.close({ amount: 700 }); await w.sync(); await w.cj.agreeClose(); await same(w);
    expect(w.sj.state()).toMatchObject({ status: "closed", disputes: [], pay: { status: "okay", amount: 700 } });

    const x = await setup(); await x.cj.accept(); await x.sync(); await x.sj.close({ amount: 500 }); await x.sync();
    await x.sj.dispute("Wait"); await x.cj.agreeClose(); await same(x);
    expect(x.sj.state()).toMatchObject({ status: "disputed", closed: { amount: 500 }, pay: { status: "held" } });
  });
  it("the other side can say no, nobody answers its own offer, never above the total, never while a step runs", async () => {
    const w = await setup(); await w.cj.accept(); await w.sync();
    expect(await code(w.cj.close({ amount: 2001 }))).toBe("over_job_limit");
    expect(await code(w.sj.close({ amount: 2001 }))).toBe("over_job_limit");
    expect(await code(w.sj.agreeClose())).toBe("no offer to end it");
    await w.sj.close({ amount: 0 }); await w.sync();
    expect(await code(w.sj.agreeClose())).toMatch(/other company answers/);
    await w.cj.refuseClose("Site A is half done"); await w.sync();
    expect(w.sj.state()).toMatchObject({ status: "working", pay: { status: "not_yet" } });
    let agreed = ""; await w.sj.close({ amount: 1 }); await w.sync();
    await w.cj.do("a", {}, { amount: 1000, run: async () => { agreed = await code(w.cj.agreeClose()); return {}; } });
    expect(agreed).toBe("a step has no result yet");
    await same(w);
  });
  it("needs the same people who must say yes to a confirm", async () => {
    const people = [{ by: "buyer" as const, key_id: jane.keyId, name: "Jane", for: ["confirm" as const] }];
    const w = await setup({ people }); await w.cj.accept(); await w.sync();
    expect(await code(w.sj.close({ amount: 2000 }))).toMatch(/needs a yes from Jane/);
  });
});

describe("time", () => {
  it("a missed deadline holds the money and asks for a look; work done offline still counts, marked late", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check();
    await w.cj.do("b", {}, { amount: 1000 }); // finished in time, but the robot is offline
    w.clock.t = T0 + 5 * H;
    expect(w.sj.state()).toMatchObject({ status: "late", pay: { status: "held", why: "the finish time passed and the job is not finished" } });
    expect(await w.sync()).toEqual([]); await w.check(); await w.cj.finish(); await same(w);
    expect(w.sj.state()).toMatchObject({ status: "done", finished: { late: true }, pay: { status: "okay", amount: 2000 } });
  });
  it("a buyer who never answers: the agreed hours pass, and after that only a dispute holds the money", async () => {
    const w = await setup({ pay: { when: "proof", silence_hours: 1 } }); await w.cj.accept(); await w.one("a"); await w.one("b");
    expect(await code(w.cj.finish())).toMatch(/not finished/);
    w.clock.t += H;
    expect(w.cj.state().steps.a).toMatchObject({ status: "ok", unanswered: true });
    await w.cj.finish(); await same(w);
    expect(w.sj.state().pay).toMatchObject({ status: "okay", amount: 2000 });
    expect(await code(w.sj.check("a", { ok: false, reason: "Blurred" }))).toMatch(/counts as approved. If it is wrong, open a dispute/);
    expect(w.sj.state().pay).toMatchObject({ status: "okay", amount: 2000 });
    await w.sj.dispute("Blurred"); await same(w); expect(w.sj.state().pay).toMatchObject({ status: "held", why: "a dispute is open" });
  });
  it("a worker who dates its work back cannot take away the buyer's time to answer", async () => {
    const w = await setup({ pay: { when: "proof", silence_hours: 1 } }); await w.cj.accept(); await w.sync();
    // The worker's clock still says T0, so by its dates the hour is long over when the buyer first hears of it.
    await w.cj.do("a", {}, { amount: 1000 }); await w.cj.do("b", {}, { amount: 1000 }); w.clock.t += H; await w.cj.finish(); w.clock.t += 1000;
    await w.sync();
    expect(await code(w.sj.pay(() => { throw new Error("paid"); }))).toMatch(/the buyer has not answered step a yet/);
    w.clock.t += H; await w.sj.pay(() => {}); expect(w.sj.state().pay!.status).toBe("sent");
  });
});

describe("budget first", () => {
  it("no worker step starts before the buyer signs that its budget holds the total, and a raise needs it again", async () => {
    const w = await setup({ pay: { when: "proof", funds_first: true } }); await w.cj.accept();
    expect(await code(w.cj.do("a", {}, { amount: 1000 }))).toMatch(/budget/);
    expect(await code(w.sj.setAside(() => false))).toMatch(/said no/);
    let asked: unknown; await w.sj.setAside((p) => { asked = p; return "PO-7"; }); await w.sync();
    expect(asked).toMatchObject({ amount: 2000, currency: "USD", idempotencyKey: `vernot-job-${w.sj.id}-budget-2000` });
    expect(w.cj.state().funded).toEqual({ amount: 2000, ref: "PO-7" });
    await w.one("a"); await w.sj.change({ maxTotal: 3000 }); await w.sync(); await w.cj.agree(); await w.sync();
    expect(await code(w.cj.do("b", {}, { amount: 1000 }))).toMatch(/budget/);
    await w.sj.setAside(() => {}); await w.sync(); await w.one("b"); await same(w);
  });
});

describe("a key reported stolen while the job runs", () => {
  it("stops new steps and payment, keeps the work already done, and a restart still opens the record", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check();
    w.clock.t += 1000; w.stolen.set(store.keyId, iso(w.clock.t)); w.clock.t += 1000;
    expect(await code(w.cj.do("b", {}, { amount: 1000 }))).toMatch(/reported stolen/);
    expect(w.cj.state().steps.a.status).toBe("ok");
    const again = w.mk(courier, {}, "worker"), r = await again.load(w.saved.worker);
    expect(r.refused).toEqual([]); expect(r.job!.state().steps.a.status).toBe("ok");
    // What the thief signs afterwards does not count.
    await w.sj.note("Send it to my address"); const got = await w.C.receive(w.sj.record());
    expect(got.added).toBe(0); expect(got.refused.length).toBeGreaterThan(0);
    await w.cj.cancel("Your key was stolen"); expect(w.cj.state().status).toBe("cancelled");
  });
});

it("random moves with payment, checks, early ends and silence: both copies agree and nothing is paid twice or above the total", async () => {
  const moves = ["a", "a", "b", "b", "check", "no", "finish", "confirm", "pay", "pay", "received", "close", "agreeClose", "agreeClose", "refuseClose", "aside", "aside", "cancel", "dispute", "wdispute", "settle", "tick", "syncS", "syncC", "syncS", "syncC", "syncS", "syncC"];
  const seen = new Set<string>(), money = new Set<string>();
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom(...moves), { minLength: 12, maxLength: 34 }), fc.constantFrom("proof" as const, "confirmed" as const), fc.boolean(), async (list, when, first) => {
    const w = await setup({ pay: { when, silence_hours: 1, ...(first ? { funds_first: true as const } : {}) } });
    await w.cj.accept(); await w.sync();
    const { sj, cj, S, C } = w, paid: number[] = [];
    for (const m of list) {
      const p: Promise<unknown> = m === "a" || m === "b" ? cj.do(m, {}, { amount: 1000 }) : m === "check" ? sj.checkResults() : m === "no" ? sj.check("a", { ok: false, reason: "no" }) : m === "finish" ? cj.finish()
        : m === "confirm" ? sj.confirm() : m === "pay" ? sj.pay((x) => { paid.push(x.amount); }) : m === "received" ? cj.received() : m === "close" ? sj.close({ amount: 600 }) : m === "agreeClose" ? cj.agreeClose() : m === "refuseClose" ? cj.refuseClose()
        : m === "aside" ? sj.setAside(() => {}) : m === "cancel" ? sj.cancel() : m === "dispute" ? sj.dispute("d") : m === "wdispute" ? cj.dispute("d") : m === "settle" ? cj.settle() : m === "tick" ? Promise.resolve(void (w.clock.t += 40 * 60_000))
        : m === "syncS" ? S.receive(cj.record()).then((r) => expect(r.refused).toEqual([])) : C.receive(sj.record()).then((r) => expect(r.refused).toEqual([]));
      await p.catch((e) => { if (!(e instanceof JobRefusedError)) throw e; });
    }
    // Agreed silence counts from when each copy got the news, so that part may differ for a while. By the signed facts alone they agree.
    await w.sync(); sj.log.arrived.clear(); cj.log.arrived.clear();
    expect(cj.state()).toEqual(sj.state());
    expect(paid.length).toBeLessThanOrEqual(1);
    expect(paid[0] ?? 0).toBeLessThanOrEqual(2000);
    if (paid.length) expect(sj.state().pay!.amount).toBe(paid[0]);
    seen.add(sj.state().status); money.add(sj.state().pay!.status);
  }), { numRuns: 60, seed: 11 });
  expect([...seen].sort()).toEqual(expect.arrayContaining(["closed", "disputed", "working"]));
  expect(money.size).toBeGreaterThan(3);
}, 120_000);
