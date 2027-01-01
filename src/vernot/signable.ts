/**
 * Section 4 checks a message must pass before any VERNOT signing encoder signs it.
 */
import type { VernotJ } from "./core";
import { TYPE_MAP } from "./codebook";

export const MAX_SIGNABLE_DEPTH = 64;
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const te = new TextEncoder();

/** A Section 4 timestamp: the exact form, and a real UTC time from 1970 on (Date.parse alone rolls 30 February over). */
export function isTimestamp(v: unknown): v is string {
  if (typeof v !== "string" || !TS_RE.test(v)) return false;
  const t = Date.parse(v);
  return Number.isFinite(t) && t >= 0 && new Date(t).toISOString() === v;
}
// Unicode White_Space (Section 4). Not JS trim(), which also strips U+FEFF and keeps U+0085.
const ONLY_WHITE_SPACE = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/;

/** True when s is empty after removing Unicode White_Space at both ends. */
export function isBlankContent(s: string): boolean {
  return ONLY_WHITE_SPACE.test(s);
}

function fail(detail: string): never {
  throw new Error(`invalid_message: ${detail}`);
}

function wellFormed(s: string): boolean {
  return !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);
}

function checkString(s: unknown, what: string): asserts s is string {
  if (typeof s !== "string") fail(`${what} must be a string`);
  if (!wellFormed(s)) fail(`${what} is not well-formed Unicode`);
  if (te.encode(s).length > 65535) fail(`${what} longer than 65535 bytes`);
}

function checkObject(o: unknown, depth: number, path: string): void {
  if (depth > MAX_SIGNABLE_DEPTH) fail(`metadata nesting deeper than ${MAX_SIGNABLE_DEPTH}`);
  if (o === null || typeof o !== "object" || Array.isArray(o)) fail(`${path} must be an object`);
  const proto = Object.getPrototypeOf(o);
  if (proto !== Object.prototype && proto !== null) fail(`${path} must be a plain object`);
  const entries = Object.entries(o as Record<string, unknown>);
  if (entries.length > 65535) fail(`${path} has more than 65535 keys`);
  for (const [k, v] of entries) {
    checkString(k, `${path} key`);
    const p = `${path}.${k}`;
    if (v === null || typeof v === "boolean") continue;
    if (typeof v === "number") { if (!Number.isFinite(v)) fail(`${p} is not a finite number`); continue; }
    if (typeof v === "string") { checkString(v, p); continue; }
    if (typeof v === "object" && !Array.isArray(v)) { checkObject(v, depth + 1, p); continue; }
    fail(`${p} has an unsupported type (${Array.isArray(v) ? "array" : typeof v})`);
  }
}

/** Throws `invalid_message: ...` unless msg satisfies Section 4. */
export function assertSignable(msg: VernotJ): void {
  if (!msg || typeof msg !== "object") fail("message must be an object");
  checkString(msg.id, "id");
  if (msg.id.length === 0) fail("id is empty");
  if (typeof msg.type !== "string" || !Object.prototype.hasOwnProperty.call(TYPE_MAP, msg.type)) fail(`unknown type "${String(msg.type)}"`);
  checkString(msg.content, "content");
  if (isBlankContent(msg.content)) fail("content is empty");
  if (msg.confidence !== null) {
    if (typeof msg.confidence !== "number" || !Number.isFinite(msg.confidence) || msg.confidence < 0 || msg.confidence > 1) {
      fail("confidence must be null or a number from 0 to 1");
    }
  }
  if (typeof msg.timestamp !== "string" || !TS_RE.test(msg.timestamp)) fail("timestamp must be YYYY-MM-DDTHH:MM:SS.sssZ");
  if (!isTimestamp(msg.timestamp)) fail("timestamp is not a real UTC time");
  checkObject(msg.metadata, 0, "metadata");
}
