// SPDX-License-Identifier: Apache-2.0
// Fake Intercom / Zendesk / Help Scout style webhooks, HMAC-signed. The signing schemes are illustrative.
import type { ChatEvent } from "../../src";

const te = new TextEncoder();
export async function hmacHex(secret: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", te.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, te.encode(data)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export type Req = { raw: string; headers: Record<string, string | undefined> };
export type Vendor = "intercom" | "zendesk" | "helpscout";

export interface Msg { conversationId: string; role: string; text: string; id: string; closed?: boolean }

/** A signed delivery. `ts` is seconds since epoch as the vendor would send it. */
export async function deliver(vendor: Vendor, secret: string, msgs: Msg[], ts = Math.floor(Date.now() / 1000)): Promise<Req> {
  const body =
    vendor === "intercom" ? { topic: "conversation.user.replied", data: { items: msgs.map((m) => ({ conversation_id: m.conversationId, author: { type: m.role === "customer" ? "user" : m.role === "human_agent" ? "admin" : m.role }, body: m.text, id: m.id, closed: m.closed })) } }
    : vendor === "zendesk" ? { events: msgs.map((m) => ({ ticket_id: m.conversationId, comment: { author: m.role === "customer" ? "end-user" : m.role === "human_agent" ? "agent" : m.role, plain_body: m.text, id: m.id }, status: m.closed ? "solved" : "open" })) }
    : { conversation: msgs.map((m) => ({ id: m.conversationId, thread: { type: m.role === "customer" ? "customer" : m.role === "human_agent" ? "message" : m.role, text: m.text, id: m.id }, status: m.closed ? "closed" : "active" })) };
  const raw = JSON.stringify(body);
  const sig = await hmacHex(secret, `${ts}.${raw}`);
  const h = vendor === "intercom" ? { "x-hub-signature-256": `sha256=${sig}`, "x-ts": String(ts) }
    : vendor === "zendesk" ? { "x-zendesk-webhook-signature": sig, "x-zendesk-webhook-signature-timestamp": String(ts), "x-ts": String(ts) }
    : { "x-helpscout-signature": sig, "x-ts": String(ts) };
  return { raw, headers: h };
}

const ROLE: Record<string, ChatEvent["role"]> = { user: "customer", "end-user": "customer", customer: "customer", admin: "human_agent", agent: "human_agent", message: "human_agent" };
/** What a user's `parse` does: check the HMAC and the timestamp, then map the vendor shape to ChatEvent. Role strings are passed through as the vendor sent them. */
export function simParse(vendor: Vendor, secret: string, toleranceSec = 300) {
  return async (body: unknown, headers: Record<string, string | undefined>): Promise<ChatEvent[] | undefined> => {
    const raw = body as string;
    const sig = (headers["x-hub-signature-256"]?.replace("sha256=", "") ?? headers["x-zendesk-webhook-signature"] ?? headers["x-helpscout-signature"]);
    const ts = Number(headers["x-ts"]);
    if (!sig || !Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > toleranceSec) return undefined;
    const want = await hmacHex(secret, `${ts}.${raw}`);
    if (want.length !== sig.length) return undefined;
    let d = 0; for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ sig.charCodeAt(i);
    if (d !== 0) return undefined;
    const j = JSON.parse(raw);
    if (vendor === "intercom") return j.data.items.map((i: any) => ({ conversationId: i.conversation_id, role: ROLE[i.author.type] ?? i.author.type, text: i.body, id: i.id, closed: i.closed }));
    if (vendor === "zendesk") return j.events.map((e: any) => ({ conversationId: e.ticket_id, role: ROLE[e.comment.author] ?? e.comment.author, text: e.comment.plain_body, id: e.comment.id, closed: e.status === "solved" }));
    return j.conversation.map((c: any) => ({ conversationId: c.id, role: ROLE[c.thread.type] ?? c.thread.type, text: c.thread.text, id: c.thread.id, closed: c.status === "closed" }));
  };
}

/** A replayed support conversation: customer and agent turns. */
export const SCRIPT: Msg[] = [
  { conversationId: "T-1", role: "customer", text: "Hi, where is my order 88213?", id: "m1" },
  { conversationId: "T-1", role: "human_agent", text: "Let me check that for you.", id: "m2" },
  { conversationId: "T-1", role: "customer", text: "yes", id: "m3" },
  { conversationId: "T-1", role: "customer", text: "my code is 482913", id: "m4" },
  { conversationId: "T-1", role: "human_agent", text: "Thanks, all done.", id: "m5", closed: true },
];
