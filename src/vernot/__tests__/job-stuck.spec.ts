// No side can stall the other for good, or hold back money for work it said yes to.
import { beforeAll, describe, expect, it } from "vitest";
import { createIdentity, publicRecord, vernot, type VernotIdentity } from "../sdk";
import { defineStep, jobDesk, JobRefusedError, outcome, verifyJob, type JobStep, type OfferOptions } from "../job";
import { payRules, STANDARD_PAY } from "../jobLog";
import { keyCode, namesKey, readKeyWord } from "../keyCode";

const T0 = Date.parse("2027-01-15T14:00:00.000Z"), H = 3600_000, D = 24 * H, iso = (ms: number) => new Date(ms).toISOString();
let store: VernotIdentity, courier: VernotIdentity;
beforeAll(async () => { [store, courier] = await Promise.all([1, 2].map((n) => createIdentity({ seed: new Uint8Array(32).fill(n) }))); });
const step = (id: string): JobStep => ({ id, kind: "site.check@1", by: "worker", max_amount: 1000, proof: { other_side: true } });
const code = async (p: Promise<unknown>) => { const e = await p.then(() => null, (x) => x); expect(e).toBeInstanceOf(JobRefusedError); return (e as JobRefusedError).code; };

async function setup(o: Partial<OfferOptions> = {}) {
  const clock = { t: T0 }, peers = [publicRecord(store), publicRecord(courier)];
  const mk = (identity: VernotIdentity) => jobDesk({ vernot: vernot({ identity, peers, now: () => clock.t }), steps: [defineStep({ kind: "site.check@1", run: ({ amount }) => outcome({ seen: true }, { spent: amount }), verify: () => "Looked" })] });
  const S = mk(store), C = mk(courier);
  const sj = await S.offer({ to: courier.keyId, title: "Check two sites", steps: [step("a"), step("b")], maxTotal: 2000, currency: "USD", finishBy: iso(T0 + 4 * D), pay: STANDARD_PAY, ...o });
  const cj = (await C.receive(sj.record())).job!;
  const sync = async () => { const x = await S.receive(cj.record()), y = await C.receive(sj.record()); return [...x.refused, ...y.refused].map((r) => r.reason); };
  const one = async (id: string) => { await cj.do(id, {}, { amount: 1000 }); await sync(); };
  const check = async () => { await sj.checkResults(); await sync(); };
  const all = async () => { await cj.accept(); await one("a"); await one("b"); await check(); };
  const pay = () => { expect(cj.state()).toEqual(sj.state()); return sj.state().pay!; };
  const same = async () => { expect(await sync()).toEqual([]); expect(cj.state()).toEqual(sj.state()); expect((await verifyJob([...sj.record()].reverse(), { resolve: async (id) => peers.find((p) => p.key_id === id) ?? null }, { now: () => clock.t })).ok).toBe(true); };
  return { sj, cj, clock, sync, one, check, all, pay, same };
}

