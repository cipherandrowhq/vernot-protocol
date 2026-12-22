// SPDX-License-Identifier: Apache-2.0
import { createHash, randomBytes } from "node:crypto";

/** What the AI drafted and the person approved: the parts of a message a reader sees. */
export interface Draft { subject: string; text: string; html?: string }

export const sha256 = (b: string | Uint8Array): string => createHash("sha256").update(b).digest("hex");
const canon = (d: Draft) => JSON.stringify({ subject: d.subject, text: d.text, html: d.html ?? null });

/** SHA-256 of a draft's subject, text and html (fixed field order). The bodies never enter the trail, only this. */
export const draftHash = (d: Draft): string => sha256(canon(d));

/** The address inside `Name <addr>`, or the trimmed string. Display names never count. */
export const bareAddress = (a: string): string => (/<([^<>]*)>\s*$/.exec(a)?.[1] ?? a).trim();

/** SHA-256 of the sorted, lower-cased recipient addresses (display names dropped): the trail names who it went to without holding the addresses. */
export const recipientsHash = (to: string[]): string => sha256(JSON.stringify([...to].map((a) => bareAddress(a).toLowerCase()).sort()));

/** Addresses in the To, Cc and Bcc headers of a raw message. */
export function recipientsOf(raw: string | Uint8Array): string[] {
  const out: string[] = [];
  for (const m of headerBlock(raw).matchAll(/^(?:to|cc|bcc):[ \t]*(.*)$/gim)) for (const part of m[1].split(",")) if (part.trim()) out.push(bareAddress(part));
  return out;
}

