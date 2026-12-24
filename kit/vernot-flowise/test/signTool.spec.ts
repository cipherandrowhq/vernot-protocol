// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { Trail, createIdentity, publicRecord, verifyTrail } from "@vernotprotocol/sdk";
import { signTool } from "../src/signTool";
import { cloudStamper } from "../../shared/signStep";

const identity = await createIdentity(), peers = [publicRecord(identity)];

describe("signTool", () => {
  it("signs before the tool runs, passes everything through, and signs an error as one", async () => {
    const trail = new Trail({ identity, peers }), at: number[] = [];
    const tool = { name: "refund", description: "Pays back", call: async (a: { n: number }, extra?: string) => { at.push(trail.records.length); if (a.n > 100) throw new Error("too much"); return `${a.n} ${extra}`; } };
    const signed = signTool(tool, trail);
    expect(await signed.call({ n: 40 }, "ok")).toBe("40 ok");
    await expect(signed.call({ n: 900 })).rejects.toThrow("too much");
    expect([signed.name, signed.description, at]).toEqual(["refund", "Pays back", [1, 3]]);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });
  it("does not run a tool while records cannot be saved", async () => {
    let ran = 0, checks = 0;
    const late = signTool({ name: "refund", call: () => { ran++; } }, new Trail({ identity, peers }), () => { if (++checks === 2) throw new Error("disk full"); });
    await expect(late.call({})).rejects.toThrow("disk full"); // its own record is the one that can't be saved
    const signed = signTool({ name: "refund", call: () => { ran++; } }, new Trail({ identity, peers }), () => { throw new Error("disk full"); });
    await expect(signed.call({})).rejects.toThrow("disk full");
    expect(ran).toBe(0);
  });
  it("reports a result that cannot be saved, and still returns it", async () => {
    let checks = 0;
    const said: string[] = [];
    const signed = signTool({ name: "refund", call: () => "paid" }, new Trail({ identity, peers }), () => { if (++checks === 3) throw new Error("disk full"); }, (m) => said.push(m));
    expect(await signed.call({})).toBe("paid");
    expect(said[0]).toContain("disk full");
  });
  it("returns the output, or the tool's own error, when only the result cannot be stamped", async () => {
    const said: string[] = [];
    const once = () => {
      let n = 0;
      const stamper = { stamp: async () => (n++ ? { status: "rejected", reason: "no" } : { status: "stamped", receipt: { id: "r" } }) };
      return new Trail({ identity, peers }, { stamper: stamper as any, stamp: "required" });
    };
    const sign = (call: () => unknown) => signTool({ name: "refund", call }, once(), () => {}, (m) => said.push(m));
    expect(await sign(() => "paid").call({})).toBe("paid");
    await expect(sign(() => { throw new Error("mine"); }).call({})).rejects.toThrow("mine");
    expect(said).toHaveLength(2);
  });
  it("refuses something that is not a tool", () => {
    expect(() => signTool({ name: "x" }, new Trail({ identity, peers }))).toThrow("tools with a name");
  });
});

describe("cloudStamper with a line break inside the API key", () => {
  const o = { apiKey: "vn_live_SECRET\nSECRET2", apiUrl: "http://127.0.0.1:9", agentId: "a" };
  it("goes on without stamping, unless the stamp is required", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await cloudStamper(identity, o)).toBeUndefined();
    const said = String(warn.mock.calls[0]);
    warn.mockRestore();
    const error = await cloudStamper(identity, { ...o, required: true }).then(() => "", (e: Error) => e.message);
    for (const m of [said, error]) { expect(m).toContain("API key"); expect(m).not.toContain("SECRET"); }
  });
});
