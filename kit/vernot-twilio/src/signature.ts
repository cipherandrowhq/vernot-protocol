// SPDX-License-Identifier: Apache-2.0
/**
 * Twilio request signature (X-Twilio-Signature): base64 of HMAC-SHA1, keyed with your auth token, over the full
 * URL Twilio called followed by every POST parameter as name+value, sorted by name. Compared in constant time.
 * Checked against twilio.com/docs/usage/security#validating-requests (the 12345 / mycompany.com vector in the tests).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type TwilioParams = Record<string, string | string[] | undefined>;

export class TwilioSignatureError extends Error {
  constructor(message = "Twilio signature missing or wrong") { super(message); this.name = "TwilioSignatureError"; }
}

/** The signature Twilio would send for this URL and form body. */
export function twilioSignature(authToken: string, url: string, params: TwilioParams): string {
  let data = url;
  for (const k of Object.keys(params).sort()) {
    const v = params[k];
    if (v === undefined) continue;
    for (const x of Array.isArray(v) ? [...v].sort() : [v]) data += k + String(x);
  }
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

/** The URL with its port added or dropped when it is the scheme's default: proxies differ on which one Twilio signed. */
function portVariants(url: string): string[] {
  try {
    const u = new URL(url);
    const dflt = u.protocol === "https:" ? "443" : u.protocol === "http:" ? "80" : "";
    if (!dflt) return [url];
    const host = u.hostname.includes(":") ? `[${u.hostname}]` : u.hostname;
    const auth = u.username ? `${u.username}${u.password ? ":" + u.password : ""}@` : "";
    const tail = `${u.pathname}${u.search}`;
    const bare = `${u.protocol}//${auth}${host}${tail}`, withPort = `${u.protocol}//${auth}${host}:${dflt}${tail}`;
    return u.port === "" || u.port === dflt ? [bare, withPort] : [url];
  } catch { return [url]; }
}

/** True only if `signature` matches. Missing, malformed or wrong signatures, and an empty token, are false. */
export function verifyTwilioSignature(o: { authToken: string; url: string; params: TwilioParams; signature: string | undefined | null }): boolean {
  if (!o.authToken || typeof o.signature !== "string" || !o.signature || !o.url) return false;
  const got = Buffer.from(o.signature, "utf8");
  let ok = false;
  for (const u of portVariants(o.url)) {
    const want = Buffer.from(twilioSignature(o.authToken, u, o.params), "utf8");
    if (want.length === got.length && timingSafeEqual(want, got)) ok = true;
  }
  return ok;
}
