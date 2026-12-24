// SPDX-License-Identifier: Apache-2.0
import { Trail, publicRecord, type StampMode, type Stamper, type TrailRecord, type VernotIdentity } from "@vernotprotocol/sdk";

export interface SignOptions {
  /** The key that signs. Keep it on your server. */
  identity: VernotIdentity;
  /** Called with each signed record: save it, it is the proof. If saving fails, the request fails. */
  onRecord: (rec: TrailRecord) => void | Promise<void>;
  /** Adds a VERNOT Cloud receipt to each record. */
  stamper?: Stamper;
  /** "required" refuses the request when a record could not be stamped. Default "best_effort". */
  stamp?: StampMode;
  /** Largest request body, in bytes. Default 1 MB. */
  maxBodyBytes?: number;
}

/** A trail, and `saved`, which waits until every record is stamped and saved, and throws if one could not be saved. */
export function newTrail(o: SignOptions): { trail: Trail; saved: () => Promise<void> } {
  const failed: unknown[] = [];
  const trail = new Trail({ identity: o.identity, peers: [publicRecord(o.identity)] }, {
    // Stamped records are saved in the background, where a throw would have no caller to tell.
    onRecord: async (rec) => { try { await o.onRecord(rec); } catch (e) { failed.push(e); } },
    ...(o.stamper ? { stamper: o.stamper } : {}), ...(o.stamp ? { stamp: o.stamp } : {}),
  });
  return { trail, saved: async () => { await trail.flush(); if (failed.length) throw failed[0]; } };
}

/** Whether JSON carries every number in the value exactly. An ID past 2^53 does not survive JSON.parse. */
export function exact(v: unknown): boolean {
  if (typeof v === "number") return Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v));
  return !v || typeof v !== "object" || Object.values(v).every(exact);
}

export const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
export const text = (e: unknown) => (e as Error)?.message ?? String(e);
const te = new TextEncoder();

async function hmac(key: Uint8Array, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, te.encode(data)));
}
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.reduce((d, x, i) => d | (x ^ b[i]), 0) === 0;

/** Compares two secrets without leaking, by timing, how much of one was right. */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const k = crypto.getRandomValues(new Uint8Array(32));
  return equal(await hmac(k, a), await hmac(k, b));
}

export async function validHmac(secret: string, body: string, hex: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
  return equal(await hmac(te.encode(secret), body), Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)));
}

/** The raw body, or undefined when it is larger than `max`. */
export async function readBody(req: Request, max = 1 << 20): Promise<string | undefined> {
  if (Number(req.headers.get("content-length") ?? 0) > max) return undefined;
  if (!req.body) return "";
  const reader = req.body.getReader(), utf8 = new TextDecoder();
  let size = 0, out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + utf8.decode();
    if ((size += value.length) > max) { await reader.cancel(); return undefined; }
    out += utf8.decode(value, { stream: true });
  }
}
