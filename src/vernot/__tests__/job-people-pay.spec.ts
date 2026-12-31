// Who approved, when the money is owed, every signature type, and the file an auditor gets.
import { beforeAll, describe, expect, it } from "vitest";
import { createIdentity, publicRecord, vernot, type VernotIdentity } from "../sdk";
import { approveMove, defineStep, jobDesk, JobRefusedError, outcome, verifyJob, witnessStep, type JobDeskOptions, type JobStep, type OfferOptions, type OkayToPay } from "../job";
import { checkJobFile, jobEvidence, jobFile, type JobFile } from "../jobFile";
import { signApproval } from "../approval";
import { keyRecordToJson } from "../sdk";

const T0 = Date.parse("2027-01-15T14:00:00.000Z"), H = 3600_000, iso = (ms: number) => new Date(ms).toISOString();
const id = (n: number, o: Parameters<typeof createIdentity>[0] = {}) => createIdentity({ seed: new Uint8Array(o?.hybrid ? 64 : 32).fill(n), ...o });
let store: VernotIdentity, courier: VernotIdentity, jane: VernotIdentity, omar: VernotIdentity, lock: VernotIdentity;
beforeAll(async () => { [store, courier, jane, omar, lock] = await Promise.all([1, 2, 3, 4, 5].map((n) => id(n))); });

const DROP: JobStep = { id: "drop", kind: "delivery.dropoff@1", by: "worker", max_amount: 5000, proof: { other_side: true } };
async function setup(o: Partial<OfferOptions> = {}, so: Partial<JobDeskOptions> = {}, co: Partial<JobDeskOptions> = {}, [a, b] = [store, courier]) {
  const clock = { t: T0 }, peers = [publicRecord(a), publicRecord(b)];
  const mk = (identity: VernotIdentity) => vernot({ identity, peers, now: () => clock.t });
  const kind = defineStep({ kind: "delivery.dropoff@1", run: ({ amount }) => { ran++; return outcome({ ok: true }, { spent: Math.min(amount, 4800) }); }, verify: () => "Seen" });
  let ran = 0;
  const S = jobDesk({ vernot: mk(a), steps: [kind], ...so }), C = jobDesk({ vernot: mk(b), steps: [kind], ...co });
  const sj = await S.offer({ to: b.keyId, title: "Deliver order 1042", steps: [DROP], maxTotal: 5000, currency: "USD", finishBy: iso(T0 + H), ...o });
  const got = await C.receive(sj.record()), cj = got.job!;
  const sync = async () => { const x = await S.receive(cj.record()), y = await C.receive(sj.record()); return [...x.refused, ...y.refused].map((r) => r.reason); };
  const work = async () => { await cj.accept(); await cj.do("drop", {}, { amount: 5000 }); await sync(); await sj.checkResults(); await sync(); await cj.finish(); await sync(); };
  return { S, C, sj, cj, sync, work, clock, peers, ran: () => ran };
}
const code = async (p: Promise<unknown>) => { const e = await p.then(() => null, (x) => x); expect(e).toBeInstanceOf(JobRefusedError); return (e as JobRefusedError).code; };

