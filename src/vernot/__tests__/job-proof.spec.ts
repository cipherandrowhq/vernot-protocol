import { beforeAll, describe, expect, it } from "vitest";
import { createIdentity, publicRecord, vernot, type VernotIdentity } from "../sdk";
import { codeHash, defineStep, fileProof, jobDesk, JobRefusedError, newStepCode, outcome, verifyJob, witnessStep, type Job, type JobDesk, type JobStep, type ProofNeeds, type StepContext, type StepProof } from "../job";

const T0 = Date.parse("2027-01-15T14:00:00.000Z"), H = 3600_000, iso = (ms: number) => new Date(ms).toISOString();
let store: VernotIdentity, courier: VernotIdentity, lock: VernotIdentity, fake: VernotIdentity;
beforeAll(async () => { [store, courier, lock, fake] = await Promise.all([1, 2, 3, 4].map((n) => createIdentity({ seed: new Uint8Array(32).fill(n) }))); });
const photo = new TextEncoder().encode("a photo of the parcel at the door");

/** A drop off step whose tool returns whatever proof the test gives it. */
async function setup(proof: ProofNeeds, give: (c: StepContext, v: ReturnType<typeof vernot>) => StepProof | undefined | Promise<StepProof | undefined>, verify?: (out: unknown) => string | false) {
  const clock = { t: T0 }, peers = [publicRecord(store), publicRecord(courier)];
  const mk = (identity: VernotIdentity) => vernot({ identity, peers, now: () => clock.t });
  let runs = 0;
  const step = (v?: typeof verify) => defineStep({ kind: "delivery.dropoff@1", run: async (c) => { runs++; clock.t += 1000; return outcome({ door: "4B" }, { proof: await give(c, mk(lock)) }); }, ...(v ? { verify: ({ out }) => v(out) } : {}) });
  const S: JobDesk = jobDesk({ vernot: mk(store), steps: [step(verify)] }), C: JobDesk = jobDesk({ vernot: mk(courier), steps: [step()] });
  const steps: JobStep[] = [{ id: "drop", kind: "delivery.dropoff@1", by: "worker", proof }];
  const sj = await S.offer({ to: courier.keyId, title: "Deliver", steps, finishBy: iso(T0 + H) });
  const cj = (await C.receive(sj.record())).job!;
  await cj.accept();
  const sync = async () => { const a = await S.receive(cj.record()), b = await C.receive(sj.record()); return [...a.refused, ...b.refused]; };
  return { S, C, sj, cj, sync, clock, peers, mk, runs: () => runs };
}
const missing = async (j: Job, re: RegExp) => { const r = await j.do("drop"); expect(r).toMatchObject({ ok: false, reason: "missing_proof" }); expect(String((r as { error: Error }).error)).toMatch(re); expect(j.state().steps.drop.status).toBe("failed"); };

