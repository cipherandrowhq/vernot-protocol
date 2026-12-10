import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { Trail, verifyTrail, type TrailRecord } from "../trail";
import { issueGrant } from "../delegation";
import { actionTarget, approvalHash, noteHash, signApproval, verifyApproval, type HumanApproval } from "../approval";

const agent = await createIdentity();
const jane = await createIdentity();     // the person
const janeApp = await createIdentity();  // jane's approval app key, acting under her grant
const mallory = await createIdentity();
const peers = [publicRecord(agent), publicRecord(jane), publicRecord(janeApp), publicRecord(mallory)];
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

async function approvedRun(opts: { decision?: "approved" | "denied"; ttlMs?: number; approver?: typeof jane; chain?: never[] } = {}) {
  const t = new Trail({ identity: agent, peers });
  const call = await t.call("c1", "transfer_funds", { to: "acct_9", amount: 900 });
  const a = await signApproval(opts.approver ?? jane, {
    agent: agent.keyId, action: "mcp:tool:transfer_funds", target: call.wire_sha256, trail: t.trailId,
    decision: opts.decision, ttlMs: opts.ttlMs, method: "passkey", reason: "Vendor confirmed by phone", principal: "mailto:jane@acme.example",
  });
  const rec = await t.approval("c1", a);
  return { t, call, a, rec };
}

