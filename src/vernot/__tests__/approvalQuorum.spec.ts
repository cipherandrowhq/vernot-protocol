import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { actionTarget, signApproval } from "../approval";
import { checkApprovalQuorum } from "../approvalQuorum";

const agent = await createIdentity();
const [jane, omar, lee, mallory] = [await createIdentity(), await createIdentity(), await createIdentity(), await createIdentity()];
const peers = [agent, jane, omar, lee, mallory].map((i) => publicRecord(i));
const resolver = { resolve: async (id: string) => peers.find((p) => p.key_id === id) ?? null } as never;
const target = actionTarget("mcp:tool:wire", { amount: 5 });
const sign = (who: typeof jane, decision: "approved" | "denied" = "approved", t = target) =>
  signApproval(who, { agent: agent.keyId, action: "mcp:tool:wire", target: t, decision });
const rule = { n: 2, of: [jane.keyId, omar.keyId, lee.keyId] };
const base = { resolver, expect: { agent: agent.keyId, action: "mcp:tool:wire", target } };

describe("approval quorum (n of a named set)", () => {
  it("passes with two distinct trusted approvers", async () => {
    const r = await checkApprovalQuorum([await sign(jane), await sign(omar)], rule, base);
    expect(r).toMatchObject({ ok: true, approvers: [jane.keyId, omar.keyId].sort() });
  });
  it("counts one person once, even with two records", async () => {
    const r = await checkApprovalQuorum([await sign(jane), await sign(jane)], rule, base);
    expect(r).toMatchObject({ ok: false, reason: "quorum_not_met", have: 1, need: 2 });
  });
  it("ignores approvers outside the set and approvals for another target", async () => {
    const r = await checkApprovalQuorum([await sign(jane), await sign(mallory), await sign(omar, "approved", "0".repeat(64))], rule, base);
    expect(r).toMatchObject({ ok: false, reason: "quorum_not_met", have: 1 });
  });
  it("fails when any trusted approver denied", async () => {
    const r = await checkApprovalQuorum([await sign(jane), await sign(omar), await sign(lee, "denied")], rule, base);
    expect(r).toMatchObject({ ok: false, reason: "quorum_denied" });
  });
  it("ignores an edited record and an expired one", async () => {
    const edited = { ...(await sign(omar)), decision: "approved" as const, method: "x" };
    const r = await checkApprovalQuorum([await sign(jane), edited], rule, base);
    expect(r).toMatchObject({ ok: false, reason: "quorum_not_met", have: 1 });
    const old = await signApproval(omar, { agent: agent.keyId, action: "mcp:tool:wire", target, ttlMs: 1000 });
    const late = await checkApprovalQuorum([await sign(jane), old], rule, { ...base, at: Date.now() + 60_000 });
    expect(late).toMatchObject({ ok: false, reason: "quorum_not_met", have: 1 });
  });
  it("fails closed when a key cannot be looked up, or there are too many records to read", async () => {
    const down = { resolve: async (id: string) => { if (id === lee.keyId) throw new Error("down"); return peers.find((p) => p.key_id === id) ?? null; } } as never;
    const all = [await sign(jane), await sign(omar), await sign(lee, "denied")];
    expect(await checkApprovalQuorum(all, rule, { ...base, resolver: down })).toEqual({ ok: false, reason: "unavailable" });
    expect(await checkApprovalQuorum(Array(65).fill(all[0]), rule, base)).toEqual({ ok: false, reason: "quorum_too_many_records" });
  });
  it("needs to know what was approved", async () => {
    expect(await checkApprovalQuorum([await sign(jane), await sign(omar)], rule, { resolver, expect: { agent: agent.keyId, action: "mcp:tool:wire" } })).toEqual({ ok: false, reason: "quorum_target_missing" });
  });
  it("refuses a rule that cannot be met or names the same key twice", async () => {
    expect(await checkApprovalQuorum([], { n: 3, of: [jane.keyId, omar.keyId] }, base)).toMatchObject({ ok: false, reason: "quorum_rule_invalid" });
    expect(await checkApprovalQuorum([], { n: 1, of: [jane.keyId, jane.keyId] }, base)).toMatchObject({ ok: false, reason: "quorum_rule_invalid" });
    expect(await checkApprovalQuorum([], { n: 0, of: [jane.keyId] }, base)).toMatchObject({ ok: false, reason: "quorum_rule_invalid" });
  });
});
