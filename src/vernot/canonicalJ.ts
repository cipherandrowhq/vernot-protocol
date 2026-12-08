/**
 * Canonical VERNOT-J (spec 6.1): the RFC 8785 (JCS) form of the message, so one
 * message always gives the same bytes. Receivers still accept any member order.
 */
import type { VernotJ } from "./core";
import { jcs } from "./jcs";
import { parseIJson } from "./ijson";

const FIELDS = ["id", "type", "content", "confidence", "metadata", "timestamp", "signature", "attachments"] as const;

/** The canonical VERNOT-J text of msg. Members outside Section 4 are dropped. */
export function canonicalJ(msg: VernotJ): string {
  const o: Record<string, unknown> = {};
  for (const k of FIELDS) if ((msg as unknown as Record<string, unknown>)[k] !== undefined) o[k] = (msg as unknown as Record<string, unknown>)[k];
  return jcs(o);
}

/** True when text is I-JSON and already byte for byte its own JCS form. */
export function isCanonicalJ(text: string): boolean {
  try { return jcs(parseIJson(text)) === text; } catch { return false; }
}

/** Parses VERNOT-J text strictly (I-JSON, spec 4). Any member order is accepted. */
export function parseJ(text: string): VernotJ {
  let v: unknown;
  try { v = parseIJson(text); } catch (e) { throw new Error(`invalid_message: ${(e as Error).message.replace(/^binding_mismatch: /, "")}`); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("invalid_message: VERNOT-J must be an object");
  return v as VernotJ;
}