describe("a dispute about work the buyer said yes to", () => {
  it("holds the money for 14 days, and then it is owed and can be paid", async () => {
    const w = await setup(); await w.all(); expect(w.pay()).toMatchObject({ status: "okay", amount: 2000 });
    await w.sj.dispute("Second thoughts"); await w.sync();
    expect(w.pay()).toMatchObject({ status: "held", why: "a dispute is open" });
    expect(w.sj.log.changesAt(T0 + 5 * D)).toBe(T0 + 14 * D);
    w.clock.t = T0 + 14 * D - 1; expect(w.pay().status).toBe("held"); expect(await code(w.sj.pay(() => {}))).toMatch(/not okay to pay/);
    w.clock.t = T0 + 14 * D; expect(w.pay()).toMatchObject({ status: "okay", amount: 2000 }); expect(w.sj.state().status).toBe("disputed");
    await w.sj.pay(() => "tr_1"); await w.same(); expect(w.pay()).toMatchObject({ status: "sent", amount: 2000 });
  });
  it("counts all its disputes together, so closing one and opening another starts nothing again", async () => {
    const w = await setup(); await w.all(); await w.sj.dispute("One"); await w.sync();
    w.clock.t = T0 + 13 * D; await w.sj.settle(); await w.sync(); expect(w.pay().status).toBe("okay");
    w.clock.t = T0 + 20 * D; await w.sj.dispute("Two"); await w.sync(); expect(w.pay().status).toBe("held");
    w.clock.t = T0 + 21 * D; expect(w.pay().status).toBe("okay");
    await w.sj.settle(); await w.sj.dispute("Three"); await w.same(); expect(w.pay().status).toBe("okay");
  });
  it("counts from the yes, when the dispute was older", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.one("b"); await w.sj.dispute("Is this right?"); await w.sync();
    w.clock.t = T0 + 30 * D; expect(w.pay().status).toBe("held");
    await w.check(); expect(w.pay().status).toBe("held");
    w.clock.t = T0 + 44 * D; expect(w.pay()).toMatchObject({ status: "okay", amount: 2000 });
    await w.same();
  });
  it("never runs out for work that was not approved, and does once 14 days of silence approved it", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.one("b"); await w.sj.dispute("Not what we asked for"); await w.sync();
    w.clock.t = T0 + 300 * D; expect(w.pay()).toMatchObject({ status: "held" });
    const x = await setup(); await x.cj.accept(); await x.one("a"); await x.one("b"); x.clock.t = T0 + 15 * D; expect(x.pay().status).toBe("okay");
    await x.sj.dispute("We were away"); await x.sync(); expect(x.pay().status).toBe("held"); x.clock.t = T0 + 29 * D - 1; expect(x.pay().status).toBe("held"); x.clock.t = T0 + 29 * D; expect(x.pay()).toMatchObject({ status: "okay", amount: 2000 });
    // A yes in words later doesn't start the days again.
    await x.sj.checkResults(); await x.sync(); expect(x.pay().status).toBe("okay"); await x.same();
  });
  it("counts from when the mailbox had it, whatever the buyer's clock said", async () => {
    const w = await setup(); await w.all(); await w.sj.dispute("Late news"); await w.sync();
    const h = w.sj.log.events().find((e) => e.event === "dispute")!.hash;
    for (const j of [w.sj, w.cj]) j.log.hadAt(h, T0 + 2 * D);
    w.clock.t = T0 + 15 * D; expect(w.pay().status).toBe("held"); w.clock.t = T0 + 16 * D; expect(w.pay().status).toBe("okay");
  });
  it("also after both agreed on an amount, and has no end when the terms name none", async () => {
    const w = await setup(); await w.cj.accept(); await w.sync(); await w.cj.close({ amount: 300 }); await w.sync(); await w.sj.agreeClose(); await w.sj.dispute("Too much after all"); await w.sync();
    expect(w.pay().status).toBe("held"); w.clock.t = T0 + 14 * D; expect(w.pay()).toMatchObject({ status: "okay", amount: 300 });
    const x = await setup({ pay: { when: "proof" } }); await x.all(); await x.sj.dispute("Hm"); await x.sync(); x.clock.t = T0 + 390 * D; expect(x.pay().status).toBe("held");
  });
  it("the worker's own dispute ends the same way, and its days are not the buyer's", async () => {
    const w = await setup(); await w.all(); await w.cj.dispute("Where is the money?"); await w.sync();
    expect(w.pay().status).toBe("held"); w.clock.t = T0 + 13 * D; await w.sj.dispute("We looked again"); await w.sync();
    w.clock.t = T0 + 26 * D; expect(w.pay().status).toBe("held"); w.clock.t = T0 + 27 * D; expect(w.pay().status).toBe("okay"); await w.sj.pay(() => "tr_2"); await w.same();
  });
});

