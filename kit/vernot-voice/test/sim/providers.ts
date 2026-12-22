// SPDX-License-Identifier: Apache-2.0
// Simulated provider side for the voice kits: payload generators, a fake network and a counting stamper.
// Nothing here opens a socket or holds a real key.
import { createHmac } from "node:crypto";
import { Stamper } from "@vernotprotocol/sdk";

/** Payload generators in the shapes each provider documents (see the adapter headers). */
export const vapi = {
  toolCalls: (callId: string, calls: { id: string; name: string; args: unknown }[], number = "+14155550123") =>
    ({ message: { type: "tool-calls", call: { id: callId, customer: { number } }, toolCallList: calls.map((c) => ({ id: c.id, function: { name: c.name, arguments: c.args } })) } }),
  endOfCall: (callId: string, turns: [string, string][] = [], extra: Record<string, unknown> = {}) =>
    ({ message: { type: "end-of-call-report", call: { id: callId }, artifact: { messages: turns.map(([role, message], i) => ({ role, message, time: 1000 * (i + 1) })), ...extra } } }),
};
export const retell = {
  fn: (callId: string, name: string, args: unknown) => JSON.stringify({ name, args, call: { call_id: callId, from_number: "+14155550123" } }),
  ended: (callId: string, turns: [string, string][] = [], extra: Record<string, unknown> = {}) =>
    JSON.stringify({ event: "call_ended", call: { call_id: callId, start_timestamp: 5000, transcript_object: turns.map(([role, content]) => ({ role, content })), ...extra } }),
};
export const elevenlabs = {
  postCall: (id: string, turns: [string, string][] = [], data: Record<string, unknown> = {}) =>
    JSON.stringify({ type: "post_call_transcription", data: { conversation_id: id, metadata: { start_time_unix_secs: 100 }, transcript: turns.map(([role, message], i) => ({ role, message, time_in_call_secs: i })), ...data } }),
};
export const deepgram = {
  text: (role: "user" | "assistant", content: string) => ({ type: "ConversationText", role, content }),
  call: (id: string, name: string, args: unknown) => ({ type: "FunctionCallRequest", functions: [{ id, name, arguments: JSON.stringify(args), client_side: true }] }),
};

/** HMAC webhook signature of the kind Retell and ElevenLabs send (the kit checks it through your `verify`). */
export const sign = (secret: string, raw: string) => createHmac("sha256", secret).update(raw).digest("hex");
export const hmacVerify = (secret: string) => (raw: string, sig?: string) => typeof sig === "string" && sig === sign(secret, raw);

export interface Hit { url: string; headers: Record<string, string>; redirect: string }
export type Route = (u: URL) => Response;

/**
 * A fake network for `fetch`: routes by host, logs every request with its headers, and follows redirects when asked
 * ("follow"), the way undici does: custom headers travel, `authorization` is dropped when the origin changes.
 */
export function fakeNet(routes: Record<string, Route>) {
  const hits: Hit[] = [];
  const f = (async (input: string | URL, init: RequestInit = {}) => {
    let u = new URL(String(input));
    let headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    for (let hop = 0; hop < 10; hop++) {
      hits.push({ url: u.href, headers: { ...headers }, redirect: String(init.redirect ?? "follow") });
      const r = routes[u.hostname]?.(u) ?? new Response("no route", { status: 502 });
      if (r.status < 300 || r.status > 399 || init.redirect === "manual") return r;
      const next = new URL(r.headers.get("location")!, u);
      if (next.origin !== u.origin) delete headers["authorization"];
      u = next;
    }
    throw new Error("too many redirects");
  }) as unknown as typeof fetch;
  return { fetch: f, hits };
}

export const ok = (body: BodyInit = "audio") => new Response(body);
export const redirect = (to: string, status = 302) => new Response(null, { status, headers: { location: to } });

/** A body of `n` bytes streamed in 64 KiB chunks without ever holding it whole. */
export function bigBody(n: number, chunk = 65536): Response {
  let sent = 0;
  const buf = new Uint8Array(chunk).fill(7);
  return new Response(new ReadableStream<Uint8Array>({ pull(c) { if (sent >= n) return c.close(); const k = Math.min(chunk, n - sent); c.enqueue(k === chunk ? buf : buf.subarray(0, k)); sent += k; } }));
}

/** A real Stamper whose network is a counter: every stamp the kit asks for is one billable request. */
export function countingStamper(signerPublicKey: Uint8Array) {
  const state = { requests: 0 };
  const f = (async () => { state.requests++; return new Response("{}", { status: 503 }); }) as unknown as typeof fetch;
  const stamper = new Stamper({ apiUrl: "https://stamp.test", apiKey: "test-key", fetch: f, signerPublicKey, mode: "background", baseDelayMs: 3_600_000 });
  return { stamper, state };
}

/** Run `fn` while sampling heap use; returns the peak growth in bytes over the start. */
export async function peakHeap<T>(fn: () => Promise<T>): Promise<{ value: T; peak: number }> {
  (globalThis as any).gc?.();
  const base = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;
  let peak = 0;
  const t = setInterval(() => { const m = process.memoryUsage(); peak = Math.max(peak, m.heapUsed + m.arrayBuffers - base); }, 5);
  try { return { value: await fn(), peak }; } finally { clearInterval(t); }
}
