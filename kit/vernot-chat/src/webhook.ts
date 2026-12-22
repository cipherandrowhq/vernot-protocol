// SPDX-License-Identifier: Apache-2.0
import { ChatRecorder, type ChatOptions } from "./chat";
import type { TrailRecord } from "@vernotprotocol/sdk";

/** A message from a help desk or chat platform, in the one shape the kit signs. */
export interface ChatEvent {
  conversationId: string;
  /** "customer", "human_agent" or "system"; "bot" messages come from your own agent and are signed by its model loop, not here. */
  role: "customer" | "human_agent" | "system" | "bot";
  text: string;
  /** The platform's message id: a repeat delivery of the same id is ignored. */
  id?: string;
  /** The platform's time for the message (ISO). */
  ts?: string;
  /** The conversation is over: seal it. */
  closed?: boolean;
}

/** Where a conversation's records live between webhooks (a database, a file). */
export interface ConversationStore {
  load(conversationId: string): Promise<TrailRecord[] | undefined> | TrailRecord[] | undefined;
  append(conversationId: string, rec: TrailRecord): Promise<void> | void;
}

export class MemoryConversationStore implements ConversationStore {
  private m = new Map<string, TrailRecord[]>();
  load(id: string) { return this.m.get(id); }
  append(id: string, rec: TrailRecord) { const l = this.m.get(id) ?? []; l.push(rec); this.m.set(id, l); }
}

export interface WebhookOptions extends Omit<ChatOptions, "conversationId" | "onRecord"> {
  store: ConversationStore;
  /** Turns the platform's request into events, or throws. Check the platform's signature here (see verifyHmacSignature): return nothing to reject. Required: payload shapes are the platform's, not ours. */
  parse: (body: unknown, headers: Record<string, string | undefined>) => ChatEvent[] | undefined | Promise<ChatEvent[] | undefined>;
  /** Called with each ended conversation, sealed and checked. */
  onClosed?: (conversationId: string, records: TrailRecord[], ok: boolean) => void | Promise<void>;
  /** Most events in one request. Default 1000. */
  maxEvents?: number;
}

const ROLES = new Set(["customer", "human_agent", "system", "bot"]);

/** True when the saved records already hold a message with this platform id. Needs the stored records to keep their values (a store that keeps redacted copies falls back to this process's memory). */
function holdsMessage(saved: TrailRecord[] | undefined, id: string): boolean {
  return !!saved?.some((r) => r.kind === "agent_output" && (r.values as { output?: { message_id?: unknown } } | undefined)?.output?.message_id === id);
}

/**
 * A handler for help desk webhooks (Intercom, Zendesk and the like): one signed trail per conversation, kept in your store,
 * continued on each event. Events for one conversation are handled one at a time inside this process; across several
 * processes use a lock or queue per conversation, because two writers fork its chain.
 * A message id already in the store is not signed again, so a retried delivery (even to a restarted process) adds nothing.
 * A request is checked whole before anything is signed: an unknown role or an oversized message refuses all of it.
 *
 *   const hook = chatWebhook({ agent, model, store, parse });
 *   app.post("/hooks/chat", async (req, res) => { const r = await hook(req.body, req.headers); res.status(r.status).json(r.body); });
 */
export function chatWebhook(o: WebhookOptions) {
  const seen = new Map<string, Set<string>>();
  const locks = new Map<string, Promise<unknown>>();
  const lim = { maxMessageBytes: 256 << 10, ...(o.limits ?? {}) }.maxMessageBytes;
  const exclusive = <T>(id: string, f: () => Promise<T>): Promise<T> => {
    const run = (locks.get(id) ?? Promise.resolve()).catch(() => {}).then(f);
    locks.set(id, run);
    run.finally(() => { if (locks.get(id) === run) locks.delete(id); }).catch(() => {});
    return run;
  };
  return async function handle(body: unknown, headers: Record<string, string | undefined> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    let events: ChatEvent[] | undefined;
    try { events = await o.parse(body, headers); } catch { return { status: 400, body: { error: "unreadable" } }; }
    if (!events) return { status: 401, body: { error: "rejected" } };
    if (!Array.isArray(events)) return { status: 400, body: { error: "unreadable" } };
    if (events.length > (o.maxEvents ?? 1000)) return { status: 413, body: { error: "too_many_events" } };
    const te = new TextEncoder();
    for (const e of events) {
      if (!e || typeof e !== "object" || typeof e.conversationId !== "string" || !e.conversationId || e.conversationId.length > 512 || typeof e.text !== "string" || !ROLES.has(e.role) || (e.id !== undefined && (typeof e.id !== "string" || e.id.length > 512)) || (e.ts !== undefined && typeof e.ts !== "string")) {
        return { status: 400, body: { error: "invalid_event" } };
      }
      if (e.role !== "bot" && (e.text.length * 3 > lim ? te.encode(e.text).length : e.text.length) > lim) return { status: 413, body: { error: "message_too_large" } };
    }
    let signed = 0;
    for (const e of events) {
      if (e.role === "bot") continue;
      signed += await exclusive(e.conversationId, async () => {
        const ids = seen.get(e.conversationId) ?? new Set<string>();
        seen.set(e.conversationId, ids);
        if (e.id && ids.has(e.id)) return 0;
        const opts: ChatOptions = { ...o, conversationId: e.conversationId, onRecord: (r) => o.store.append(e.conversationId, r) };
        const saved = await o.store.load(e.conversationId);
        if (saved?.some((r) => r.kind === "task_result")) return 0; // already sealed
        if (e.id && holdsMessage(saved, e.id)) { ids.add(e.id); return 0; }
        const chat = saved?.length ? await ChatRecorder.resume(opts, saved) : new ChatRecorder(opts);
        await chat.message(e.role as "customer", e.text, { id: e.id, ts: e.ts });
        if (e.id) ids.add(e.id);
        if (e.closed) {
          const { report, records } = await chat.end();
          await o.onClosed?.(e.conversationId, records, report.ok);
        } else await chat.trail.flush();
        return 1;
      });
    }
    return { status: 200, body: { signed } };
  };
}