describe("an amount to end it", () => {
  it("either side can offer it, and only the other one answers", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check();
    await w.cj.close({ amount: 1200, reason: "Site B is closed" }); await w.sync();
    expect(w.sj.state().closing).toEqual({ by: "worker", amount: 1200, reason: "Site B is closed" });
    expect(await code(w.cj.agreeClose())).toMatch(/other company answers/); expect(await code(w.cj.refuseClose())).toMatch(/other company answers/);
    await w.sj.refuseClose("Too much"); await w.sync(); await w.cj.close({ amount: 1100 }); await w.sync(); await w.sj.agreeClose(); await w.same();
    expect(w.sj.state()).toMatchObject({ status: "closed", closed: { amount: 1100 }, pay: { status: "okay", amount: 1100 } });
    await w.sj.pay(() => "tr"); await w.same();
  });
  it("ends a dispute the buyer opened, and a cancelled job", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.sj.dispute("Half done"); await w.sync();
    await w.cj.close({ amount: 500 }); await w.sync(); await w.sj.agreeClose(); await w.same();
    expect(w.sj.state()).toMatchObject({ status: "closed", disputes: [], pay: { status: "okay", amount: 500 } });
    const x = await setup(); await x.cj.accept(); await x.sync(); await x.sj.cancel(); await x.sync(); await x.cj.close({ amount: 200 }); await x.sync(); await x.sj.agreeClose(); await x.same();
    expect(x.sj.state()).toMatchObject({ pay: { status: "okay", amount: 200 } });
  });
  it("a low offer is gone once the work went on, also when the buyer's yes crossed it, but not once it paid", async () => {
    const w = await setup(); await w.cj.accept(); await w.sync(); await w.cj.close({ amount: 100 }); await w.sync();
    await w.one("a"); expect(w.sj.state().closing).toBeUndefined(); expect(await code(w.sj.agreeClose())).toBe("no offer to end it");
    const x = await setup(); await x.cj.accept(); await x.sync(); await x.cj.close({ amount: 100 }); await x.sync();
    await x.sj.agreeClose(); await x.cj.do("a", {}, { amount: 1000 }); await x.cj.close({ amount: 900 }); await x.same();
    expect(x.sj.state().closed).toBeUndefined(); expect(x.sj.state()).toMatchObject({ status: "working", closing: { by: "worker", amount: 900 } });
    const z = await setup(); await z.cj.accept(); await z.sync(); await z.cj.close({ amount: 100 }); await z.sync(); await z.sj.agreeClose(); await z.sj.pay(() => "tr"); await z.cj.do("a", {}, { amount: 1000 }); await z.same();
    expect(z.sj.state()).toMatchObject({ status: "closed", pay: { status: "sent", amount: 100 } });
    const y = await setup(); await y.cj.accept(); await y.one("a"); await y.one("b"); await y.cj.close({ amount: 100 }); await y.sync(); await y.check();
    expect(await code(y.sj.agreeClose())).toBe("no offer to end it"); expect(y.pay()).toMatchObject({ status: "okay", amount: 2000 });
  });
  it("two offers that cross leave one open, the same on both sides", async () => {
    const w = await setup(); await w.cj.accept(); await w.sync();
    await w.sj.close({ amount: 100 }); await w.cj.close({ amount: 700 }); await w.same();
    const by = w.sj.state().closing!.by; await (by === "worker" ? w.sj : w.cj).agreeClose(); await w.same();
    expect(w.sj.state().closed).toEqual({ amount: by === "worker" ? 700 : 100 });
  });
  it("the buyer's lower offer holds nothing back once the work is approved", async () => {
    const w = await setup(); await w.all(); await w.sj.close({ amount: 1 }); await w.sync();
    expect(w.pay()).toMatchObject({ status: "okay", amount: 2000 }); await w.cj.refuseClose(); await w.sync(); await w.sj.close({ amount: 1 }); await w.sync();
    expect(w.pay().status).toBe("okay"); await w.sj.pay(() => "tr"); await w.same();
  });
});