describe("a person's own yes", () => {
  const people = () => [{ by: "buyer" as const, key_id: jane.keyId, name: "Jane, head of supply", for: ["offer" as const, "confirm" as const, "paid" as const] }, { by: "worker" as const, key_id: omar.keyId, name: "Omar", for: ["accept" as const, "start" as const], steps: ["drop"] }];
  const says = (who: () => VernotIdentity, name: string): JobDeskOptions["approve"] => (ask) => (ask.needs.length ? approveMove(who(), ask, { name, method: "passkey", now: () => T0 }) : undefined);

  it("is in the record for each move the terms name, and anyone can check it", async () => {
    const w = await setup({ people: people(), pay: { when: "confirmed" } }, { approve: says(() => jane, "Jane") }, { approve: says(() => omar, "Omar") });
    await w.work(); await w.sj.confirm(); await w.sj.pay(() => "tr_1"); expect(await w.sync()).toEqual([]);
    const r = await verifyJob(w.cj.record(), w.peers, { now: () => w.clock.t });
    expect(r.ok).toBe(true);
    expect(r.events!.filter((e) => e.approvals.length).map((e) => [e.event, e.approvals[0].key_id, e.approvals[0].method])).toEqual([["offer", jane.keyId, "passkey"], ["accept", omar.keyId, "passkey"], ["start", omar.keyId, "passkey"], ["confirm", jane.keyId, "passkey"], ["paid", jane.keyId, "passkey"]]);
    expect(jobEvidence(r)[0].shows).toHaveLength(5);
    expect(jobEvidence(r)[0].shows[0]).toContain("Jane, head of supply");
  });

  it("without it nothing is signed, run or paid", async () => {
    expect(await code(setup({ people: people() }))).toMatch(/needs a yes from Jane/);
    const w = await setup({ people: people(), pay: { when: "confirmed" } }, { approve: says(() => jane, "Jane") });
    expect(await code(w.cj.accept())).toMatch(/needs a yes from Omar/);
    expect(w.cj.state().status).toBe("offered");
    // The wrong person, a no, and a yes for another move.
    const other = await setup({ people: people() }, { approve: says(() => jane, "Jane") }, { approve: says(() => jane, "Omar") });
    expect(await code(other.cj.accept())).toMatch(/needs a yes from Omar/);
    const no = await setup({ people: people() }, { approve: says(() => jane, "Jane") }, { approve: () => false });
    expect(await code(no.cj.accept())).toBe("not_approved");
    const moved = await setup({ people: people() }, { approve: says(() => jane, "Jane") }, { approve: (ask) => approveMove(omar, { ...ask, action: "job:confirm" }, { now: () => T0 }) });
    expect(await code(moved.cj.accept())).toBe("bad_approval");
  });

  it("does not run a step or pay before the yes", async () => {
    let omarSays = true, paid = 0;
    const w = await setup({ people: people(), pay: { when: "confirmed" } }, { approve: (ask) => (ask.event === "paid" ? undefined : says(() => jane, "Jane")!(ask)) }, { approve: (ask) => (ask.event === "start" && !omarSays ? undefined : says(() => omar, "Omar")!(ask)) });
    omarSays = false; await w.cj.accept();
    expect(await code(w.cj.do("drop", {}, { amount: 5000 }))).toMatch(/needs a yes from Omar/);
    expect(w.ran()).toBe(0);
    omarSays = true; await w.cj.do("drop", {}, { amount: 5000 }); await w.sync(); await w.sj.checkResults(); await w.sync(); await w.cj.finish(); await w.sync(); await w.sj.confirm();
    expect(await code(w.sj.pay(() => { paid++; }))).toMatch(/needs a yes from Jane/);
    expect(paid).toBe(0);
  });

  it("a partner that leaves the yes out, or reuses one, is refused by the other side", async () => {
    const { jcs } = await import("../jcs"), { acceptanceMessage } = await import("../acceptance");
    const w = await setup({ people: people() }, { approve: says(() => jane, "Jane") }, { approve: says(() => omar, "Omar") });
    const offer = w.cj.log.offer, v = vernot({ identity: courier, peers: w.peers, now: () => T0 });
    const forge = async (extra: Record<string, unknown>) => v.sign(await acceptanceMessage({ envelope: offer.envelope, msg: offer.msg, keyId: store.keyId }, "accepted", { type: "deal_accept", content: jcs({ vernot_job: 1, event: "accept", job: w.cj.id, n: 0, prev: null, seen: w.cj.id, ...extra }), now: () => T0 }), store.keyId);
    const why = async (extra: Record<string, unknown>) => (await w.S.receive(await forge(extra))).refused[0]?.reason;
    expect(await why({})).toMatch(/needs a yes from Omar/);
    expect(await why({ approved: [{ key: keyRecordToJson({ ...publicRecord(omar), registered_at: iso(0) }), approval: (offer.body.approved as { approval: unknown }[])[0].approval }] })).toBe("bad_approval");
    const elsewhere = await approveMove(omar, { action: "job:accept", agent: courier.keyId, target: "a".repeat(64) }, { now: () => T0 });
    expect(await why({ approved: [elsewhere] })).toMatch(/something else/);
    const ask = w.cj.log.ask("worker", "accept", {});
    const denied = await signApproval(omar, { agent: ask.agent, action: ask.action, target: ask.target, decision: "denied", now: () => T0 });
    expect(await why({ approved: [{ key: elsewhere.key, approval: denied }] })).toBe("bad_approval");
    const old = await approveMove(omar, ask, { ttlMs: 1000, now: () => T0 - 60_000 });
    expect(await why({ approved: [old] })).toBe("bad_approval");
    expect(w.sj.state().status).toBe("offered");
  });

  it("a change cannot drop the person, and a person cannot be the agent's own key", async () => {
    const w = await setup({ people: people() }, { approve: says(() => jane, "Jane") }, { approve: says(() => omar, "Omar") });
    await w.cj.accept(); await w.sync();
    const t = { ...w.sj.state().terms }; delete t.people;
    expect(w.sj.log.wouldRefuse("buyer", "change", { terms: t }, T0)).toMatch(/who has to approve/);
    expect(await code(setup({ people: [{ by: "buyer", key_id: store.keyId, name: "Me", for: ["confirm"] }] }))).toMatch(/key of their own/);
    expect(await code(setup({ people: [{ by: "worker", key_id: omar.keyId, name: "Omar", for: ["paid"] }] }))).toMatch(/can approve accept/);
  });
});

