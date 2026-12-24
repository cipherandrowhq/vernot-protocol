import { describe, expect, it } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { Trail, verifyTrail } from "../trail";

describe("outputs with no exact JSON form", () => {
  it("are signed as their text, because the tool has already run", async () => {
    const id = await createIdentity(), peers = [publicRecord(id)];
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    const trail = new Trail({ identity: id, peers }, { redactable: true });
    const odd = [2 ** 60, { id: 2 ** 60 }, 10n, loop, { a: 10n, order: { id: 2 ** 60, note: "paid" } }, Object.create(null, { self: { value: 1 }, toString: { value: () => { throw new Error("no"); } }, toJSON: { value: () => { throw new Error("no"); } } }), "\ud800", { toJSON() { throw new Error("no"); } }];
    for (const [i, x] of odd.entries()) {
      await trail.call(i, "t", {});
      await trail.result(i, x);
    }
    await trail.output({ id: 2 ** 60 });
    const rep = await verifyTrail(trail.records, peers);
    expect(rep.problems).toEqual([]);
    expect(rep.unansweredCalls).toEqual([]);
    expect(trail.records[3].values?.output).toBe('{"id":1152921504606847000}');
    const signed = trail.records.filter((r) => r.kind === "tool_result").map((r) => r.values?.output);
    expect(signed[2]).toBe("10");
    expect(signed[3]).toContain("self");
    expect(signed[4]).toBe('{"a":"10","order":{"id":1152921504606847000,"note":"paid"}}');
  });
  it("one failed onRecord does not lose the records after it", async () => {
    const id = await createIdentity(), peers = [publicRecord(id)], saved: number[] = [];
    const quiet = () => {};
    process.on("unhandledRejection", quiet);
    let fail = true;
    const stamper = { stamp: async () => ({ status: "stamped", receipt: { id: "r" } }) };
    const trail = new Trail({ identity: id, peers }, { stamper: stamper as any, onRecord: (r) => { if (r.seq === 1 && fail) { fail = false; throw new Error("disk full"); } saved.push(r.seq); } });
    for (let i = 0; i < 5; i++) await trail.call(i, "t", {});
    await trail.flush();
    process.off("unhandledRejection", quiet);
    expect(trail.records.map((r) => r.seq)).toEqual([0, 1, 2, 3, 4]);
    expect(saved).toEqual([0, 2, 3, 4]);
  });
  it("a stamper that throws at once leaves a trail that still verifies", async () => {
    const id = await createIdentity(), peers = [publicRecord(id)];
    let n = 0;
    const stamper = { stamp: () => { if (!n++) throw new Error("no key"); return Promise.resolve({ status: "stamped", receipt: { id: "r" } }); } };
    const trail = new Trail({ identity: id, peers }, { stamper: stamper as any, stamp: "required" });
    await expect(trail.call("a", "t", {})).rejects.toThrow("no key");
    await trail.call("b", "t", {});
    expect((await verifyTrail(trail.records, peers)).problems).toEqual([]);
  });
  it("a stamp attempt that throws leaves a trail that still verifies", async () => {
    const id = await createIdentity(), peers = [publicRecord(id)];
    let n = 0;
    const stamper = { stamp: async () => { if (!n++) throw new Error("disk full"); return { status: "stamped", receipt: { id: "r" } }; } };
    const trail = new Trail({ identity: id, peers }, { stamper: stamper as any, stamp: "required" });
    await expect(trail.call("a", "t", {})).rejects.toThrow("disk full");
    await trail.call("b", "t", {});
    const rep = await verifyTrail(trail.records, peers);
    expect(rep.problems).toEqual([]);
    expect(trail.records.map((r) => r.stamp?.status)).toEqual(["error", "stamped"]);
  });
});