describe("human approvals (spec 12.10)", () => {
  it("signs hashes only and verifies offline", async () => {
    const target = actionTarget("mcp:tool:transfer_funds", { to: "acct_9", amount: 900 });
    const a = await signApproval(jane, { agent: agent.keyId, action: "mcp:tool:transfer_funds", target, reason: "Vendor confirmed by phone" });
    expect(JSON.stringify(a)).not.toContain("Vendor");
    expect(a.reason_sha256).toBe(noteHash("Vendor confirmed by phone"));
    const r = await verifyApproval(a, { resolver: { resolve: async (id: string) => peers.find((p) => p.key_id === id) ?? null } as never, approvers: [jane.keyId], expect: { target, decision: "approved" } });
    expect(r).toMatchObject({ ok: true, decision: "approved", approver: jane.keyId, rootKeyId: jane.keyId });
  });

  it("refuses an untrusted approver, an edited approval, a wrong target and an expired one", async () => {
    const res = { resolve: async (id: string) => peers.find((p) => p.key_id === id) ?? null } as never;
    const target = actionTarget("mcp:tool:x", {});
    const a = await signApproval(jane, { agent: agent.keyId, action: "mcp:tool:x", target, ttlMs: 60_000 });
    expect(await verifyApproval(a, { resolver: res, approvers: [mallory.keyId] })).toMatchObject({ ok: false, reason: "approval_untrusted" });
    const edited = { ...a, decision: "approved" as const, action: "mcp:tool:y" };
    expect(await verifyApproval(edited, { resolver: res, approvers: [jane.keyId] })).toMatchObject({ ok: false, reason: "approval_signature" });
    expect(await verifyApproval(a, { resolver: res, approvers: [jane.keyId], expect: { target: "0".repeat(64) } })).toMatchObject({ ok: false, reason: "approval_mismatch", detail: "target" });
    expect(await verifyApproval(a, { resolver: res, approvers: [jane.keyId], at: Date.now() + 120_000 })).toMatchObject({ ok: false, reason: "approval_expired" });
    expect(await verifyApproval({ ...a, extra: 1 }, { resolver: res, approvers: [jane.keyId] })).toMatchObject({ ok: false, reason: "approval_invalid" });
    const fake = await signApproval(mallory, { agent: agent.keyId, action: "mcp:tool:x", target });
    expect(await verifyApproval({ ...fake, approver: jane.keyId }, { resolver: res, approvers: [jane.keyId] })).toMatchObject({ ok: false, reason: "approval_signature" });
  });

  it("accepts an approval signed under the person's delegation grant, only for approve:<action>", async () => {
    const res = { resolve: async (id: string) => peers.find((p) => p.key_id === id) ?? null } as never;
    const target = actionTarget("mcp:tool:transfer_funds", {});
    const grant = await issueGrant(jane, { subject: janeApp.keyId, scope: ["approve:mcp:tool:*"], principal: "mailto:jane@acme.example" });
    const a = await signApproval(janeApp, { agent: agent.keyId, action: "mcp:tool:transfer_funds", target, chain: [grant] });
    expect(await verifyApproval(a, { resolver: res, approvers: [jane.keyId] })).toMatchObject({ ok: true, rootKeyId: jane.keyId, principal: "mailto:jane@acme.example" });
    const narrow = await issueGrant(jane, { subject: janeApp.keyId, scope: ["approve:mcp:tool:read_file"] });
    const b = await signApproval(janeApp, { agent: agent.keyId, action: "mcp:tool:transfer_funds", target, chain: [narrow] });
    expect(await verifyApproval(b, { resolver: res, approvers: [jane.keyId] })).toMatchObject({ ok: false, reason: "approval_untrusted" });
    // A grant to act (not to approve) does not let a key approve.
    const act = await issueGrant(jane, { subject: janeApp.keyId, scope: ["mcp:tool:*"] });
    const c = await signApproval(janeApp, { agent: agent.keyId, action: "mcp:tool:transfer_funds", target, chain: [act] });
    expect(await verifyApproval(c, { resolver: res, approvers: [jane.keyId] })).toMatchObject({ ok: false, reason: "approval_untrusted" });
    // Without the chain, the app key alone is not an approver.
    const d = await signApproval(janeApp, { agent: agent.keyId, action: "mcp:tool:transfer_funds", target });
    expect(await verifyApproval(d, { resolver: res, approvers: [jane.keyId] })).toMatchObject({ ok: false, reason: "approval_untrusted" });
  });

  it("links into the trail: call, approval, result verifies and reports who approved", async () => {
    const { t, a, rec } = await approvedRun();
    await t.result("c1", { ok: true });
    await t.seal();
    expect(rec.kind).toBe("approval_granted");
    const rep = await verifyTrail(t.records, peers, { requireSealed: true, approvals: { approvers: [jane.keyId], require: ["transfer_funds"] } });
    expect(rep.problems).toEqual([]);
    expect(rep.approvals).toHaveLength(1);
    expect(rep.approvals[0]).toEqual({ call: expect.stringMatching(/^call_[0-9a-f]{32}$/), decision: "approved", approver: jane.keyId, principal: "mailto:jane@acme.example", verified: true });
    expect(rec.approval).toEqual(a);
    expect(JSON.stringify(rec.envelope)).not.toContain("Vendor");
  });

  it("refuses a required tool that ran without approval, or after a denial", async () => {
    const t = new Trail({ identity: agent, peers });
    await t.call("c1", "transfer_funds", { amount: 900 });
    await t.result("c1", "sent");
    const rep = await verifyTrail(t.records, peers, { approvals: { approvers: [jane.keyId], require: ["transfer_funds"] } });
    expect(rep.problems).toEqual(["record 1: the tool ran without a verified human approval"]);
    expect((await verifyTrail(t.records, peers, { approvals: { approvers: [jane.keyId], require: (n) => n === "read_file" } })).ok).toBe(true);

    const { t: t2 } = await approvedRun({ decision: "denied" });
    await t2.result("c1", "sent anyway");
    const rep2 = await verifyTrail(t2.records, peers);
    expect(rep2.problems).toEqual(["record 2: the tool ran after a person denied it"]);
  });

  it("refuses an untrusted approver, an expired approval and a swapped approval in a trail", async () => {
    const { t } = await approvedRun({ approver: mallory });
    await t.result("c1", "sent");
    const rep = await verifyTrail(t.records, peers, { approvals: { approvers: [jane.keyId], require: ["transfer_funds"] } });
    expect(rep.ok).toBe(false);
    expect(rep.problems[0]).toMatch(/record 1: approval approval_untrusted/);

    const { t: t3 } = await approvedRun({ ttlMs: 1 });
    await new Promise((r) => setTimeout(r, 5));
    await t3.result("c1", "sent");
    const rep3 = await verifyTrail(t3.records, peers, { approvals: { approvers: [jane.keyId], require: ["transfer_funds"] } });
    expect(rep3.problems).toEqual(["record 2: the tool ran after its approval expired"]);

    const { t: t4 } = await approvedRun();
    const other = await approvedRun({ decision: "denied" });
    const swapped: TrailRecord[] = clone(t4.records);
    swapped[1].approval = clone(other.a) as HumanApproval;
    const rep4 = await verifyTrail(swapped, peers);
    expect(rep4.problems).toEqual(["record 1: approval does not match the hash the record signs"]);
    expect(approvalHash(other.a)).not.toBe(approvalHash(t4.records[1].approval!));
  });

  it("Trail.approval refuses an approval for another call, agent or trail", async () => {
    const t = new Trail({ identity: agent, peers });
    const c1 = await t.call("c1", "transfer_funds", { amount: 1 });
    await t.call("c2", "transfer_funds", { amount: 2 });
    const forC1 = await signApproval(jane, { agent: agent.keyId, action: "mcp:tool:transfer_funds", target: c1.wire_sha256 });
    await expect(t.approval("c2", forC1)).rejects.toThrow(/approval_mismatch/);
    const otherAgent = await signApproval(jane, { agent: mallory.keyId, action: "mcp:tool:transfer_funds", target: c1.wire_sha256 });
    await expect(t.approval("c1", otherAgent)).rejects.toThrow(/another agent/);
    const otherTrail = await signApproval(jane, { agent: agent.keyId, action: "mcp:tool:transfer_funds", target: c1.wire_sha256, trail: "trail_x" });
    await expect(t.approval("c1", otherTrail)).rejects.toThrow(/another trail/);
    await expect(t.approval("nope", forC1)).rejects.toThrow(/approval_no_call/);
    await t.approval("c1", forC1);
    expect((await verifyTrail(t.records, peers, { approvals: { approvers: [jane.keyId] } })).ok).toBe(true);
  });

  it("an expired grant cannot back a new approval by backdating signed_at", async () => {
    const res = { resolve: async (id: string) => peers.find((p) => p.key_id === id) ?? null } as never;
    const DAY = 86_400_000, t0 = Date.now() - 30 * DAY;
    const target = actionTarget("mcp:tool:transfer_funds", {});
    const grant = await issueGrant(jane, { subject: janeApp.keyId, scope: ["approve:mcp:tool:*"], ttlMs: 3600_000, now: () => t0 });
    // Signed "inside" the old window: it now expires with the grant, so it is refused for an action today.
    const late = await signApproval(janeApp, { agent: agent.keyId, action: "mcp:tool:transfer_funds", target, chain: [grant], now: () => t0 + 60_000 });
    expect(late.expires_at).toBe(grant.expires_at);
    expect(await verifyApproval(late, { resolver: res, approvers: [jane.keyId] })).toMatchObject({ ok: false, reason: "approval_expired" });
    // The same approval stripped of expires_at and re-signed by the delegate is refused outright.
    const { expires_at: _drop, sig: _sig, ...rest } = late;
    const { signWithContext } = await import("../delegation");
    const { APPROVAL_CONTEXT } = await import("../approval");
    const enc = new TextEncoder();
    const { jcs } = await import("../jcs");
    const bare = { ...rest, sig: "" } as HumanApproval;
    const { sig: _s, ...unsigned } = bare;
    bare.sig = Buffer.from(await signWithContext(janeApp, enc.encode(jcs(unsigned)), APPROVAL_CONTEXT)).toString("base64url");
    expect(await verifyApproval(bare, { resolver: res, approvers: [jane.keyId], at: t0 + 120_000 })).toMatchObject({ ok: false, reason: "approval_untrusted" });
    // Checked at a time inside the window it was valid for, the dated approval still verifies.
    expect(await verifyApproval(late, { resolver: res, approvers: [jane.keyId], at: t0 + 120_000 })).toMatchObject({ ok: true });
  });
});
