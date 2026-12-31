import { beforeAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { createIdentity, publicRecord, vernot, type VernotIdentity } from "../sdk";
import { issueGrant, MemoryGrantLedger, type DelegationGrant } from "../delegation";
import { checkSubjob, defineStep, jobDesk, JobRefusedError, outcome, verifyJob, type Job, type JobDeskOptions, type JobStep } from "../job";
import { jcs } from "../jcs";
import { acceptanceMessage } from "../acceptance";
import type { AnyEnvelope } from "../sdk";

const T0 = Date.parse("2027-01-15T14:00:00.000Z");
const H = 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();
let store: VernotIdentity, courier: VernotIdentity, rider: VernotIdentity, boss: VernotIdentity, stranger: VernotIdentity;
let peers: ReturnType<typeof publicRecord>[];
beforeAll(async () => {
  [store, courier, rider, boss, stranger] = await Promise.all([1, 2, 3, 4, 5].map((n) => createIdentity({ seed: new Uint8Array(32).fill(n) })));
  peers = [publicRecord(store, "store", "shop"), publicRecord(courier, "courier", "fast"), publicRecord(rider, "rider", "bikes"), publicRecord(boss, "boss", "shop")];
});

const refused = async (p: Promise<unknown>, code: RegExp) => {
  const e = await p.then(() => null, (x) => x);
  expect(e).toBeInstanceOf(JobRefusedError);
  expect((e as JobRefusedError).code).toMatch(code);
};

function world() {
  const clock = { t: T0 };
  const ran: string[] = [];
  const kinds = [
    defineStep({ kind: "delivery.pickup@1", run: ({ args }) => { ran.push("pickup"); return { order: (args as { order?: string }).order ?? null }; } }),
    defineStep({ kind: "delivery.buy@1", run: ({ amount }) => { ran.push(`buy ${amount}`); return { paid: amount }; } }),
    defineStep({ kind: "delivery.dropoff@1", run: () => { ran.push("dropoff"); return { signed_by: "front desk" }; } }),
    defineStep({ kind: "robot.fly@1", run: ({ args }) => { ran.push(`fly ${(args as { altitude_m: number }).altitude_m}`); return { max_altitude_m: (args as { altitude_m: number }).altitude_m }; } }),
  ];
  const desk = (identity: VernotIdentity, o: Partial<JobDeskOptions> = {}, format: "binary" | "json" = "binary", delegation?: DelegationGrant[]) =>
    jobDesk({ vernot: vernot({ identity, peers, format, now: () => clock.t, delegation }), steps: kinds, ...o });
  return { clock, ran, kinds, desk };
}
const STEPS: JobStep[] = [
  { id: "pickup", kind: "delivery.pickup@1", by: "worker", rules: [{ type: "eq", field: "/args/order", value: "1042" }] },
  { id: "toll", kind: "delivery.buy@1", by: "worker", max_amount: 5000, optional: true },
  { id: "dropoff", kind: "delivery.dropoff@1", by: "worker", after: ["pickup"], rules: [{ type: "in", field: "/out/signed_by", values: ["front desk", "reception"] }] },
];
const OFFER = () => ({ to: courier.keyId, title: "Deliver order 1042", steps: STEPS, maxTotal: 8000, currency: "USD", acceptBy: iso(T0 + H), finishBy: iso(T0 + 3 * H) });

async function started(o: Partial<ReturnType<typeof OFFER>> = {}, w = world(), so: Partial<JobDeskOptions> = {}, co: Partial<JobDeskOptions> = {}) {
  const S = w.desk(store, so), C = w.desk(courier, co);
  const sj = await S.offer({ ...OFFER(), ...o });
  const cj = (await C.receive(sj.record())).job!;
  await cj.accept();
  await S.receive(cj.record());
  const sync = async () => { await S.receive(cj.record()); await C.receive(sj.record()); };
  return { ...w, S, C, sj, cj, sync };
}

/** Signs an event the kit itself would refuse to make: what a dishonest partner can do. */
async function forge(job: Job, id: VernotIdentity, body: Record<string, unknown>, type: string, at: number, extra: Record<string, unknown> = {}, over: Record<string, unknown> = {}): Promise<AnyEnvelope> {
  const me = id.keyId === job.log.keys.buyer ? "buyer" : "worker", other = me === "buyer" ? "worker" : "buyer";
  const last = job.log.last(me), seen = job.log.last(other);
  const content = jcs({ vernot_job: 1, job: job.id, n: last ? last.n + 1 : 0, prev: last?.hash ?? null, seen: seen?.hash ?? null, ...body, ...over });
  return vernot({ identity: id, peers, now: () => at }).sign({ id: `x_${Math.random()}`, type, content, confidence: null, metadata: extra as never, timestamp: iso(at), signature: "" }, job.log.keys[other]);
}

describe("a job from offer to confirm", () => {
  for (const format of ["binary", "json"] as const) it(`both companies end with the same record (${format})`, async () => {
    const w = world(), S = w.desk(store, {}, format), C = w.desk(courier, {}, format);
    const sj = await S.offer(OFFER());
    expect(sj.state().status).toBe("offered");
    const cj = (await C.receive(sj.record())).job!;
    await cj.accept();
    expect(await cj.do("pickup", { order: "1042" })).toEqual({ ok: true, out: { order: "1042" } });
    expect((await cj.do("toll", {}, { amount: 1500 })).ok).toBe(true);
    expect((await cj.do("dropoff")).ok).toBe(true);
    await cj.finish();
    const rep = await S.receive(cj.record());
    expect(rep.refused).toEqual([]);
    expect(sj.state()).toMatchObject({ status: "done", reserved: 1500 });
    await sj.confirm();
    await C.receive(sj.record());
    expect(cj.state().status).toBe("confirmed");
    expect(cj.state()).toEqual(sj.state());
    expect(jcs(cj.record())).toBe(jcs(sj.record()));
    const v = await verifyJob(sj.record(), peers, { now: () => w.clock.t });
    expect(v).toMatchObject({ ok: true, problems: [], state: { status: "confirmed" } });
    // Days later too: nothing in the record goes stale.
    expect((await verifyJob(sj.record(), peers, { now: () => T0 + 400 * 24 * H })).ok).toBe(true);
  });

  it("works offline: a whole job arrives hours later, out of order and twice", async () => {
    const { sj, cj, S, clock } = await started();
    await cj.do("pickup", { order: "1042" });
    await cj.do("dropoff");
    await cj.finish();
    clock.t += 30 * H;
    const rec = [...cj.record()].reverse();
    const r = await S.receive([...rec, ...rec]);
    expect(r).toMatchObject({ refused: [], waiting: 0 });
    expect(sj.state().status).toBe("done");
  });

  it("one missing event is waited for, not guessed", async () => {
    const { sj, cj, S } = await started();
    await cj.do("pickup", { order: "1042" });
    const rec = cj.record();
    expect(await S.receive(rec[rec.length - 1])).toMatchObject({ added: 0, waiting: 1, refused: [] });
    expect(sj.state().steps.pickup.status).toBe("waiting");
    expect((await S.receive(rec)).added).toBe(2);
  });
});

describe("limits", () => {
  it("nothing runs past a step limit, the job limit, a rule or the order of steps", async () => {
    const { cj, ran } = await started();
    await refused(cj.do("dropoff"), /pickup comes first/);
    await refused(cj.do("pickup", { order: "9999" }), /rule: \/args\/order/);
    await refused(cj.do("toll", {}, { amount: 5001 }), /over_step_limit/);
    await refused(cj.do("toll", {}, { amount: 10.5 }), /./);
    await refused(cj.do("toll", {}, { amount: -1 }), /./);
    await refused(cj.do("pickup", { order: "1042" }, { amount: 1 }), /over_step_limit/);
    expect(ran).toEqual([]);
  });

  it("ten steps at once cannot pass the job's total", async () => {
    const steps: JobStep[] = Array.from({ length: 10 }, (_, i) => ({ id: `b${i}`, kind: "delivery.buy@1", by: "worker", max_amount: 5000, optional: true }));
    const { cj, ran, sj, sync } = await started({ steps, maxTotal: 12_000 });
    const rs = await Promise.allSettled(steps.map((s) => cj.do(s.id, {}, { amount: 5000 })));
    expect(rs.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(ran).toHaveLength(2);
    await sync();
    expect(sj.state().reserved).toBe(10_000);
  });

  it("a partner that signs past the limit is refused by the other side", async () => {
    const { cj, S, sj, clock } = await started();
    for (const [body, why] of [
      [{ event: "start", step: "toll", args: {}, amount: 9000 }, "over_step_limit"],
      [{ event: "start", step: "ghost", args: {}, amount: 0 }, "unknown_step"],
      [{ event: "start", step: "dropoff", args: {}, amount: 0 }, "step pickup comes first"],
    ] as const) {
      const r = await S.receive(await forge(cj, courier, body, "task_update", clock.t));
      expect(r.refused[0].reason).toBe(why);
    }
    const done = await forge(cj, courier, { event: "done" }, "task_result", clock.t);
    expect((await S.receive(done)).refused[0].reason).toMatch(/not finished/);
    expect(sj.state().status).toBe("working");
  });

  it("a result that breaks a rule is recorded as failed, and counts as spent", async () => {
    const { cj } = await started();
    await cj.do("pickup", { order: "1042" });
    expect(await cj.do("dropoff", {}, { run: () => ({ signed_by: "a stranger" }) })).toEqual({ ok: false, reason: "bad_result" });
    await refused(cj.finish(), /dropoff is not finished/);
    expect((await cj.do("dropoff")).ok).toBe(true);
    await cj.finish();
  });

  it("a step may spend less than it reserved, never more", async () => {
    const { cj } = await started();
    expect(await cj.do("toll", {}, { amount: 5000, run: () => outcome("a", { spent: 6000 }) })).toMatchObject({ ok: false, reason: "over_amount" });
    expect(cj.state().reserved).toBe(5000);
    expect((await cj.do("toll", {}, { amount: 3000, run: () => outcome("a", { spent: 1200 }) })).ok).toBe(true);
    expect(cj.state().reserved).toBe(6200);
  });

  it("a tool's own error text is not sent to the other company", async () => {
    const { cj } = await started();
    const r = await cj.do("pickup", { order: "1042" }, { run: () => { throw new Error("db password hunter2"); } });
    expect(r).toMatchObject({ ok: false, reason: "failed" });
    const last = cj.log.last("worker")!;
    expect(last.msg.content).not.toContain("hunter2");
  });

  it("the tool gets a copy: changing it changes nothing that was signed", async () => {
    const { cj, S, sj } = await started();
    await cj.do("pickup", { order: "1042" }, { run: (c) => { (c.args as { order: string }).order = "x"; return "ok"; } });
    await S.receive(cj.record());
    expect(sj.state().steps.pickup.args).toEqual({ order: "1042" });
  });

  it("one budget over jobs with two companies is counted at the source", async () => {
    const w = world();
    const S = w.desk(store, { budget: { limit: 10_000, currency: "USD" } });
    await S.offer({ ...OFFER(), maxTotal: 8000 });
    await refused(S.offer({ ...OFFER(), to: rider.keyId, maxTotal: 8000 }), /over_budget/);
    await S.offer({ ...OFFER(), to: rider.keyId, maxTotal: 2000 });
    await refused(S.offer({ ...OFFER(), maxTotal: 1, currency: "EUR" }), /budget_currency/);
    // A restart without a lasting ledger counts the saved jobs again.
    const S2 = w.desk(store, { budget: { limit: 10_000, currency: "USD" } });
    for (const j of S.jobs.values()) await S2.load(j.record());
    await refused(S2.offer({ ...OFFER(), maxTotal: 1 }), /over_budget/);
  });
});

describe("steps plug in and out", () => {
  it("an unknown kind of step cannot be offered or accepted, even when optional", async () => {
    const w = world();
    const S = w.desk(store), C = w.desk(courier);
    await refused(S.offer({ ...OFFER(), steps: [{ id: "a", kind: "crane.lift@1", by: "worker" }] }), /unknown_step: crane.lift@1/);
    S.add(defineStep({ kind: "crane.lift@1" }));
    const sj = await S.offer({ ...OFFER(), steps: [...STEPS, { id: "a", kind: "crane.lift@1", by: "worker", optional: true }] });
    const cj = (await C.receive(sj.record())).job!;
    await refused(cj.accept(), /unknown_step: crane.lift@1/);
    C.add(defineStep({ kind: "crane.lift@1", run: () => "up" }));
    await cj.accept();
    expect((await cj.do("a")).ok).toBe(true);
    expect(() => C.add(defineStep({ kind: "crane.lift@1" }))).toThrow(/already here/);
    // A new version is another kind of step.
    expect(C.kind("crane.lift@2")).toBeUndefined();
  });

  it("a kind taken out is refused in a running job", async () => {
    const { C, cj } = await started();
    C.remove("delivery.pickup@1");
    await refused(cj.do("pickup", { order: "1042" }), /unknown_step/);
  });

  it("a running job changes only once the worker agrees", async () => {
    const { sj, cj, S, C } = await started();
    await cj.do("pickup", { order: "1042" });
    await S.receive(cj.record());
    const swapped: JobStep[] = [STEPS[0], { id: "fly", kind: "robot.fly@1", by: "worker", after: ["pickup"], rules: [{ type: "max", field: "/args/altitude_m", value: 120 }] }];
    await sj.change({ steps: swapped, maxTotal: 9000 });
    await C.receive(sj.record());
    expect(cj.state().change!.steps).toHaveLength(2);
    await refused(cj.do("fly", { altitude_m: 50 }), /unknown_step/);
    await cj.agree();
    await S.receive(cj.record());
    await refused(cj.do("dropoff"), /unknown_step/);
    await refused(cj.do("fly", { altitude_m: 121 }), /altitude/);
    expect((await cj.do("fly", { altitude_m: 120 })).ok).toBe(true);
    await cj.finish();
    await S.receive(cj.record());
    expect(sj.state()).toMatchObject({ status: "done", terms: { max_total: 9000 } });
    await refused(cj.do("fly", { altitude_m: 1 }), /already_done/);
  });

  it("a change cannot touch a started step, drop below what is spent, or be agreed after the fact", async () => {
    const { sj, cj, S, C } = await started();
    await cj.do("toll", {}, { amount: 4000 });
    // The store has not seen the toll yet, so it may sign this; the courier cannot agree to it.
    await sj.change({ steps: [STEPS[0], STEPS[2]] });
    await C.receive(sj.record());
    await refused(cj.agree(), /toll has already started/);
    await cj.refuseChange("the toll is paid");
    await S.receive(cj.record());
    expect(sj.state().change).toBeUndefined();
    await refused(sj.change({ maxTotal: 3999 }), /below what is already spent/);
    await refused(sj.change({ steps: [STEPS[0], { ...STEPS[1], max_amount: 1 }, STEPS[2]] }), /toll has already started/);
    await refused(cj.change({ maxTotal: 90_000 }), /only the buyer/);
  });

  it("agreements are steps: both sign the exact text", async () => {
    const steps: JobStep[] = [
      { id: "nda", kind: "agreement@1", by: "worker", input: { text: "Keep the address private." } },
      { id: "terms", kind: "agreement@1", by: "buyer", input: { text: "Pay within 7 days." } },
      { ...STEPS[0], after: ["nda", "terms"] },
    ];
    const { sj, cj, S, sync, clock } = await started({ steps });
    await refused(cj.do("terms"), /belongs to the buyer/);
    const bad = await forge(cj, courier, { event: "start", step: "nda", args: { text_sha256: "0".repeat(64) }, amount: 0 }, "task_update", clock.t);
    expect((await S.receive(bad)).refused[0].reason).toMatch(/different text/);
    await cj.do("nda");
    await refused(cj.do("pickup", { order: "1042" }), /terms comes first/);
    await sj.do("terms");
    await sync();
    expect((await cj.do("pickup", { order: "1042" })).ok).toBe(true);
  });

  it("an extra check of your own runs before anything is signed", async () => {
    const w = world(), C = w.desk(courier), S = w.desk(store);
    C.remove("delivery.pickup@1");
    C.add(defineStep({ kind: "delivery.pickup@1", check: () => "van is full", run: () => { w.ran.push("no"); } }));
    const sj = await S.offer(OFFER()), cj = (await C.receive(sj.record())).job!;
    await cj.accept();
    const n = cj.record().length;
    await refused(cj.do("pickup", { order: "1042" }), /van is full/);
    expect(cj.record()).toHaveLength(n);
    expect(w.ran).toEqual([]);
  });
});

describe("swaps, replays and forgeries", () => {
  it("an event of one job is worth nothing in another", async () => {
    const w = await started();
    await w.cj.do("pickup", { order: "1042" });
    const other = await w.S.offer(OFFER());
    const cj2 = (await w.C.receive(other.record())).job!;
    await cj2.accept();
    await w.S.receive(cj2.record());
    // Job one's pickup, sent again: still job one's, and already there.
    await w.S.receive(w.cj.record());
    const r = await w.S.receive(w.cj.record());
    expect(r.added).toBe(0);
    expect(other.state().steps.pickup.status).toBe("waiting");
    // Mixed into the other job's record, it is called out.
    const v = await verifyJob([...other.record(), w.cj.record()[2]], peers, { now: () => T0 });
    expect(v.ok).toBe(false);
    expect(v.problems[0]).toMatch(/another_job/);
  });

  it("the same offer twice is one job", async () => {
    const w = await started();
    const n = w.C.jobs.size;
    expect((await w.C.receive([w.sj.record()[0], w.sj.record()[0]])).job).toBe(w.cj);
    expect(w.C.jobs.size).toBe(n);
    await refused(w.cj.accept(), /already_answered/);
  });

  it("an offer addressed to someone else, or made in another's name, is refused", async () => {
    const w = world(), S = w.desk(store), R = w.desk(rider);
    const sj = await S.offer(OFFER());
    expect((await R.receive(sj.record())).refused[0].reason).toBe("not_for_us");
    const terms = { ...sj.state().terms, buyer: { key_id: boss.keyId } };
    const env = await vernot({ identity: store, peers, now: () => T0 }).sign({ id: "x", type: "deal_proposal", content: jcs({ vernot_job: 1, event: "offer", n: 0, prev: null, seen: null, terms }), confidence: null, metadata: {}, timestamp: iso(T0), signature: "" }, courier.keyId);
    expect((await w.desk(courier).receive(env)).refused[0].reason).toBe("not_a_party");
  });

  it("a stranger's events and altered events are refused", async () => {
    const { cj, S, clock } = await started();
    expect((await S.receive(await forge(cj, stranger, { event: "cancel" }, "task_update", clock.t))).refused[0].reason).toBe("key_unknown");
    expect((await S.receive(await forge(cj, rider, { event: "cancel" }, "task_update", clock.t))).refused[0].reason).toBe("not_a_party");
    await cj.do("pickup", { order: "1042" });
    const env = JSON.parse(JSON.stringify(cj.record()[2])) as Record<string, string>;
    const k = Object.keys(env).find((x) => typeof env[x] === "string" && env[x].length > 2000)!;
    const c = env[k][300] === "A" ? "B" : "A";
    env[k] = env[k].slice(0, 300) + c + env[k].slice(301);
    expect((await S.receive(env)).refused).toHaveLength(1);
    for (const junk of [null, 5, "x", {}, [[]], { a: 1 }]) expect((await S.receive(junk)).added).toBe(0);
  });

  it("an accept has to bind this exact offer", async () => {
    const w = world(), S = w.desk(store), C = w.desk(courier);
    const a = await S.offer(OFFER()), b = await S.offer(OFFER());
    const cb = (await C.receive(b.record())).job!;
    await C.receive(a.record());
    const o = a.log.offer;
    const m = await acceptanceMessage({ envelope: o.envelope, msg: o.msg, keyId: store.keyId }, "accepted", { type: "deal_accept", content: jcs({ vernot_job: 1, event: "accept", job: b.id, n: 0, prev: null, seen: b.id }), now: () => T0 });
    const env = await vernot({ identity: courier, peers, now: () => T0 }).sign(m, store.keyId);
    expect((await S.receive(env)).refused[0].reason).toBe("acceptance_mismatch");
    const plain = await forge(cb, courier, { event: "accept" }, "deal_accept", T0);
    expect((await S.receive(plain)).refused[0].reason).toBe("acceptance_invalid");
  });

  it("a side that tells two stories is caught, with both as proof", async () => {
    const { cj, S, sj, clock } = await started();
    const one = await forge(cj, courier, { event: "note", text: "picked up at 2" }, "agent_message", clock.t);
    const two = await forge(cj, courier, { event: "note", text: "picked up at 4" }, "agent_message", clock.t);
    expect((await S.receive(one)).added).toBe(1);
    expect((await S.receive(two)).refused[0].reason).toBe("forked");
    expect(sj.state().status).toBe("forked");
    expect(sj.log.fork).toHaveLength(2);
    expect(sj.state().forkedBy).toBe("worker");
    // The honest side can still say something; it can go no further.
    await sj.note("Two stories"); await refused(sj.cancel(), /forked/);
    expect((await verifyJob([...sj.record(), two], peers, { now: () => clock.t })).state!.status).toBe("forked");
  });

  it("nobody can un-see a cancel", async () => {
    const { cj, C, S, sj, clock } = await started();
    await sj.cancel("not needed");
    await C.receive(sj.record());
    await refused(cj.do("pickup", { order: "1042" }), /cancelled/);
    await cj.note("got it");
    await S.receive(cj.record());
    const lie = await forge(cj, courier, { event: "start", step: "pickup", args: { order: "1042" }, amount: 0 }, "task_update", clock.t, {}, { seen: sj.id });
    expect((await S.receive(lie)).refused[0].reason).toBe("unsees_an_event");
  });

  it("unknown members, event types and rule types are refused, not ignored", async () => {
    const { cj, S, clock } = await started();
    expect((await S.receive(await forge(cj, courier, { event: "note", text: "a", hidden: 1 }, "agent_message", clock.t))).refused[0].reason).toBe("bad_event");
    expect((await S.receive(await forge(cj, courier, { event: "teleport" }, "agent_message", clock.t))).refused[0].reason).toBe("unknown_event");
    expect((await S.receive(await forge(cj, courier, { event: "__proto__" }, "agent_message", clock.t))).refused[0].reason).toBe("unknown_event");
    expect((await S.receive(await forge(cj, courier, { event: "note", text: "a" }, "task_update", clock.t))).refused[0].reason).toBe("bad_event");
    const w = world(), D = w.desk(store);
    for (const rules of [[{ type: "once" }], [{ type: "max", field: "/amount", value: 1, unless: "x" }], [{ type: "max", field: "/other", value: 1 }], [{ type: "max", field: "/amount", value: "1" }]] as never[]) {
      await refused(D.offer({ ...OFFER(), steps: [{ ...STEPS[0], rules }] }), /bad_terms/);
    }
  });
});

describe("cancelled, late, expired, disputed, unconfirmed", () => {
  it("work already under way when a cancel arrives stays on the record, and is counted apart", async () => {
    const { cj, S, C, sj, clock } = await started();
    await sj.cancel("changed my mind");
    clock.t += 60_000;
    await cj.do("toll", {}, { amount: 1000 });
    expect((await S.receive(cj.record())).refused).toEqual([]);
    expect(sj.state()).toMatchObject({ status: "cancelled", reserved: 1000, reservedAfterCancel: 1000 });
    await C.receive(sj.record());
    expect(cj.state()).toEqual(sj.state());
    await refused(cj.do("pickup", { order: "1042" }), /cancelled/);
    await refused(cj.finish(), /cancelled/);
  });

  it("a cancel and a finish that cross give both sides the same answer", async () => {
    const { cj, S, C, sj } = await started();
    await cj.do("pickup", { order: "1042" }); await cj.do("dropoff"); await cj.finish();
    await sj.cancel();
    await S.receive(cj.record()); await C.receive(sj.record());
    expect(sj.state()).toEqual(cj.state());
    expect(sj.state().status).toBe("cancelled");
    await sj.confirm();
    expect(sj.state().status).toBe("confirmed");
  });

  it("a long step can see the cancel", async () => {
    const { cj, C, sj } = await started();
    const saw: boolean[] = [];
    await cj.do("pickup", { order: "1042" }, { run: async (c) => { saw.push(c.cancelled()); await sj.cancel(); await C.receive(sj.record()); saw.push(c.cancelled()); return null; } });
    expect(saw).toEqual([false, true]);
    expect(cj.state().steps.pickup.status).toBe("ok");
  });

  it("late and expired", async () => {
    const w = world(), S = w.desk(store), C = w.desk(courier);
    const sj = await S.offer(OFFER()), cj = (await C.receive(sj.record())).job!;
    w.clock.t = T0 + H + 1;
    expect(cj.state().status).toBe("expired");
    await refused(cj.accept(), /offer_expired/);
    const b = await started();
    b.clock.t = T0 + 3 * H;
    expect(b.cj.state().status).toBe("late");
    await refused(b.cj.do("pickup", { order: "1042" }), /too_late/);
    // More time, once both agree.
    await b.sj.change({ finishBy: iso(T0 + 5 * H) });
    await b.C.receive(b.sj.record());
    await b.cj.agree();
    expect((await b.cj.do("pickup", { order: "1042" })).ok).toBe(true);
  });

  it("a result nobody confirms is never taken as a yes", async () => {
    const { cj, S, sj, clock } = await started();
    await cj.do("pickup", { order: "1042" }); await cj.do("dropoff"); await cj.finish();
    await S.receive(cj.record());
    clock.t += 90 * 24 * H;
    expect(sj.state().status).toBe("done");
    await refused(cj.confirm(), /only the buyer/);
  });

  it("only whoever opened a dispute closes it", async () => {
    const { cj, S, C, sj, sync } = await started();
    await cj.do("pickup", { order: "1042" }); await cj.do("dropoff"); await cj.finish();
    await S.receive(cj.record());
    await sj.confirm();
    await C.receive(sj.record());
    await cj.dispute("not paid");
    await sync();
    expect(sj.state()).toMatchObject({ status: "disputed", disputes: ["worker"] });
    await refused(sj.settle(), /only whoever/);
    await cj.settle();
    await sync();
    expect(sj.state().status).toBe("confirmed");
  });

  it("a date set in the future or moved back is refused", async () => {
    const { cj, S, clock } = await started();
    expect((await S.receive(await forge(cj, courier, { event: "note", text: "a" }, "agent_message", clock.t + 60_000))).refused[0].reason).toBe("time_in_future");
    expect((await S.receive(await forge(cj, courier, { event: "note", text: "a" }, "agent_message", clock.t - 60_000))).refused[0].reason).toBe("time_goes_back");
  });
});

describe("crashes and restarts", () => {
  it("nothing runs or leaves when the record cannot be saved", async () => {
    let broken = false;
    const sent = vi.fn();
    const { cj, ran } = await started({}, world(), {}, { save: () => { if (broken) throw new Error("disk full"); }, send: sent });
    const n = cj.record().length;
    broken = true; sent.mockClear();
    await expect(cj.do("pickup", { order: "1042" })).rejects.toThrow("disk full");
    expect(ran).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
    expect(cj.record()).toHaveLength(n);
    broken = false;
    expect((await cj.do("pickup", { order: "1042" })).ok).toBe(true);
  });

  it("a crash in the middle of a step shows as started and is not run twice", async () => {
    const w = world();
    let disk: AnyEnvelope[] = [];
    const { cj, S } = await started({}, w, {}, { save: (_id, r) => { disk = r; } });
    void cj.do("toll", {}, { amount: 2000, run: () => new Promise(() => {}) });
    await vi.waitFor(() => expect(cj.state().steps.toll.status).toBe("started"));
    const C2 = w.desk(courier);
    const j2 = (await C2.load(disk)).job!;
    expect(j2.state().steps.toll.status).toBe("started");
    await refused(j2.do("toll", {}, { amount: 2000 }), /already_started/);
    await j2.abandon("toll");
    expect(j2.state()).toMatchObject({ reserved: 2000, steps: { toll: { status: "failed" } } });
    expect((await S.receive(j2.record())).refused).toEqual([]);
  });

  it("a send that fails is not an error", async () => {
    let up = false;
    const { cj, S, sj } = await started({}, world(), {}, { send: () => { if (!up) throw new Error("offline"); } });
    expect((await cj.do("pickup", { order: "1042" })).ok).toBe(true);
    expect(cj.sendError).toBeInstanceOf(Error);
    up = true;
    await S.receive(cj.record());
    expect(sj.state().steps.pickup.status).toBe("ok");
  });
});

describe("who may offer (signed limits from a person)", () => {
  it("an agent offers only what its company's grant allows", async () => {
    const w = world();
    const grant = await issueGrant(boss, { subject: store.keyId, scope: ["job:offer"], caveats: [{ type: "max", field: "/max_total", value: 8000 }, { type: "budget", field: "/max_total", value: 10_000 }], now: () => T0 });
    const C = w.desk(courier, { authority: { trustedRoots: [boss.keyId], ledger: new MemoryGrantLedger(() => w.clock.t) } });
    const S = w.desk(store, {}, "binary", [grant]);
    const ok = (await C.receive((await S.offer(OFFER())).record())).job!;
    await ok.accept();
    expect((await C.receive((await S.offer({ ...OFFER(), maxTotal: 8001 })).record())).refused[0].reason).toBe("delegation_caveat");
    // Second job inside the per job cap, past the grant's budget.
    await refused((await C.receive((await S.offer(OFFER())).record())).job!.accept(), /delegation_exhausted/);
    // The grant does not cover changing a job.
    await S.receive(ok.record());
    const sj = S.jobs.get(ok.id)!;
    await sj.change({ maxTotal: 9000 });
    await C.receive(sj.record());
    await refused(ok.agree(), /delegation_/);
    expect((await C.receive((await w.desk(store).offer(OFFER())).record())).refused[0].reason).toBe("delegation_required");
  });
});

describe("a job inside a job", () => {
  const steps: JobStep[] = [
    { id: "leg", kind: "subjob@1", by: "worker", max_amount: 3000, kinds: ["robot.fly@1"] },
    { id: "dropoff", kind: "delivery.dropoff@1", by: "worker", after: ["leg"] },
  ];
  const limits = [{ kind: "robot.fly@1", rules: [{ type: "max", field: "/args/altitude_m", value: 120 }] }] as never;
  const child = (o = {}) => ({ to: rider.keyId, title: "Fly the last leg", maxTotal: 2500, finishBy: iso(T0 + 2 * H), steps: [{ id: "fly", kind: "robot.fly@1", by: "worker" as const }], ...o });

  it("cannot be wider than the step that starts it", async () => {
    const { cj, C } = await started({ steps, limits } as never);
    await refused(cj.subcontract("leg", child({ maxTotal: 3001 })), /spend more/);
    await refused(cj.subcontract("leg", child({ finishBy: iso(T0 + 4 * H) })), /ends after/);
    await refused(cj.subcontract("leg", child({ steps: [{ id: "b", kind: "delivery.buy@1", by: "worker" }] })), /does not allow/);
    await refused(cj.subcontract("leg", child({ steps: [{ id: "s", kind: "subjob@1", by: "worker", kinds: ["robot.fly@1"] }] })), /does not allow/);
    expect(C.jobs.size).toBe(1);
    await refused(cj.do("leg"), /subcontract/);
  });

  it("carries the limits down, reports back, and checks from the outside", async () => {
    const w = await started({ steps, limits } as never);
    const R = w.desk(rider);
    const sub = await w.cj.subcontract("leg", child());
    expect(w.cj.state().reserved).toBe(2500);
    const rj = (await R.receive(sub.record())).job!;
    await rj.accept();
    await refused(rj.do("fly", { altitude_m: 130 }), /altitude/);
    expect((await rj.do("fly", { altitude_m: 90 })).ok).toBe(true);
    await rj.finish();
    await w.C.receive(rj.record());
    await refused(w.cj.closeSubjob("leg"), /still done/);
    await refused(sub.change({ maxTotal: 2600 }), /already_done|spend more/);
    await sub.confirm();
    await w.cj.closeSubjob("leg");
    await w.S.receive(w.cj.record());
    expect(w.sj.state().steps.leg).toMatchObject({ status: "ok", spent: 0 });
    expect(checkSubjob(w.sj.state(), "leg", sub.state())).toBeNull();
    expect(checkSubjob(w.sj.state(), "leg", w.sj.state())).toMatch(/not the job/);
  });

  it("a smaller job cannot be widened later, and a cancel goes down the chain", async () => {
    const w = await started({ steps, limits } as never);
    const sub = await w.cj.subcontract("leg", child());
    const R = w.desk(rider), rj = (await R.receive(sub.record())).job!;
    await rj.accept();
    await w.C.receive(rj.record());
    await refused(sub.change({ maxTotal: 2600 }), /spend more/);
    await refused(sub.change({ limits: [] }), /drops a limit/);
    await w.sj.cancel("stop");
    await w.C.receive(w.sj.record());
    expect(sub.state().status).toBe("cancelled");
    await R.receive(sub.record());
    await refused(rj.do("fly", { altitude_m: 10 }), /cancelled/);
  });

  it("a partner that claims a wider smaller job is refused", async () => {
    const w = await started({ steps, limits } as never);
    const args = { job: "1".repeat(64), worker: rider.keyId, max_total: 2500, currency: "USD", finish_by: iso(T0 + 2 * H), kinds: ["robot.fly@1"], limits: [] };
    const r = await w.S.receive(await forge(w.cj, courier, { event: "start", step: "leg", args, amount: 2500 }, "task_update", w.clock.t));
    expect(r.refused[0].reason).toMatch(/drops a limit/);
    const r2 = await w.S.receive(await forge(w.cj, courier, { event: "start", step: "leg", args: { ...args, limits }, amount: 1 }, "task_update", w.clock.t));
    expect(r2.refused[0].reason).toMatch(/counted in full/);
  });
});

describe("both sides always agree", () => {
  it("random moves on both sides, lossy and late delivery: same state, never over a limit", async () => {
    const moves = ["pickup", "pickup", "dropoff", "finish", "confirm", "syncS", "syncC", "syncS", "syncC", "pickup", "toll", "fly", "dropoff", "terms", "finish", "cancel", "ccancel", "change", "agree", "no", "confirm", "dispute", "settle", "syncS", "syncC", "wait"] as const;
    const steps: JobStep[] = [...STEPS, { id: "terms", kind: "agreement@1", by: "buyer", input: { text: "hi" }, optional: true }];
    const seen = new Set<string>();
    await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom(...moves), { minLength: 5, maxLength: 25 }), async (list) => {
      const w = await started({ steps });
      const { sj, cj, S, C, clock } = w;
      let v = 0;
      for (const m of list) {
        const p: Promise<unknown> =
          m === "pickup" ? cj.do("pickup", { order: "1042" }) : m === "toll" ? cj.do("toll", {}, { amount: 5000, run: () => { throw new Error("x"); } })
          : m === "fly" ? cj.do(`x${v}`, {}, { amount: 100 }) : m === "dropoff" ? cj.do("dropoff") : m === "terms" ? sj.do("terms")
          : m === "finish" ? cj.finish() : m === "cancel" ? sj.cancel() : m === "ccancel" ? cj.cancel() : m === "agree" ? cj.agree() : m === "no" ? cj.refuseChange()
          : m === "change" ? sj.change({ maxTotal: 8000 + ++v, steps: [...sj.state().terms.steps, { id: `x${v}`, kind: "delivery.buy@1", by: "worker", max_amount: 100, optional: true }] })
          : m === "confirm" ? sj.confirm() : m === "dispute" ? sj.dispute("d") : m === "settle" ? sj.settle()
          : m === "syncS" ? S.receive(cj.record()).then((r) => expect(r.refused).toEqual([])) : m === "syncC" ? C.receive(sj.record()).then((r) => expect(r.refused).toEqual([]))
          : Promise.resolve(void (clock.t += 1000));
        await p.catch((e) => { if (!(e instanceof JobRefusedError)) throw e; });
      }
      expect((await S.receive(cj.record())).refused).toEqual([]);
      expect((await C.receive(sj.record())).refused).toEqual([]);
      expect(cj.state()).toEqual(sj.state());
      expect(cj.state().reserved).toBeLessThanOrEqual(cj.state().terms.max_total);
      expect((await verifyJob([...sj.record()].reverse(), peers, { now: () => clock.t })).ok).toBe(true);
      seen.add(sj.state().status);
    }), { numRuns: 80, seed: 7 });
    expect(seen.size).toBeGreaterThan(3);
  }, 120_000);
});