describe("a step that must show proof", () => {
  it("counts only when every file, the code and the witness are there, and says who confirmed it", async () => {
    const code = newStepCode();
    const w = await setup({ files: ["photo", "location"], code: codeHash(code), witness: [{ key_id: lock.keyId, name: "Door lock 4B" }], other_side: true },
      async (c, v) => ({ files: [fileProof("photo", photo), fileProof("location", photo)], code, witness: [await witnessStep(v, courier.keyId, { ...c, says: "Opened with code, parcel inside" })] }), (out) => (out as { door: string }).door === "4B" && "Looked in the parcel locker");
    expect(await w.cj.do("drop")).toEqual({ ok: true, out: { door: "4B" } });
    expect(w.cj.state().steps.drop.status).toBe("to_check");
    await expect(w.cj.finish()).rejects.toThrow(/drop is not finished/);
    expect(await w.sync()).toEqual([]);
    expect(await w.sj.checkResults()).toEqual([{ step: "drop", ok: true }]);
    expect(await w.sync()).toEqual([]);
    expect(w.cj.state().steps.drop).toMatchObject({ status: "ok", confirmedBy: [
      { what: "code" },
      { what: "witness", name: "Door lock 4B", says: "Opened with code, parcel inside" }, { what: "other_company", how: "Looked in the parcel locker" },
    ], files: [{ label: "photo", sha256: fileProof("photo", photo).sha256 }, { label: "location" }] });
    await w.cj.finish(); await w.sync(); await w.sj.confirm(); await w.sync();
    expect(w.cj.state()).toEqual(w.sj.state());
    // A third party with only the two companies' keys can check the witness too.
    expect(await verifyJob(w.sj.record(), w.peers, { now: () => w.clock.t })).toMatchObject({ ok: true, state: { status: "confirmed" } });
  });

  it("fails without a file, with a wrong code, or without the named witness", async () => {
    await missing((await setup({ files: ["photo"] }, () => ({ files: [fileProof("other", photo)] }))).cj, /file photo/);
    await missing((await setup({ files: ["photo"] }, () => undefined)).cj, /file photo/);
    await missing((await setup({ code: codeHash(newStepCode()) }, () => ({ code: newStepCode() }))).cj, /code from the place/);
    await missing((await setup({ witness: [{ key_id: fake.keyId, name: "Inspector" }] }, async (c, v) => ({ witness: [await witnessStep(v, courier.keyId, { ...c, says: "ok" })] }))).cj, /witness Inspector/);
  });

  it("refuses a witness statement from another try, another step, a later time, or with a changed word", async () => {
    let old: StepProof | undefined;
    const need: ProofNeeds = { witness: [{ key_id: lock.keyId, name: "Lock" }] };
    const w = await setup(need, async (c, v) => { if (!old) { old = { witness: [await witnessStep(v, courier.keyId, { ...c, says: "ok" })] }; throw new Error("first try broke"); } return old; });
    expect(await w.cj.do("drop")).toMatchObject({ ok: false, reason: "failed" });
    expect(await w.cj.do("drop")).toMatchObject({ ok: false, reason: "missing_proof" });
    await missing((await setup(need, async (c, v) => ({ witness: [await witnessStep(v, courier.keyId, { ...c, step: "pickup", says: "ok" })] }))).cj, /witness Lock/);
    await missing((await setup(need, async (c, v) => ({ witness: [await witnessStep({ ...v, config: { ...v.config, now: () => T0 + H } }, courier.keyId, { ...c, says: "ok" })] }))).cj, /witness/);
    await missing((await setup(need, async (c, v) => { const x = await witnessStep(v, courier.keyId, { ...c, says: "ok" }), y = await witnessStep(v, courier.keyId, { ...c, says: "no" }); return { witness: [{ key: x.key, statement: { ...x.statement, wire: (y.statement as { wire: string }).wire.slice(0, -8) + "AAAAAAAA" } as never }] }; })).cj, /signature holds/);
  });

  it("a witness cannot be one of the two companies, and built in steps take no proof", async () => {
    await expect(setup({ witness: [{ key_id: courier.keyId, name: "Me" }] }, () => undefined)).rejects.toThrow(/cannot be one of the two companies/);
    await expect(setup({}, () => undefined)).rejects.toThrow(/bad proof/);
    await expect(setup({ photo: true } as never, () => undefined)).rejects.toThrow(/bad proof/);
  });

  it("the other company can say no, and the step may be tried again", async () => {
    let door = "wrong door";
    const w = await setup({ other_side: true }, () => undefined, () => door === "4B" && "Seen it");
    await w.cj.do("drop"); await w.sync();
    await expect(w.cj.do("drop")).rejects.toThrow(/has not checked/);
    expect(await w.sj.checkResults()).toEqual([{ step: "drop", ok: false }]);
    await w.sync();
    expect(w.cj.state().steps.drop).toMatchObject({ status: "failed", refusedCheck: "Our own check did not find it." });
    await expect(w.cj.finish()).rejects.toThrow(/not finished/);
    door = "4B";
    await w.cj.do("drop"); await w.sync(); await w.sj.checkResults(); await w.sync();
    expect(w.cj.state().steps.drop).toMatchObject({ status: "ok", tries: 2 });
    await w.cj.finish();
  });

  it("nobody checks their own step, checks twice, or checks what needs none", async () => {
    const w = await setup({ other_side: true }, () => undefined);
    await w.cj.do("drop"); await w.sync();
    await expect(w.cj.check("drop", { ok: true })).rejects.toBeInstanceOf(JobRefusedError);
    const start = w.sj.toCheck()[0].start;
    expect(w.cj.log.wouldRefuse("worker", "check", { start, ok: true }, w.clock.t)).toBe("nobody checks their own step");
    await w.sj.check("drop", { ok: true, how: "Counted them" });
    await expect(w.sj.check("drop", { ok: false, reason: "changed my mind" })).rejects.toBeInstanceOf(JobRefusedError);
    expect(w.sj.log.wouldRefuse("buyer", "check", { start, ok: false }, w.clock.t)).toBe("already checked");
  });

  it("a check that throws signs nothing, and unasked proof is kept but claims no more than a file hash", async () => {
    const w = await setup({ other_side: true }, () => ({ files: [fileProof("photo", photo)], code: "unasked" }), () => { throw new Error("lookup down"); });
    await w.cj.do("drop"); await w.sync();
    await expect(w.sj.checkResults()).rejects.toThrow("lookup down");
    expect(w.sj.state().steps.drop).toMatchObject({ status: "to_check", files: [{ label: "photo" }] });
    // Its own photo is the worker's word, so nothing has confirmed the step yet.
    expect(w.sj.state().steps.drop.confirmedBy).toBeUndefined();
  });
});
