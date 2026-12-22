// SPDX-License-Identifier: Apache-2.0
// Slack and Teams: the same draft, approval, send chain as email, with the exact JSON payload as the signed "sent" bytes.
import { EmailTrail, type EmailTrailOptions, type ProviderResult } from "./trail";
import { verifyEmail, type VerifyEmailOptions, type EmailReport } from "./verify";
import type { Draft } from "./message";
import type { KeyRecord, TrailRecord } from "@vernotprotocol/sdk";

export type ChatChannel = "slack" | "teams";

/** A chat message is its text; `subject` is unused. */
export const chatDraft = (text: string): Draft => ({ subject: "", text });

/** Starts the same trail as email, named `slack.*` or `teams.*`. */
export function chatTrail(channel: ChatChannel, o: Omit<EmailTrailOptions, "channel">): EmailTrail {
  return EmailTrail.start({ ...o, channel });
}

/** The exact payload to send, as a string: sign this and send this. Fixed key order. */
export function chatPayload(final: Draft, target: { channel: string; threadTs?: string }): string {
  return JSON.stringify({ channel: target.channel, text: final.text, ...(target.threadTs ? { thread_ts: target.threadTs } : {}) });
}

/** The part of Slack's WebClient (`@slack/web-api`) this uses. */
export interface SlackLike { chat: { postMessage(p: { channel: string; text: string; thread_ts?: string }): Promise<{ ok?: boolean; ts?: string; channel?: string; error?: string }> } }

/** Posts the signed payload with `chat.postMessage`. Keeps Slack's `ts` and channel id. An `ok: false` answer is thrown, so it is signed as a failure. */
export function slackSender(slack: SlackLike, payload: string): () => Promise<ProviderResult> {
  return async () => {
    const p = JSON.parse(payload) as { channel: string; text: string; thread_ts?: string };
    const r = await slack.chat.postMessage(p);
    if (r.ok === false) throw new Error(`slack: ${r.error ?? "not ok"}`);
    return { provider: "slack", id: r.ts, detail: { channel: r.channel ?? p.channel } };
  };
}

/** The part of a Microsoft Graph client this uses: it posts `body` to a chat or channel messages path and returns the message. */
export interface TeamsLike { post(path: string, body: unknown): Promise<{ id?: string; createdDateTime?: string }> }

/**
 * Posts the signed payload to Teams through Microsoft Graph (`/chats/{id}/messages` or `/teams/{t}/channels/{c}/messages`).
 * The payload's `channel` is the Graph path; its text is sent as a plain-text body.
 */
export function teamsSender(teams: TeamsLike, payload: string): () => Promise<ProviderResult> {
  return async () => {
    const p = JSON.parse(payload) as { channel: string; text: string };
    const r = await teams.post(p.channel, { body: { contentType: "text", content: p.text } });
    return { provider: "teams", id: r.id, detail: { created: r.createdDateTime ?? null } };
  };
}

/** `verifyEmail` for a chat trail. Also compares the signed payload's text with the approved final. */
export async function verifyChat(channel: ChatChannel, records: TrailRecord[], peers: KeyRecord[], o: Omit<VerifyEmailOptions, "channel">): Promise<EmailReport> {
  const r = await verifyEmail(records, peers, { ...o, channel });
  if (o.sent !== undefined && o.final) {
    try {
      const text = (JSON.parse(typeof o.sent === "string" ? o.sent : Buffer.from(o.sent).toString("utf8")) as { text?: unknown }).text;
      if (text !== o.final.text) { r.problems.push("the text of the sent message differs from the approved final"); r.ok = false; }
    } catch { r.findings.notChecked.push("The sent payload is not JSON, so its text was not compared with the approved final."); }
  }
  return r;
}
