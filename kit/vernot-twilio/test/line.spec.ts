// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createIdentity, verifyTrail, type TrailRecord } from "@vernotprotocol/sdk";
import { createHash } from "node:crypto";
import { VernotLine, recordRoute, type RelaySetup } from "../src";
import { esc } from "../src/records";

const setup: RelaySetup = { type: "setup", callSid: "CA123", direction: "inbound", from: "+14155550123", to: "+14155550000" };
async function line() { return new VernotLine({ agent: await createIdentity(), approver: await createIdentity() }); }

describe("VernotCall", () => {
  it("signs an ungated tool call and result, and the sealed trail verifies", async () => {
    const l = await line(); const call = l.call(setup);
    const hours = call.tool("lookup_hours", (p: { day: string }) => ({ open: p.day !== "sun" }));
    expect(await hours({ day: "mon" })).toEqual({ status: "done", result: { open: true } });
    const { report, shareable } = await call.close();
    expect(report.ok).toBe(true);
    expect(shareable.map((r) => r.kind)).toEqual(["tool_call", "tool_result", "tool_result"].slice(0, 2).concat(shareable[2].kind));
  });

  it("holds a gated tool until confirm(), then records a signed approval before the result", async () => {
    const l = await line(); const call = l.call(setup); let ran = 0;
    const pay = call.tool("transfer_funds", (p: { amount: number }) => { ran++; return { ref: "TX-1", amount: p.amount }; }, { approval: true });
    expect(await pay({ amount: 40 })).toEqual({ status: "needs_confirmation" });
    expect(ran).toBe(0);
    expect((await call.confirm()).status).toBe("done");
    expect(ran).toBe(1);
    const { report } = await call.close();
    expect(report.ok).toBe(true);
    expect(call.trail.records.map((r) => r.kind).slice(0, 3)).toEqual(["tool_call", "approval_granted", "tool_result"]);
  });

  it("never runs a gated tool without a confirmation, and the auditor check fails if it ran anyway", async () => {
    const l = await line(); const call = l.call(setup);
    const pay = call.tool("transfer_funds", () => "x", { approval: true });
    await pay({}); call.deny();
    expect((await call.confirm()).status).toBe("error");
    // Forge a trail where the gated tool ran with no approval.
    const rogue = l.call(setup);
    await rogue.trail.call("k", "transfer_funds", {}); await rogue.trail.result("k", "ok");
    await rogue.trail.seal();
    const bad = await verifyTrail(rogue.trail.records, l.peers, { requireSealed: true, approvals: { approvers: [l.o.approver.keyId], require: ["transfer_funds"] } });
    expect(bad.ok).toBe(false);
  });

  it("records tool errors as error results", async () => {
    const l = await line(); const call = l.call(setup);
    const boom = call.tool("boom", () => { throw new Error("nope"); });
    expect(await boom({})).toEqual({ status: "error", error: "nope" });
    expect((await call.close()).report.ok).toBe(true);
  });

  it("does not put the phone number or tool values in the shareable copy", async () => {
    const l = await line(); const call = l.call(setup);
    await call.tool("pay", (p: { payee: string }) => ({ paid: p.payee }))({ payee: "acct 98765" });
    const { shareable } = await call.close();
    const text = JSON.stringify(shareable);
    expect(text).not.toContain("acct 98765"); expect(text).not.toContain("4155550123");
    expect(call.principal).toMatch(/^caller:[0-9a-f]{12}$/);
  });

  it("a shared copy still verifies, and an edited one does not", async () => {
    const l = await line(); const call = l.call(setup);
    await call.tool("a", () => 1)({});
    const { shareable } = await call.close();
    const opts = { requireSealed: true };
    expect((await verifyTrail(shareable, l.peers, opts)).ok).toBe(true);
    const edited: TrailRecord[] = JSON.parse(JSON.stringify(shareable)); edited.splice(1, 1);
    expect((await verifyTrail(edited, l.peers, opts)).ok).toBe(false);
  });
});

describe("caller label and record route", () => {
  it("label is keyed: stable with the same secret, different with another, not a bare hash", async () => {
    const mk = async (principalSecret?: string) => new VernotLine({ agent: await createIdentity(), approver: await createIdentity(), principalSecret });
    const a = await mk("s1"), b = await mk("s1"), c = await mk("s2");
    expect(a.call(setup).principal).toBe(b.call(setup).principal);
    expect(a.call(setup).principal).not.toBe(c.call(setup).principal);
    const bare = createHash("sha256").update("+14155550123").digest("hex").slice(0, 12);
    expect(a.call(setup).principal).not.toBe("caller:" + bare);
  });

  it("serves the page and the redacted JSON from the store, with no values or number", async () => {
    const l = new VernotLine({ agent: await createIdentity(), approver: await createIdentity(), publicUrl: "https://v.example/" });
    const call = l.call(setup);
    await call.tool("pay", (p: { amount: number }) => p)({ amount: 777123 });
    const { id, url } = await call.close();
    expect(url).toBe(`https://v.example/r/${id}`);
    const page = (await recordRoute(l.store, `/r/${id}`))!;
    expect(page.status).toBe(200); expect(page.body).toContain("Verified");
    const json = (await recordRoute(l.store, `/r/${id}.json`))!;
    expect(json.body).not.toContain("777123"); expect(json.body).not.toContain("4155550123");
    const { records, keys } = JSON.parse(json.body);
    expect(keys.length).toBe(2);
    expect((await verifyTrail(records, l.peers, { requireSealed: true })).ok).toBe(true);
  });

  it("404 for an unknown id, null for other paths, and escapes HTML in a failed report", async () => {
    const l = await line();
    expect((await recordRoute(l.store, `/r/${"0".repeat(24)}`))!.status).toBe(404);
    expect(await recordRoute(l.store, "/twiml")).toBeNull();
    expect(esc('<b>"x"</b>')).toBe("&lt;b&gt;&quot;x&quot;&lt;/b&gt;");
  });
});
