// SPDX-License-Identifier: Apache-2.0
import { verifyTrail, verifyVernot, fromEnvelope, StaticKeyResolver, type TrailRecord, type KeyRecord } from "@vernotprotocol/sdk";
import { cleanText } from "./redact";

export interface ActionLine {
  seq: number;
  kind: string;
  /** "browser.click", "browser.form_submit", ... for calls. */
  name?: string;
  why?: string;
  /** Who the instruction came from, when the caller said: "user", "agent", "page" or "unknown". */
  source?: string;
  /** Tab label, when the action ran in a labelled tab. */
  tab?: string;
  /** URL scheme of a navigation ("https:", "javascript:", "data:"). */
  scheme?: string;
  /** Origin the page ended on (as the browser parsed it; punycode for non-ASCII hosts). */
  finalOrigin?: string;
  crossOriginRedirect?: boolean;
  /** The host has an `xn--` label (internationalised name: check for look-alikes). */
  idn?: boolean;
  screenshotBefore?: string;
  screenshotAfter?: string;
  isError?: boolean;
  /** Present only when the record is not redacted. */
  details?: unknown;
}

export interface ReadExpect {
  /** The run id (`runId`) or trail id the reader expects. A trail from another run is refused. */
  trailId?: string;
  /** The closing record's wire_sha256 the reader was given earlier. */
  head?: string;
}

/**
 * Reads a trail back as one line per record: the action, the agent's stated why and the screenshot hashes. Verifies the
 * trail first and throws if it does not verify. Works on the shareable copy (values removed). Pass `expect` to refuse a
 * valid trail from some other run.
 */
export async function readActions(records: TrailRecord[], peers: KeyRecord[], expect: ReadExpect = {}): Promise<ActionLine[]> {
  if (expect.trailId !== undefined && records.some((r) => r.trail !== expect.trailId)) throw new Error("trail_other_run: records are not from the expected run");
  const rep = await verifyTrail(records, peers, expect.head ? { head: expect.head } : {});
  if (!rep.ok) throw new Error("trail_invalid: " + rep.problems.slice(0, 3).join("; "));
  const resolver = new StaticKeyResolver(peers);
  const out: ActionLine[] = [];
  for (const rec of [...records].sort((a, b) => a.seq - b.seq)) {
    const keyId = (rec.envelope as { key_id?: string }).key_id ?? "";
    const r = await verifyVernot(fromEnvelope(rec.envelope), { mode: "archive", resolver, recipientKeyIds: [keyId] });
    const m = r.msg;
    let body: any = {};
    try { body = JSON.parse(m.content); } catch { /* digest-only */ }
    const line: ActionLine = { seq: rec.seq, kind: rec.kind };
    if (typeof body.name === "string") line.name = body.name;
    const md = m.metadata as Record<string, unknown>;
    const str = (k: string, max: number) => (typeof md[k] === "string" ? cleanText(md[k], max) : undefined);
    const set = (k: keyof ActionLine, v: unknown) => { if (v !== undefined) (line as any)[k] = v; };
    set("why", str("why", 500)); set("source", str("source", 16)); set("tab", str("tab", 40)); set("scheme", str("scheme", 16));
    set("finalOrigin", str("final_origin", 300));
    if (md.cross_origin_redirect === true) line.crossOriginRedirect = true;
    if (md.idn === true) line.idn = true;
    set("screenshotBefore", str("screenshot_before", 64)); set("screenshotAfter", str("screenshot_after", 64));
    if (body.isError === true) line.isError = true;
    out.push(line);
  }
  return out;
}