describe("silence, and work that stops half way", () => {
  it("14 days without an answer count as a yes, not for late work", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.one("b");
    w.clock.t = T0 + 14 * D - 1; expect(w.pay().status).not.toBe("okay"); w.clock.t = T0 + 14 * D; expect(w.pay()).toMatchObject({ status: "okay", amount: 2000 });
    await w.sj.pay(() => "tr"); await w.same();
  });
  it("a cancel owes the approved step, not the rest", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check(); await w.sj.cancel("Enough"); await w.sync();
    expect(w.pay()).toMatchObject({ status: "okay", amount: 1000 }); await w.sj.pay(() => "tr"); await w.same();
    const x = await setup({ pay: { when: "proof" } }); await x.cj.accept(); await x.one("a"); await x.check(); await x.sj.cancel(); await x.sync(); expect(x.pay().status).toBe("held");
    const y = await setup(); await y.cj.accept(); await y.sync(); await y.sj.cancel(); await y.sync(); expect(y.pay()).toMatchObject({ status: "held", amount: 0 });
  });
  it("a cancel does not skip work that waits for an answer", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check(); await w.one("b"); await w.sj.cancel("Enough"); await w.sync();
    expect(w.pay().status).toBe("not_yet");
    w.clock.t = T0 + 14 * D; expect(w.pay()).toMatchObject({ status: "okay", amount: 2000 });
    const x = await setup(); await x.cj.accept(); await x.one("a"); await x.check(); await x.one("b"); await x.sj.check("b", { ok: false, reason: "Wrong site" }); await x.sj.cancel(); await x.sync();
    expect(x.pay()).toMatchObject({ status: "okay", amount: 1000 }); await x.same();
  });
  it("at the finish time the approved step is owed, also when the last one was refused or disputed", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check(); expect(w.pay().status).toBe("not_yet");
    w.clock.t = T0 + 4 * D; expect(w.pay()).toMatchObject({ status: "okay", amount: 1000 });
    const x = await setup(); await x.cj.accept(); await x.one("a"); await x.check(); await x.one("b"); await x.sj.check("b", { ok: false, reason: "No" }); await x.sj.dispute("Step b is wrong"); await x.sync();
    x.clock.t = T0 + 5 * D; expect(x.pay().status).toBe("held"); x.clock.t = T0 + 14 * D; expect(x.pay()).toMatchObject({ status: "okay", amount: 1000 }); await x.same();
  });
  it("late work handed in after the finish time does not count without a yes, and holds nothing else", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check(); await w.cj.begin("b", {}, { amount: 1000 }); w.clock.t = T0 + 5 * D; await w.cj.end("b", outcome({ seen: true }, {})); await w.sync();
    expect(w.pay()).toMatchObject({ status: "okay", amount: 1000 });
    await w.check(); expect(w.pay()).toMatchObject({ status: "okay", amount: 2000 }); await w.same();
  });
  it("asking for a change again and again does not hold back what is owed", async () => {
    const w = await setup(); await w.all(); await w.sj.change({ finishBy: iso(T0 + 8 * D) }); await w.sync(); await w.cj.refuseChange("We are done"); await w.sync(); expect(w.pay()).toMatchObject({ status: "okay", amount: 2000 });
    expect(await code(w.sj.change({ finishBy: iso(T0 + 9 * D) }))).toBe("already_owed");
  });
});

