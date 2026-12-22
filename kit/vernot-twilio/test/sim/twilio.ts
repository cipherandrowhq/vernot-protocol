// SPDX-License-Identifier: Apache-2.0
// Simulated Twilio for the red-team suite: callback forms, ConversationRelay messages and a fake network. No sockets, no keys.
import { blindStampRequest, type Stamper } from "@vernotprotocol/sdk";
import type { RecordingStatus } from "../../src";

export const SID = "CA0123456789abcdef0123456789abcdef";
export const RE = "RE0123456789abcdef0123456789abcdef";
export const ACCT = "AC_test_account";
export const setupMsg = { type: "setup" as const, callSid: SID, direction: "inbound", from: "+14155550123", to: "+14155550000" };
export const prompt = (voicePrompt: string, last = true) => ({ type: "prompt", voicePrompt, lang: "en-US", last });

export const recordingCallback = (o: Partial<RecordingStatus> = {}): RecordingStatus => ({
  CallSid: SID, RecordingSid: RE, RecordingStatus: "completed", RecordingDuration: "42",
  RecordingUrl: `https://api.twilio.com/2010-04-01/Accounts/${ACCT}/Recordings/${RE}`, ...o,
});

export interface Hit { url: string; headers: Record<string, string>; redirect: string }
/** Routes by host; logs requests; "follow" mode behaves like undici (custom headers travel, authorization drops across origins). */
export function fakeNet(routes: Record<string, (u: URL) => Response>) {
  const hits: Hit[] = [];
  const f = (async (input: string | URL, init: RequestInit = {}) => {
    let u = new URL(String(input));
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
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
export const ok = (b: BodyInit = "audio") => new Response(b);
export const redirect = (to: string, status = 302) => new Response(null, { status, headers: { location: to } });
export function bigBody(n: number, chunk = 65536): Response {
  let sent = 0; const buf = new Uint8Array(chunk).fill(7);
  return new Response(new ReadableStream<Uint8Array>({ pull(c) { if (sent >= n) return c.close(); const k = Math.min(chunk, n - sent); c.enqueue(k === chunk ? buf : buf.subarray(0, k)); sent += k; } }));
}
/** A stamper that counts every stamp the kit asks for (each is billable). */
export function countingStamper() {
  const sent: Uint8Array[] = [];
  const stamper = { stamp: async (w: Uint8Array, o: { signerPublicKey?: Uint8Array } = {}) => { sent.push(blindStampRequest(w, o.signerPublicKey!)); return { status: "stamped" as const, receipt: { n: sent.length } }; } } as unknown as Stamper;
  return { sent, stamper };
}
