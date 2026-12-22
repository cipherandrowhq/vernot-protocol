// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord, signApproval } from "@vernotprotocol/sdk";
import { chatTrail, chatDraft, chatPayload, slackSender, teamsSender, verifyChat } from "../src";

const draft = chatDraft("Deploy finished. 3 services restarted.");
const final = chatDraft("Deploy finished. 3 services restarted, no errors.");

async function run(channel: "slack" | "teams", o: { sign?: boolean; fail?: boolean } = {}) {
  const agent = await createIdentity(), jane = await createIdentity();
  const t = chatTrail(channel, { agent, threadId: "inc-9" });
  await t.drafted(draft, { model: "claude-sonnet-5-5", prompt: "summarise deploy" });
  let signed = 0;
  await t.reviewed({ approver: jane, decision: "approved", draft, final, principal: "slack:U123", method: "click",
    ...(o.sign ? { sign: async (p) => { signed++; return signApproval(jane, { ...p, method: "passkey" }); } } : {}) });
  const payload = chatPayload(final, { channel: channel === "slack" ? "C123" : "/chats/19:abc/messages", threadTs: channel === "slack" ? "170.1" : undefined });
  const posted: any[] = [];
  const sender = channel === "slack"
    ? slackSender({ chat: { postMessage: async (p) => { posted.push(p); return o.fail ? { ok: false, error: "channel_not_found" } : { ok: true, ts: "171.2", channel: "C123" }; } } }, payload)
    : teamsSender({ post: async (path, body) => { posted.push({ path, body }); return { id: "m1", createdDateTime: "2026-12-20T00:00:00Z" }; } }, payload);
  let err: unknown;
  try { await t.send(payload, sender); } catch (e) { err = e; }
  const closed = await t.close();
  return { closed, peers: [publicRecord(agent), publicRecord(jane)], jane, payload, posted, err, signed };
}

describe("Slack and Teams reuse the email chain", () => {
  for (const ch of ["slack", "teams"] as const) {
    it(`${ch}: draft, edit, approval and post verify, and the post carries the signed text`, async () => {
      const r = await run(ch);
      expect(r.closed.report.ok).toBe(true);
      const v = await verifyChat(ch, r.closed.records, r.peers, { approvers: [r.jane.keyId], draft, final, sent: r.payload });
      expect(v.problems).toEqual([]);
      expect(v.findings).toMatchObject({ approved: true, edited: true, sent: true, sendAnswered: true });
      expect(JSON.stringify(r.posted)).toContain("no errors");
    });
  }
  it("a payload edited after signing is caught", async () => {
    const r = await run("slack");
    const v = await verifyChat("slack", r.closed.records, r.peers, { approvers: [r.jane.keyId], final, sent: r.payload.replace("no errors", "all clear") });
    expect(v.ok).toBe(false);
  });
  it("Slack ok:false is signed as a failed send and rethrown", async () => {
    const r = await run("slack", { fail: true });
    expect(String(r.err)).toMatch(/channel_not_found/);
    const v = await verifyChat("slack", r.closed.records, r.peers, { approvers: [r.jane.keyId] });
    expect(v.findings.sendAnswered).toBe(false);
  });
  it("a custom approval signer (the passkey hook) is used and its method recorded", async () => {
    const r = await run("slack", { sign: true });
    expect(r.signed).toBe(1);
    expect(r.closed.report.ok).toBe(true);
    expect(r.closed.records.find((x) => x.approval)!.approval!.method).toBe("passkey");
  });
  it("a custom signer that targets another call is refused", async () => {
    const agent = await createIdentity(), jane = await createIdentity();
    const t = chatTrail("slack", { agent });
    await t.drafted(draft);
    await expect(t.reviewed({ approver: jane, decision: "approved", draft, final: draft, sign: (p) => signApproval(jane, { ...p, target: "0".repeat(64) }) })).rejects.toThrow(/approval_mismatch/);
  });
});