describe("okay to pay", () => {
  it("tells the buyer's own system once the job is confirmed: what worked, not what was set aside", async () => {
    const w = await setup({ pay: { when: "confirmed" } }), sent: OkayToPay[] = [];
    await w.work();
    expect(w.sj.state().pay).toEqual({ status: "not_yet", amount: 4800, why: "the buyer has not confirmed the job" });
    expect(await code(w.sj.pay(() => {}))).toMatch(/not okay to pay/);
    await w.sj.confirm();
    // A payment system that fails leaves nothing signed, and the next try has the same key.
    await expect(w.sj.pay((p) => { sent.push(p); throw new Error("bank down"); })).rejects.toThrow("bank down");
    expect(w.sj.state().pay!.status).toBe("okay");
    await Promise.all([w.sj.pay((p) => { sent.push(p); return "tr_123"; }), w.sj.pay((p) => { sent.push(p); return "tr_456"; })]);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual({ job: w.sj.id, title: "Deliver order 1042", amount: 4800, currency: "USD", to: { key_id: courier.keyId }, idempotencyKey: `vernot-job-${w.sj.id}` });
    expect(sent[1]).toEqual(sent[0]);
    expect(await w.sj.pay(() => { throw new Error("never again"); })).toMatchObject({ status: "sent", ref: "tr_123" });
    await w.sync(); await w.cj.received(); await w.sync();
    expect(w.sj.state().pay).toEqual({ status: "received", amount: 4800, ref: "tr_123" });
    expect(w.cj.state()).toEqual(w.sj.state());
  });
  it("on proof it is owed when finished, without waiting for a confirm, and a dispute holds it", async () => {
    const w = await setup({ pay: { when: "proof" } });
    await w.work();
    expect(w.sj.state().pay).toEqual({ status: "okay", amount: 4800 });
    await w.sj.dispute("Box was open"); await w.sync();
    expect(w.cj.state().pay).toMatchObject({ status: "held" });
    expect(await code(w.sj.pay(() => {}))).toMatch(/dispute/);
    await w.sj.settle();
    await w.sj.pay(() => {});
    expect(await code(w.cj.pay(() => {}))).toMatch(/only the buyer/);
  });
  it("a photo alone is not proof to pay on, and terms without pay owe nothing", async () => {
    expect(await code(setup({ pay: { when: "proof" }, steps: [{ ...DROP, proof: { files: ["photo"] } }] }))).toMatch(/file alone/);
    const w = await setup(); await w.work();
    expect(w.sj.state().pay).toBeUndefined();
    expect(await code(w.sj.pay(() => {}))).toMatch(/do not say when to pay/);
    expect(w.sj.log.wouldRefuse("buyer", "paid", { amount: 1 }, T0)).toMatch(/do not say/);
  });
  it("the buyer cannot sign another amount, and nobody else can say it was received", async () => {
    const w = await setup({ pay: { when: "proof" } });
    expect(await code(w.cj.received())).toBe("not_paid");
    await w.work();
    expect(w.cj.log.wouldRefuse("buyer", "paid", { amount: 1 }, T0)).toBe("the job costs 4800");
    await w.sj.pay(() => "x");
    expect(await code(w.sj.received())).toMatch(/only the worker/);
  });
  it("the worker can say the money arrived before the buyer says it paid, and then it is not paid twice", async () => {
    const w = await setup({ pay: { when: "proof" } }); await w.work();
    await w.cj.received(); await w.sync();
    expect(w.sj.state().pay).toEqual({ status: "received", amount: 4800 });
    let sent = 0;
    expect(await w.sj.pay(() => { sent++; })).toEqual({ status: "received", amount: 4800 });
    expect(sent).toBe(0);
    expect(w.sj.log.wouldRefuse("buyer", "paid", { amount: 4800 }, T0)).toBe("already_paid");
    expect(await code(w.sj.close({ amount: 1 }))).toBe("already_paid");
  });
});

