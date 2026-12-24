// SPDX-License-Identifier: Apache-2.0
import { exact, json, newTrail, readBody, text, validHmac, type SignOptions } from "./common";

export interface AttioOptions extends SignOptions {
  /** The webhook's secret, shown by Attio when you create the webhook. */
  secret: string;
  /** Has this delivery been signed already? Attio repeats a delivery with the same key. Default: this process's memory. */
  seen?: (idempotencyKey: string) => boolean | Promise<boolean>;
}

/**
 * A handler for Attio webhooks: checks Attio's signature, then signs the event as it arrived, so you hold a dated copy
 * of who changed what in the CRM that can't be edited later without it showing. It records; it does not stop a change.
 *
 *   const handle = attioWebhook({ identity, secret, onRecord });
 */
export function attioWebhook(o: AttioOptions): (req: Request) => Promise<Response> {
  if (!o.secret) throw new TypeError("secret is required");
  const done = new Set<string>(), running = new Map<string, Promise<Response>>();
  const sign = async (body: string, key: string): Promise<Response> => {
    if (key && (done.has(key) || await o.seen?.(key))) return json(200, { signed: 0 });
    let event: unknown;
    try { event = JSON.parse(body); } catch { return json(400, { error: "not_json" }); }
    try {
      const { trail, saved } = newTrail(o);
      await trail.output({ source: "attio", ...(key ? { idempotency_key: key } : {}), payload: exact(event) ? event : body }, "attio");
      await saved();
    } catch (e) {
      return json(503, { error: "not_signed", detail: text(e) }); // Attio tries again
    }
    if (key) {
      done.add(key);
      if (done.size > 10_000) done.delete(done.values().next().value!);
    }
    return json(200, { signed: 1 });
  };
  return async (req) => {
    if (req.method !== "POST") return json(405, { error: "post_only" });
    const body = await readBody(req, o.maxBodyBytes);
    if (body === undefined) return json(413, { error: "too_large" });
    const sig = req.headers.get("attio-signature") ?? req.headers.get("x-attio-signature") ?? "";
    if (!await validHmac(o.secret, body, sig)) return json(401, { error: "bad_signature" });
    const key = req.headers.get("idempotency-key") ?? "";
    if (!key) return sign(body, key);
    // Two copies of one delivery at the same moment are signed once.
    const now = running.get(key);
    if (now) return (await now).clone() as Response;
    const p = sign(body, key);
    running.set(key, p);
    try { return (await p).clone() as Response; } finally { running.delete(key); }
  };
}
