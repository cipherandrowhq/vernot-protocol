// SPDX-License-Identifier: Apache-2.0
import { verifyTrail, type KeyRecord, type TrailRecord, type TrailReport, type VerifyTrailOptions } from "@vernotprotocol/sdk";
import { draftHash, diffHash, sha256, messageIdOf, plainTextOf, recipientsHash, recipientsOf, type Draft } from "./message";

export interface VerifyEmailOptions {
  /** key_ids allowed to approve. Their public records go in `peers`. */
  approvers: string[];
  /** Check the stamps too (see `VerifyTrailOptions.receipts`). */
  receipts?: VerifyTrailOptions["receipts"];
  /** Material you hold. Each one given is re-hashed and compared with what was signed. */
  draft?: Draft;
  final?: Draft;
  /** The exact bytes that were handed to Gmail or the SMTP server. */
  sent?: string | Uint8Array;
  to?: string[];
  /** Default "email". The channel the trail was started with. */
  channel?: string;
}

export interface EmailFindings {
  drafted: boolean;
  approved: boolean;
  denied: boolean;
  edited: boolean | null;
  sent: boolean;
  /** The send call has a result (the provider answered). False after a crash or a thrown error. */
  sendAnswered: boolean;
  messageId: string | null;
  approver: string | null;
  /** Hashes the checks compared; absent when the trail was shared without values. */
  draft_sha256?: string; final_sha256?: string; diff_sha256?: string; rfc5322_sha256?: string;
  /** What could not be checked and why, in words. Not a failure. */
  notChecked: string[];
}

export interface EmailReport { ok: boolean; problems: string[]; findings: EmailFindings; trail: TrailReport }

type Args = Record<string, any>;

/**
 * Checks an email trail: the chain, signatures, stamps and the person's signed approval (via verifyTrail), then the
 * links between the steps: the approved final is what was sent, the diff hash matches, and, if you hold the
 * materials, that the bytes you hold are the bytes that were signed. A send with no approved review before it is a problem.
 */
export async function verifyEmail(records: TrailRecord[], peers: KeyRecord[], o: VerifyEmailOptions): Promise<EmailReport> {
  const trail = await verifyTrail(records, peers, { requireSealed: true, approvals: { approvers: o.approvers, require: [`${o.channel ?? "email"}.review`] }, ...(o.receipts ? { receipts: o.receipts } : {}) });
  const problems = [...trail.problems];
  const notChecked: string[] = [];
  const f: EmailFindings = { drafted: false, approved: false, denied: false, edited: null, sent: false, sendAnswered: false, messageId: null, approver: null, notChecked };
  const sorted = [...records].sort((a, b) => a.seq - b.seq);
  const steps: { seq: number; kind: string; args: Args; out?: Args }[] = [];
  let hidden = false;
  for (const r of sorted) {
    if (r.kind === "tool_call") {
      const a = r.values?.arguments as Args | undefined;
      if (!a) { hidden = true; continue; }
      steps.push({ seq: r.seq, kind: String(a.step), args: a });
    } else if (r.kind === "tool_result") {
      const last = [...steps].reverse().find((s) => !s.out);
      if (last && r.values?.output) last.out = r.values.output as Args;
    }
  }
  if (hidden) notChecked.push("The records carry no values (a shared copy), so the links between steps and the hashes could not be compared. Only the chain, signatures, stamps and approval were checked.");
  // The last review is the one that governs a send; the draft it answers is the last draft before it.
  const review = [...steps].reverse().find((s) => s.kind === "review");
  const draft = [...steps].reverse().find((s) => s.kind === "draft" && (!review || s.seq < review.seq)) ?? steps.find((s) => s.kind === "draft");
  const sends = steps.filter((s) => s.kind === "send");
  f.drafted = !!draft;
  const ap = [...trail.approvals].reverse().find((a) => a.verified);
  f.approved = !!ap && ap.decision === "approved";
  f.denied = trail.approvals.some((a) => a.decision === "denied");
  f.approver = ap?.approver ?? null;
  if (!hidden) {
    if (!draft) problems.push("no draft record");
    if (!review) problems.push("no review record: no person approved this email");
    if (draft && review && draft.args.draft_sha256 !== review.args.draft_sha256) problems.push("the reviewed draft is not the draft the AI wrote");
    if (review) { f.edited = !!review.args.edited; f.draft_sha256 = review.args.draft_sha256; f.final_sha256 = review.args.final_sha256; f.diff_sha256 = review.args.diff_sha256; }
    if (review && !f.approved) problems.push("the review was not approved by a verified approval");
    if (f.approved && ap!.approver === trail.signer) problems.push("the agent approved its own email");
    if (!sends.length) notChecked.push("No send record: the email was drafted and reviewed but this trail does not show it was sent.");
    for (const s of sends) {
      f.sent = true;
      f.messageId = s.args.message_id ?? null;
      f.rfc5322_sha256 = s.args.rfc5322_sha256;
      f.sendAnswered = !!s.out && !s.out.error;
      if (!review || !f.approved || s.seq < review.seq) problems.push("sent without a prior approved review");
      else if (s.args.final_sha256 !== review.args.final_sha256) problems.push("sent content is not the approved final");
    }
    if (o.draft && review && draftHash(o.draft) !== review.args.draft_sha256) problems.push("the draft you hold is not the one that was signed");
    if (o.final && review) {
      if (draftHash(o.final) !== review.args.final_sha256) problems.push("the final you hold is not the one that was approved");
      if (o.draft && diffHash(o.draft, o.final) !== review.args.diff_sha256) problems.push("the diff hash does not match the draft and final you hold");
    }
    if (o.to) for (const s of sends) if (s.args.to_sha256 && recipientsHash(o.to) !== s.args.to_sha256) problems.push("the recipient list you hold is not the one that was signed");
    if (o.sent !== undefined) {
      const s = sends[sends.length - 1];
      if (!s) problems.push("you gave sent bytes but the trail has no send record");
      else {
        if (sha256(typeof o.sent === "string" ? Buffer.from(o.sent, "utf8") : o.sent) !== s.args.rfc5322_sha256) problems.push("the message you hold is not the bytes that were signed as sent");
        if ((o.channel ?? "email") === "email" && s.args.to_sha256 && recipientsHash(recipientsOf(o.sent)) !== s.args.to_sha256) problems.push("the recipients in the message you hold are not the recipients that were signed");
        if (messageIdOf(o.sent) !== (s.args.message_id ?? null)) problems.push("the Message-ID of the message you hold differs from the signed one");
        if (o.final) {
          const t = plainTextOf(o.sent);
          if (t === null) notChecked.push("The sent message is not single-part text/plain in UTF-8, so its body was not compared with the approved final.");
          else if (t.replace(/\r\n/g, "\n") !== o.final.text.replace(/\r\n/g, "\n")) problems.push("the body of the sent message differs from the approved final");
        }
      }
    }
  }
  return { ok: problems.length === 0, problems, findings: f, trail };
}
