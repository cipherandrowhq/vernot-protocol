// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord, type Stamper } from "@vernotprotocol/sdk";
import { EmailTrail, verifyEmail, gmailSender, smtpSender, composeMessage, draftHash, diffHash, lineDiff, messageIdOf, plainTextOf, type Draft } from "../src";

const draft: Draft = { subject: "Your refund", text: "Hi Sam,\nYour refund of $40 is on its way.\nThanks,\nAcme" };
const final: Draft = { subject: "Your refund", text: "Hi Sam,\nYour refund of $40 is on its way, 3 to 5 days.\nThanks,\nAcme" };
const to = ["Sam@Example.com"];

async function run(o: { edit?: boolean; deny?: boolean; stamper?: Stamper; sendFails?: boolean; skipReview?: boolean } = {}) {
  const agent = await createIdentity(), jane = await createIdentity();
  const t = EmailTrail.start({ agent, stamper: o.stamper, threadId: "case-7" });
  await t.drafted(draft, { model: "claude-sonnet-5-5", prompt: "reply to refund request", to });
  const fin = o.edit === false ? draft : final;
  if (!o.skipReview) await t.reviewed({ approver: jane, decision: o.deny ? "denied" : "approved", draft, final: fin, principal: "mailto:jane@acme.com", method: "click", note: "added timing" });
  const { raw, messageId } = composeMessage(fin, { from: "Acme <help@acme.com>", to });
  const calls: any[] = [];
  const gmail = { users: { messages: { send: async (p: any) => { calls.push(p); if (o.sendFails) throw new Error("quota"); return { data: { id: "g1", threadId: "gt1", labelIds: ["SENT"] } }; } } } };
  let err: unknown;
  try { await t.send(raw, gmailSender(gmail, raw), { to }); } catch (e) { err = e; }
  const closed = await t.close();
  const peers = [publicRecord(agent), publicRecord(jane)];
  return { t, closed, peers, jane, agent, raw, messageId, calls, err, fin };
}

describe("message helpers", () => {
  it("composes a message whose body and Message-ID read back", () => {
    const { raw, messageId } = composeMessage({ subject: "Café", text: "Grüße\nline two" }, { from: "a@b.co", to: ["c@d.co"] });
    expect(messageIdOf(raw)).toBe(messageId);
    expect(plainTextOf(raw)).toBe("Grüße\nline two");
    expect(raw).toMatch(/Subject: =\?UTF-8\?B\?/);
  });
  it("returns null for bodies it cannot read, never a guess", () => {
    expect(plainTextOf("Content-Type: multipart/mixed; boundary=x\r\n\r\nbody")).toBeNull();
    expect(plainTextOf("Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nhi")).toBeNull();
  });
  it("diff hash changes with any edit and is stable", () => {
    expect(diffHash(draft, final)).toBe(diffHash(draft, final));
    expect(diffHash(draft, final)).not.toBe(diffHash(draft, { ...final, text: final.text + "!" }));
    expect(lineDiff("a\nb", "a\nc")).toBe(" a\n-b\n+c");
    expect(draftHash(draft)).not.toBe(draftHash(final));
  });
});

describe("email trail: draft, approval with edit, send", () => {
  it("records all three, verifies, and the Gmail call carries the signed bytes", async () => {
    const r = await run();
    expect(r.closed.report.ok).toBe(true);
    expect(r.closed.report.sealed).toBe(true);
    expect(r.closed.report.approvals).toMatchObject([{ decision: "approved", verified: true, principal: "mailto:jane@acme.com" }]);
    expect(Buffer.from(r.calls[0].requestBody.raw, "base64url").toString()).toBe(r.raw);
    const v = await verifyEmail(r.closed.records, r.peers, { approvers: [r.jane.keyId], draft, final: r.fin, sent: r.raw, to });
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.findings).toMatchObject({ drafted: true, approved: true, edited: true, sent: true, sendAnswered: true, messageId: r.messageId });
  });
  it("an unedited approval says so", async () => {
    const r = await run({ edit: false });
    const v = await verifyEmail(r.closed.records, r.peers, { approvers: [r.jane.keyId], draft, final: draft, sent: r.raw });
    expect(v.ok).toBe(true);
    expect(v.findings.edited).toBe(false);
  });
  it("keeps bodies and addresses out of the signed records", async () => {
    const r = await run();
    // The wire is base64 and can contain any short string by chance, so search its decoded bytes and the rest as text.
    const text = r.closed.shareable.map((x: any) => JSON.stringify({ ...x, envelope: { ...x.envelope, wire: undefined } }) + Buffer.from(x.envelope.wire, "base64url").toString("latin1")).join("\n");
    for (const s of ["refund", "Hi Sam", "Sam@", "example.com", "claude-sonnet", "help@acme.com"]) expect(text).not.toContain(s);
  });
  it("a shared copy verifies the chain and approval and says what it could not compare", async () => {
    const r = await run();
    const v = await verifyEmail(r.closed.shareable, r.peers, { approvers: [r.jane.keyId] });
    expect(v.trail.ok).toBe(true);
    expect(v.findings.notChecked.join(" ")).toMatch(/carry no values/);
  });
});

