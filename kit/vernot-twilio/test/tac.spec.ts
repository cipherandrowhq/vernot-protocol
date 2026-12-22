// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { defineTool } from "twilio-agent-connect";
import { createIdentity } from "@vernotprotocol/sdk";
import { VernotLine, withCall, vernotTool, vernotConfirmTool, protectTac } from "../src";

const setup = { type: "setup" as const, callSid: "CA1", from: "+14155550123" };
const sleep = () => new Promise((r) => setTimeout(r, 1));

describe("TAC adapter", () => {
  it("signs a real TAC defineTool, gates it, and keeps two calls apart", async () => {
    const line = new VernotLine({ agent: await createIdentity(), approver: await createIdentity() });
    let ran = 0;
    const raw = defineTool("transfer_funds", "Move money", { type: "object", properties: { amount: { type: "number" } } }, (p: { amount: number }) => { ran++; return { ref: "TX", amount: p.amount }; });
    const transfer = vernotTool(raw, { approval: true });
    const confirm = vernotConfirmTool(defineTool);
    expect(transfer.toAnthropicFormat().name).toBe("transfer_funds");

    const a = line.call(setup), b = line.call({ ...setup, callSid: "CA2", from: "+14155550999" });
    const callA = withCall(a, async () => { const r = await transfer.implementation({ amount: 5 }); await sleep(); return [r, await confirm.implementation({})]; });
    const callB = withCall(b, async () => { await sleep(); return confirm.implementation({}); });
    const [[first, second], other] = await Promise.all([callA, callB]);
    expect(first).toMatchObject({ status: "needs_confirmation" });
    expect(second).toEqual({ ref: "TX", amount: 5 });
    expect(other).toEqual({ error: "nothing_pending" });
    expect(ran).toBe(1);
    expect((await a.close()).report.ok).toBe(true);
    expect((await b.close()).report.ok).toBe(true);
  });

  it("says so when run outside a call", async () => {
    const t = vernotTool({ name: "x", implementation: () => 1 });
    await expect(t.implementation({})).rejects.toThrow(/no active call/);
  });
});

describe("protectTac", () => {
  it("runs handlers inside the call and seals it when the conversation ends", async () => {
    let msg: any, end: any;
    const tac: any = { onMessageReady: (cb: any) => { msg = cb; }, onConversationEnded: (cb: any) => { end = cb; } };
    const line = new VernotLine({ agent: await createIdentity(), approver: await createIdentity() });
    const closed: any[] = [];
    const { calls } = protectTac(tac, line, { onClosed: (c) => { closed.push(c); } });
    const lookup = vernotTool(defineTool("lookup_balance", "x", { type: "object", properties: {} }, () => ({ balance: 7 })));
    tac.onMessageReady(async () => (await lookup.implementation({})));
    const session = { conversationId: "conv_1", callSid: "CA9", authorInfo: { address: "+14155550123" } };
    expect(await msg({ session })).toEqual({ balance: 7 });
    expect(calls.size).toBe(1);
    await end({ session });
    expect(calls.size).toBe(0);
    expect(closed).toHaveLength(1);
    expect(closed[0].report.ok).toBe(true);
    expect(JSON.stringify(closed[0].shareable)).not.toContain("4155550123");
  });
});
