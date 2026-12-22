// SPDX-License-Identifier: Apache-2.0
// Fake Gmail, a fake SMTP transport, a mock drafting agent and a scripted human approver. No network.
import { createIdentity, publicRecord, type VernotIdentity } from "@vernotprotocol/sdk";
import { EmailTrail, composeMessage, gmailSender, type Draft } from "../../src";

export class FakeGmail {
  sent: { raw: string; threadId?: string }[] = [];
  users = { messages: { send: async (p: { requestBody: { raw: string; threadId?: string } }) => { this.sent.push({ raw: Buffer.from(p.requestBody.raw, "base64url").toString("utf8"), threadId: p.requestBody.threadId }); return { data: { id: "g" + this.sent.length, threadId: "t1", labelIds: ["SENT"] } }; } } };
}
export class FakeSmtp {
  mail: { envelope: { from: string; to: string[] }; raw: string | Uint8Array }[] = [];
  sendMail = async (m: FakeSmtp["mail"][number]) => { this.mail.push(m); return { messageId: "<s@mx.example.com>", accepted: m.envelope.to, rejected: [], response: "250 ok" }; };
}

/** Drafts a reply. It is "naive on purpose": it quotes the inbound text, as a careless model might. */
export const mockAgent = (inbound: { from: string; subject: string; body: string }): Draft => ({
  subject: "Re: " + inbound.subject.replace(/[\r\n]+/g, " "),
  text: `Hello,\n\nThanks for writing.\n\n> ${inbound.body.split("\n").join("\n> ")}\n`,
});

export type Human = { id: VernotIdentity; act: "approve" | "edit" | "reject"; edit?: (d: Draft) => Draft };

export async function world(o: { human?: Human["act"]; edit?: (d: Draft) => Draft } = {}) {
  const agent = await createIdentity(), jane = await createIdentity();
  const gmail = new FakeGmail();
  const peers = [publicRecord(agent), publicRecord(jane)];
  return { agent, jane, gmail, peers, act: o.human ?? "approve", edit: o.edit };
}

/** Full flow: draft, human step, compose, send via fake Gmail, close. */
export async function flow(o: { to?: string[]; inbound?: { from: string; subject: string; body: string }; act?: Human["act"]; edit?: (d: Draft) => Draft; draft?: Draft } = {}) {
  const w = await world({ human: o.act, edit: o.edit });
  const to = o.to ?? ["sam@example.com"];
  const draft = o.draft ?? mockAgent(o.inbound ?? { from: "sam@example.com", subject: "Refund", body: "Where is my refund?" });
  const t = EmailTrail.start({ agent: w.agent, threadId: "case-1" });
  await t.drafted(draft, { model: "mock", prompt: "reply", to });
  const final = w.act === "edit" ? (w.edit ?? ((d: Draft) => ({ ...d, text: d.text + "\nEdited." })))(draft) : draft;
  await t.reviewed({ approver: w.jane, decision: w.act === "reject" ? "denied" : "approved", draft, final, principal: "mailto:jane@example.com", method: "click" });
  const { raw } = composeMessage(final, { from: "Help <help@example.com>", to });
  await t.send(raw, gmailSender(w.gmail, raw), { to });
  const closed = await t.close();
  return { ...w, t, draft, final, raw, to, closed };
}