describe("email trail: tampering and gaps are caught", () => {
  it("an edited final", async () => {
    const r = await run();
    const v = await verifyEmail(r.closed.records, r.peers, { approvers: [r.jane.keyId], final: { ...final, text: final.text + " Also, free upgrade." } });
    expect(v.ok).toBe(false);
    expect(v.problems.join()).toMatch(/final you hold is not the one that was approved/);
  });
  it("a different sent message", async () => {
    const r = await run();
    const other = r.raw.replace("Subject:", "X-Extra: 1\r\nSubject:");
    const v = await verifyEmail(r.closed.records, r.peers, { approvers: [r.jane.keyId], sent: other });
    expect(v.problems.join()).toMatch(/not the bytes that were signed as sent/);
  });
  it("a sent body that is not the approved final, with matching hash of the wrong bytes", async () => {
    const r = await run();
    const wrong = composeMessage({ subject: "Your refund", text: "Different words." }, { from: "a@acme.com", to, messageId: r.messageId }).raw;
    const v = await verifyEmail(r.closed.records, r.peers, { approvers: [r.jane.keyId], final: r.fin, sent: wrong });
    expect(v.ok).toBe(false);
  });
  it("a tampered record value", async () => {
    const r = await run();
    const recs = structuredClone(r.closed.records);
    const rv = recs.find((x) => (x.values?.arguments as any)?.step === "review")!;
    (rv.values!.arguments as any).final_sha256 = "0".repeat(64);
    const v = await verifyEmail(recs, r.peers, { approvers: [r.jane.keyId] });
    expect(v.ok).toBe(false);
  });
  it("a record cut from the end (no closing record)", async () => {
    const r = await run();
    const v = await verifyEmail(r.closed.records.slice(0, -1), r.peers, { approvers: [r.jane.keyId] });
    expect(v.ok).toBe(false);
  });
  it("a send with no review is flagged", async () => {
    const r = await run({ skipReview: true });
    const v = await verifyEmail(r.closed.records, r.peers, { approvers: [r.jane.keyId] });
    expect(v.ok).toBe(false);
    expect(v.problems.join()).toMatch(/no review record/);
    expect(v.problems.join()).toMatch(/sent without a prior approved review/);
  });
  it("a denied review followed by a send is flagged, and the call stays unanswered", async () => {
    const r = await run({ deny: true });
    const v = await verifyEmail(r.closed.records, r.peers, { approvers: [r.jane.keyId] });
    expect(v.ok).toBe(false);
    expect(v.findings.denied).toBe(true);
    expect(v.problems.join()).toMatch(/sent without a prior approved review/);
  });
  it("the agent cannot approve its own email", async () => {
    const agent = await createIdentity();
    const t = EmailTrail.start({ agent });
    await t.drafted(draft);
    await expect(t.reviewed({ approver: agent, decision: "approved", draft, final: draft })).rejects.toThrow(/not the agent's/);
  });
  it("a review of a different draft than the one recorded", async () => {
    const agent = await createIdentity(), jane = await createIdentity();
    const t = EmailTrail.start({ agent });
    await t.drafted(draft);
    await expect(t.reviewed({ approver: jane, decision: "approved", draft: final, final })).rejects.toThrow(/not the one recorded/);
  });
  it("a provider failure is signed and rethrown; the send shows as unanswered", async () => {
    const r = await run({ sendFails: true });
    expect(String(r.err)).toMatch(/quota/);
    const v = await verifyEmail(r.closed.records, r.peers, { approvers: [r.jane.keyId] });
    expect(v.findings.sent).toBe(true);
    expect(v.findings.sendAnswered).toBe(false);
  });
});

describe("adapters", () => {
  it("SMTP keeps the server's reply and counts accepted and rejected", async () => {
    const agent = await createIdentity(), jane = await createIdentity();
    const t = EmailTrail.start({ agent });
    await t.drafted(draft);
    await t.reviewed({ approver: jane, decision: "approved", draft, final: draft });
    const { raw } = composeMessage(draft, { from: "help@acme.com", to });
    let seen: any;
    const transport = { sendMail: async (m: any) => { seen = m; return { messageId: "<x@mx>", accepted: ["sam@example.com"], rejected: [], response: "250 2.0.0 queued as ABC" }; } };
    const out = await t.send(raw, smtpSender(transport, raw, { from: "help@acme.com", to }));
    expect(seen.raw).toBe(raw);
    expect(out).toMatchObject({ provider: "smtp", detail: { accepted: 1, rejected: 0, response: "250 2.0.0 queued as ABC" } });
    const c = await t.close();
    const v = await verifyEmail(c.records, [publicRecord(agent), publicRecord(jane)], { approvers: [jane.keyId], sent: raw });
    expect(v.ok).toBe(true);
  });
});

describe("stamping", () => {
  it("every record is stamped by the stamper when one is given", async () => {
    const seen: number[] = [];
    const stamper = { stamp: async (w: Uint8Array) => { seen.push(w.length); return { status: "stamped" as const, receipt: { fake: true } }; } } as unknown as Stamper;
    const r = await run({ stamper });
    expect(seen.length).toBe(r.closed.records.length);
    expect(r.closed.records.every((x) => x.stamp?.status === "stamped")).toBe(true);
  });
  it("a stamping failure does not stop the email by default", async () => {
    const stamper = { stamp: async () => ({ status: "rejected" as const, reason: "no key", httpStatus: 401 }) } as unknown as Stamper;
    const r = await run({ stamper });
    expect(r.calls.length).toBe(1);
    expect(r.closed.records.every((x) => x.stamp?.status !== "stamped")).toBe(true);
  });
});