export const LIMITS = { bodyBytes: 25 * 1024 * 1024, recipients: 500, headerValue: 998, subject: 500, diffCells: 4_000_000 } as const;
const BAD_CHARS = /[\u0000-\u0008\u000a-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/;
const ADDR = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const NAME = /^[A-Za-z0-9 .'_()-]*$/;

function safeValue(what: string, v: string): string {
  if (typeof v !== "string" || v.length > LIMITS.headerValue) throw new RangeError(`${what}: too long`);
  if (BAD_CHARS.test(v)) throw new TypeError(`${what}: control, bidi or zero-width character`);
  return v;
}

/** Refuses an address the sender could use to mislead: line breaks, controls, bidi, non-ASCII (punycode only), or a display name that holds another address. */
export function safeAddress(what: string, a: string): string {
  safeValue(what, a);
  const m = /^(.*?)\s*<([^<>]+)>$/.exec(a.trim());
  const addr = m ? m[2] : a.trim();
  const name = m ? m[1].replace(/^"(.*)"$/, "$1") : "";
  if (!ADDR.test(addr)) throw new TypeError(`${what}: not a plain ASCII address`);
  if (!NAME.test(name)) throw new TypeError(`${what}: display name has characters that can spoof an address`);
  return a.trim();
}
const safeId = (what: string, v: string) => { safeValue(what, v); if (!/^<[^<>\s@]+@[^<>\s@]+>$/.test(v)) throw new TypeError(`${what}: not a Message-ID`); return v; };

/** A plain line diff (longest common subsequence) of two texts as `-`, `+` and ` ` lines. */
export function lineDiff(a: string, b: string): string {
  const x = a.split("\n"), y = b.split("\n");
  const n = x.length, m = y.length;
  if (n * m > LIMITS.diffCells) throw new RangeError("lineDiff: texts too large to diff");
  const t: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = x[i] === y[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const out: string[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push(" " + x[i]); i++; j++; }
    else if (t[i + 1][j] >= t[i][j + 1]) out.push("-" + x[i++]);
    else out.push("+" + y[j++]);
  }
  while (i < n) out.push("-" + x[i++]);
  while (j < m) out.push("+" + y[j++]);
  return out.join("\n");
}

/** SHA-256 of the diff from the AI's draft to the approved final (subject line first, then the text). */
export function diffHash(draft: Draft, final: Draft): string {
  const f = (d: Draft) => `subject: ${d.subject}\n\n${d.text}${d.html === undefined ? "" : `\n\nhtml: ${d.html}`}`;
  const [a, b] = [f(draft), f(final)];
  // Very large texts: hash the pair instead of building an O(n*m) table. Deterministic, so the checker gets the same value.
  if ((a.split("\n").length) * (b.split("\n").length) > LIMITS.diffCells) return sha256(`coarse\n${sha256(a)}\n${sha256(b)}`);
  return sha256(lineDiff(a, b));
}

export interface ComposeOptions { from: string; to: string[]; cc?: string[]; date?: Date; messageId?: string; inReplyTo?: string; references?: string }

/** Builds a plain RFC 5322 message (text/plain, UTF-8, base64 body) from an approved final. Returns the exact bytes to send. */
export function composeMessage(final: Draft, o: ComposeOptions): { raw: string; messageId: string } {
  if (Buffer.byteLength(final.text, "utf8") > LIMITS.bodyBytes) throw new RangeError("composeMessage: body too large");
  if (final.subject.length > LIMITS.subject) throw new RangeError("composeMessage: subject too long");
  if (o.to.length + (o.cc?.length ?? 0) > LIMITS.recipients) throw new RangeError("composeMessage: too many recipients");
  const from = safeAddress("From", o.from), to = o.to.map((a) => safeAddress("To", a)), cc = (o.cc ?? []).map((a) => safeAddress("Cc", a));
  if (!to.length) throw new TypeError("composeMessage: no recipients");
  if (o.inReplyTo) safeId("In-Reply-To", o.inReplyTo);
  if (o.references) for (const r of safeValue("References", o.references).split(/\s+/)) safeId("References", r);
  if (o.messageId) safeId("Message-ID", o.messageId);
  const domain = (from.match(/@([^>\s]+)>?\s*$/)?.[1] ?? "localhost");
  const messageId = o.messageId ?? `<${randomBytes(12).toString("hex")}@${domain}>`;
  const enc = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);
  const head = [
    `From: ${from}`, `To: ${to.join(", ")}`, ...(cc.length ? [`Cc: ${cc.join(", ")}`] : []),
    `Subject: ${enc(final.subject)}`, `Date: ${(o.date ?? new Date()).toUTCString().replace("GMT", "+0000")}`, `Message-ID: ${messageId}`,
    ...(o.inReplyTo ? [`In-Reply-To: ${o.inReplyTo}`] : []), ...(o.references ? [`References: ${o.references}`] : []),
    "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64",
  ];
  const body = (Buffer.from(final.text, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");
  return { raw: head.join("\r\n") + "\r\n\r\n" + body + "\r\n", messageId };
}

/** The Message-ID header of a raw message, or null. */
export function messageIdOf(raw: string | Uint8Array): string | null {
  const head = headerBlock(raw);
  return /^message-id:[ \t]*(<[^>\r\n]+>)/im.exec(head)?.[1] ?? null;
}

function headerBlock(raw: string | Uint8Array): string {
  const s = typeof raw === "string" ? raw : Buffer.from(raw).toString("latin1");
  const i = s.search(/\r?\n\r?\n/);
  return (i < 0 ? s : s.slice(0, i)).replace(/\r?\n[ \t]+/g, " ");
}

/**
 * The text of a single-part text/plain message in base64, 7bit or 8bit. Returns null for anything else
 * (multipart, quoted-printable, other charsets): the caller must treat that as "not checked", never as a match.
 */
export function plainTextOf(raw: string | Uint8Array): string | null {
  const s = typeof raw === "string" ? raw : Buffer.from(raw).toString("latin1");
  const head = headerBlock(raw);
  const i = s.search(/\r?\n\r?\n/);
  if (i < 0) return null;
  const type = /^content-type:[ \t]*([^;\r\n]+)/im.exec(head)?.[1]?.trim().toLowerCase() ?? "text/plain";
  const cs = /charset="?([^";\s]+)/i.exec(/^content-type:.*$/im.exec(head)?.[0] ?? "")?.[1]?.toLowerCase() ?? "us-ascii";
  const cte = /^content-transfer-encoding:[ \t]*(\S+)/im.exec(head)?.[1]?.toLowerCase() ?? "7bit";
  if (type !== "text/plain" || (cs !== "utf-8" && cs !== "us-ascii")) return null;
  const body = s.slice(i).replace(/^\r?\n\r?\n/, "").replace(/\r?\n$/, "");
  if (cte === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  if (cte === "7bit" || cte === "8bit") return cs === "utf-8" ? Buffer.from(body, "latin1").toString("utf8") : body;
  return null;
}
