import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { Trail, verifyTrail, redactTrail } from "../trail";

async function setup(format?: "json") {
  const id = await createIdentity();
  const v = vernot({ identity: id, peers: [publicRecord(id)], ...(format ? { format } : {}) });
  return { id, v, peers: [publicRecord(id)] };
}

describe("Trail.resume", () => {
  it("continues one chain across a restart and answers a call left open", async () => {
    const { v, peers } = await setup();
    const t1 = new Trail(v);
    await t1.call("a", "Bash", { command: "ls" });
    await t1.result("a", "ok");
    await t1.call("b", "Read", { file_path: "/x" });
    const stored = JSON.parse(JSON.stringify(t1.records));   // what a file or database would hold

    const t2 = await Trail.resume(v, stored);
    expect(t2.trailId).toBe(t1.trailId);
    expect(t2.openCalls()).toHaveLength(1);
    await t2.result(t2.openCalls()[0], "contents");
    await t2.call("c", "Write", { file_path: "/y" });
    await t2.result("c", "done");
    await t2.output("finished");
    await t2.seal();

    expect(t2.records.map((r) => r.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const rep = await verifyTrail(t2.records, peers, { requireSealed: true });
    expect(rep.problems).toEqual([]);
    expect(rep.unansweredCalls).toEqual([]);
  });

  it("works for a redactable trail and a third hop, and the shared copy still verifies", async () => {
    const { v, peers } = await setup();
    let t = new Trail(v, { redactable: true });
    await t.call("a", "pay", { amount: 5 });
    t = await Trail.resume(v, t.records, { redactable: true });
    await t.result(t.openCalls()[0], { ok: true });
    t = await Trail.resume(v, t.records, { redactable: true });
    await t.seal();
    expect((await verifyTrail(redactTrail(t.records), peers, { requireSealed: true })).ok).toBe(true);
  });

  it("refuses a sealed trail, a tampered one and an empty one; verify:false opts out", async () => {
    const { v } = await setup();
    const sealed = new Trail(v);
    await sealed.call("a", "x", {});
    await sealed.seal();
    await expect(Trail.resume(v, sealed.records)).rejects.toThrow(/trail_sealed/);
    const u = new Trail(v);
    await u.call("a", "x", { n: 1 });
    await u.result("a", "ok");
    const bad = JSON.parse(JSON.stringify(u.records));
    bad[0].envelope.content = bad[0].envelope.content?.replace?.("1", "2") ?? bad[0].envelope.content;
    bad[1].wire_sha256 = "00".repeat(32);
    await expect(Trail.resume(v, bad)).rejects.toThrow(/resume_invalid/);
    await expect(Trail.resume(v, [])).rejects.toThrow(/resume_invalid/);
    await expect(Trail.resume(v, bad, { verify: false })).resolves.toBeInstanceOf(Trail);
  });
});