describe("a job that stopped, with one step approved and another still open", () => {
  it("late work nobody answers never takes the approved step back", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check(); await w.cj.begin("b", {}, { amount: 1000 }); w.clock.t = T0 + 5 * D; await w.cj.end("b", outcome({ seen: true }, {})); await w.sync();
    for (const d of [5, 20, 100]) { w.clock.t = T0 + d * D; expect(w.pay()).toMatchObject({ status: "okay", amount: 1000 }); }
    await w.sj.pay(() => "tr"); await w.same();
  });
  it("a step the buyer saw start is waited for, so paying doesn't end it, but not for ever", async () => {
    for (const how of ["cancel", "time"]) {
      const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check(); await w.cj.begin("b", {}, { amount: 1000 }); await w.sync();
      if (how === "cancel") await w.sj.cancel(); else w.clock.t = T0 + 4 * D;
      await w.sync(); expect(w.pay()).toMatchObject({ status: "not_yet", why: expect.stringMatching(/step b was started/) }); expect(await code(w.sj.pay(() => {}))).toMatch(/not okay/);
      const end = w.clock.t + 14 * D; expect(w.sj.log.changesAt(end - 1)).toBe(end);
      if (how === "cancel") { await w.cj.end("b", outcome({ seen: true }, {})); await w.sync(); await w.check(); expect(w.pay()).toMatchObject({ status: "okay", amount: 2000 }); }
      else { w.clock.t = end; expect(w.pay()).toMatchObject({ status: "okay", amount: 1000 }); await w.sj.pay(() => "tr"); }
      await w.same();
    }
  });
  it("work that reached the buyer too late can still get a yes, and holds the approved step for 14 days at most", async () => {
    const run = async () => {
      const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check(); w.clock.t = T0 + 3 * D; await w.cj.do("b", {}, { amount: 1000 }); w.clock.t = T0 + 5 * D; await w.sync();
      const h = w.cj.log.events().find((e) => e.event === "result" && e.ts >= T0 + 3 * D)!.hash; for (const j of [w.sj, w.cj]) j.log.hadAt(h, T0 + 5 * D);
      expect(w.pay().status).toBe("not_yet"); return w;
    };
    const w = await run(); w.clock.t = T0 + 19 * D; expect(w.pay()).toMatchObject({ status: "okay", amount: 1000 }); await w.sj.pay(() => "tr"); await w.same(); expect(w.pay()).toMatchObject({ status: "sent", amount: 1000 }); expect(w.pay().why).toBeUndefined();
    const y = await run(); await y.check(); expect(y.pay()).toMatchObject({ status: "okay", amount: 2000 }); await y.same();
  });
  it("a buyer who pays only what it approved, when the rest came in time, is shown to have paid too little", async () => {
    const w = await setup(); await w.cj.accept(); await w.one("a"); await w.check(); await w.one("b"); w.clock.t = T0 + 14 * D; expect(w.pay()).toMatchObject({ status: "okay", amount: 2000 });
    const put = (amount: number) => (w.sj as unknown as { put(e: string, b: object): Promise<void> }).put("paid", { amount });
    expect(await code(put(500))).toMatch(/costs 2000/); await put(1000); await w.same();
    expect(w.pay()).toMatchObject({ status: "sent", amount: 1000, why: expect.stringMatching(/more was owed/) });
  });
  it("a second yes doesn't start the 14 days again", async () => {
    const w = await setup(); await w.all(); await w.cj.finish(); await w.sync(); await w.sj.dispute("Hm"); await w.sync();
    w.clock.t = T0 + 13 * D; await w.sj.confirm(); await w.sync(); expect(w.pay().status).toBe("held");
    w.clock.t = T0 + 14 * D; expect(w.pay()).toMatchObject({ status: "okay", amount: 2000 }); await w.same();
  });
});

describe("the rules in words, and a key to read out", () => {
  it("says what is agreed and what is not", () => {
    expect(payRules(STANDARD_PAY).join(" ")).toMatch(/14 days, work handed in on time.*for 14 days in all.*steps the buyer approved are owed/);
    expect(payRules({ when: "proof" }).join(" ")).toMatch(/never answers, work that needs its own check is not owed.*no time limit.*nothing is owed until both agree/);
  });
  it("a code stands for one key, however it is typed", () => {
    const c = keyCode(store.keyId); expect(c).toMatch(/^([0-9A-HJKMNP-TV-Z]{5}-){4}[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(namesKey(c, store.keyId)).toBe(true); expect(namesKey(` ${c.toLowerCase().replace(/-/g, " ")} `, store.keyId)).toBe(true); expect(namesKey(c.replace(/0/g, "o").replace(/1/g, "l"), store.keyId)).toBe(true);
    expect(namesKey(store.keyId.toUpperCase(), store.keyId)).toBe(true); expect(namesKey(c, courier.keyId)).toBe(false);
    for (let i = 0; i < c.length; i++) if (c[i] !== "-") expect(namesKey(c.slice(0, i) + (c[i] === "7" ? "8" : "7") + c.slice(i + 1), store.keyId)).toBe(false);
    expect(readKeyWord(c.slice(0, -1))).toBeNull(); expect(readKeyWord("")).toBeNull(); expect(namesKey(store.keyId.slice(0, 25), store.keyId)).toBe(false);
  });
});