describe("every signature can use another quantum safe key", () => {
  const TYPES = [{}, { hybrid: true }, { alg: "ML-DSA-65" as const }, { alg: "ML-DSA-87" as const }];
  it("companies, witness and approver each with their own type, in one record", async () => {
    const [a, b, w1, p] = await Promise.all([id(11, TYPES[3]), id(12, TYPES[1]), id(13, TYPES[2]), id(14, TYPES[3])]);
    const peers = [publicRecord(a), publicRecord(b)], now = () => T0, mk = (identity: VernotIdentity) => vernot({ identity, peers, now });
    const kind = defineStep({ kind: "x.look@1", run: async (c) => outcome(null, { proof: { witness: [await witnessStep(mk(w1), b.keyId, { ...c, says: "Seen" })] } }) });
    const S = jobDesk({ vernot: mk(a), steps: [kind], approve: (ask) => (ask.event === "confirm" ? approveMove(p, ask, { now }) : undefined) }), C = jobDesk({ vernot: mk(b), steps: [kind] });
    const sj = await S.offer({ to: b.keyId, title: "Look", finishBy: iso(T0 + H), people: [{ by: "buyer", key_id: p.keyId, name: "P", for: ["confirm"] }], steps: [{ id: "look", kind: "x.look@1", by: "worker", proof: { witness: [{ key_id: w1.keyId, name: "Camera" }] } }] });
    const cj = (await C.receive(sj.record())).job!;
    await cj.accept(); expect(await cj.do("look")).toMatchObject({ ok: true }); await cj.finish();
    expect((await S.receive(cj.record())).refused).toEqual([]);
    await sj.confirm();
    const f = JSON.parse(JSON.stringify(await jobFile(sj))) as JobFile, r = await checkJobFile(f, { now });
    expect(r).toMatchObject({ ok: true, state: { status: "confirmed" }, keys: { algorithms: { [a.keyId]: "ML-DSA-87", [b.keyId]: "MLDSA44-Ed25519" } } });
  });
  it("a key that is not quantum safe is refused everywhere", async () => {
    const ed = { key_id: "a".repeat(64), public_key: "A".repeat(43), algorithm: "Ed25519" };
    const w = await setup();
    const f = await jobFile(w.sj);
    expect((await checkJobFile({ ...f, keys: [ed, ed] })).ok).toBe(false);
    const { readApproval, readStatement } = await import("../jobLog");
    const r = { resolve: async () => null };
    expect(await readApproval({ key: ed, approval: {} }, r as never, T0, T0)).toBeNull();
    expect(await readStatement({ key: ed, statement: w.sj.record()[0] }, r as never, () => T0)).toBeNull();
  });
});

describe("the file for an archive or an auditor", () => {
  it("checks with nothing else, shows a changed word, and says what it does not show", async () => {
    const w = await setup({ pay: { when: "proof" } }); await w.work();
    const f = JSON.parse(JSON.stringify(await jobFile(w.cj))) as JobFile, later = () => T0 + 400 * 24 * H;
    const r = await checkJobFile(f, { now: later });
    expect(r).toMatchObject({ ok: true, keys: { buyer: store.keyId, worker: courier.keyId } });
    const rows = jobEvidence(r);
    expect(rows.every((x) => x.not && x.see.length && x.shows.length)).toBe(true);
    expect(rows[0].shows[0]).toMatch(/No person's approval/);
    expect(JSON.stringify(rows)).not.toMatch(/compliant|certified|proven/i);
    // Only the keys you name count, when you name them.
    expect((await checkJobFile(f, { now: later, peers: [publicRecord(jane), publicRecord(omar)] })).ok).toBe(false);
    const cut = { ...f, events: f.events.filter((_, i) => i !== 2) };
    expect((await checkJobFile(cut, { now: later })).ok).toBe(false);
    for (const x of [null, 1, {}, { vernot_job_record: 1 }, { vernot_job_record: 1, events: [], keys: [] }]) expect((await checkJobFile(x)).ok).toBe(false);
  });
});
