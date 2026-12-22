// SPDX-License-Identifier: Apache-2.0
import type { ProviderResult } from "./trail";

/** The part of the Gmail API client (googleapis `gmail_v1.Gmail`) this uses. */
export interface GmailLike {
  users: { messages: { send(p: { userId: string; requestBody: { raw: string; threadId?: string } }): Promise<{ data: { id?: string | null; threadId?: string | null; labelIds?: string[] | null } }> } };
}

/**
 * Sends raw RFC 5322 bytes with the Gmail API. Pass it to `EmailTrail.send`. Gmail may add or rewrite headers on
 * its side: the record holds the hash of the bytes handed to Gmail and the id Gmail returned, not a copy of the
 * delivered message.
 */
export function gmailSender(gmail: GmailLike, raw: string | Uint8Array, opts: { userId?: string; threadId?: string } = {}): () => Promise<ProviderResult> {
  return async () => {
    const b64 = Buffer.from(typeof raw === "string" ? Buffer.from(raw, "utf8") : raw).toString("base64url");
    const res = await gmail.users.messages.send({ userId: opts.userId ?? "me", requestBody: { raw: b64, ...(opts.threadId ? { threadId: opts.threadId } : {}) } });
    return { provider: "gmail", id: res.data.id ?? undefined, detail: { thread_id: res.data.threadId ?? null, labels: res.data.labelIds ?? [] } };
  };
}

/** The part of a nodemailer transport this uses (`sendMail` with a raw message and an envelope). */
export interface SmtpLike {
  sendMail(m: { envelope: { from: string; to: string[] }; raw: string | Uint8Array }): Promise<{ messageId?: string; accepted?: unknown[]; rejected?: unknown[]; response?: string }>;
}

/**
 * Sends raw RFC 5322 bytes over SMTP (nodemailer or anything with the same `sendMail`). The server's reply line is
 * kept. "Accepted" means the server took the message for delivery, not that it arrived.
 */
export function smtpSender(transport: SmtpLike, raw: string | Uint8Array, envelope: { from: string; to: string[] }): () => Promise<ProviderResult> {
  return async () => {
    const r = await transport.sendMail({ envelope, raw });
    return { provider: "smtp", id: r.messageId, detail: { accepted: (r.accepted ?? []).length, rejected: (r.rejected ?? []).length, response: r.response ?? null } };
  };
}
