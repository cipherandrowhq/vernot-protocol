// SPDX-License-Identifier: Apache-2.0
import { randomBytes } from "node:crypto";
import type { TrailRecord, TrailReport } from "@vernotprotocol/sdk";

export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A finished call: the redacted trail (no values, no salts), the public keys, and the check result. */
export interface FinishedCall { report: TrailReport; records: TrailRecord[]; keys: unknown[]; at: number }

/** Where finished calls live. The default keeps them in memory; implement this to keep them in your own store. */
export interface RecordStore {
  put(c: FinishedCall): string | Promise<string>;
  get(id: string): FinishedCall | undefined | Promise<FinishedCall | undefined>;
}

export class MemoryRecordStore implements RecordStore {
  private m = new Map<string, FinishedCall>();
  constructor(private max = 500) {}
  put(c: FinishedCall) {
    const id = randomBytes(12).toString("hex");
    this.m.set(id, c);
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value!);
    return id;
  }
  get(id: string) { return this.m.get(id); }
}

const LABEL: Record<string, string> = {
  tool_call: "Agent action", tool_result: "Result", approval_granted: "Caller confirmed", approval_denied: "Caller declined",
  task_result: "Trail sealed", agent_output: "Agent reply", handoff: "Handoff",
};

/** The page behind a record link. Shows only digests and statuses, never values. */
export function recordPage(id: string, r: FinishedCall, o: { title?: string; basePath?: string } = {}): string {
  const base = o.basePath ?? "/r";
  const ok = r.report.ok;
  const rows = r.records.map((x) => {
    const stamped = x.stamp?.status === "stamped";
    const idx = (x.stamp?.receipt as any)?.attestation?.log_index;
    return `<li><div class=n>${x.seq}</div><div><b>${esc(LABEL[x.kind] ?? x.kind)}</b><div class=h>${esc(x.wire_sha256)}</div></div><div class="pill ${stamped ? "g" : "m"}">${stamped ? "stamped" + (idx != null ? " #" + esc(idx) : "") : "signed, not stamped"}</div></li>`;
  }).join("");
  return `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Signed call record</title>
<style>:root{color-scheme:dark}body{margin:0;background:#0b1020;color:#e5e9f5;font:17px/1.5 system-ui,sans-serif}main{max-width:760px;margin:0 auto;padding:28px 18px}h1{font-size:22px;margin:0 0 4px}.sub{color:#8a94b3;font-size:14px;margin-bottom:20px}.banner{padding:18px 20px;border-radius:12px;border:2px solid;font-size:20px;font-weight:700;margin-bottom:8px}.banner.ok{background:#052e1a;border-color:#22c55e;color:#86efac}.banner.bad{background:#3b0a0a;border-color:#ef4444;color:#fca5a5}.note{color:#b6bfd9;font-size:15px;margin:0 0 22px}ol{list-style:none;padding:0;margin:0}li{display:grid;grid-template-columns:34px 1fr auto;gap:12px;align-items:start;background:#121a33;border:1px solid #26304d;border-radius:10px;padding:12px;margin-bottom:8px}.n{width:28px;height:28px;border-radius:50%;background:#26304d;text-align:center;line-height:28px;font-size:14px}.h{font:12px ui-monospace,Menlo,monospace;color:#8a94b3;word-break:break-all}.pill{font-size:13px;padding:3px 10px;border-radius:99px;white-space:nowrap}.g{background:#052e1a;color:#86efac}.m{background:#26304d;color:#b6bfd9}a{color:#7dd3fc}.k{font:12px ui-monospace,monospace;word-break:break-all}</style><main>
<h1>Signed call record</h1><div class=sub>${esc(o.title ?? "")}</div>
<div class="banner ${ok ? "ok" : "bad"}">${ok ? "Verified: nothing was changed, added or removed" : "FAILED: " + esc(r.report.problems.join("; "))}</div>
<p class=note>${ok ? "Every step below is signed with a post-quantum signature (ML-DSA-44), in order, and the trail is sealed." : "This record does not check out. Do not rely on it."} This copy holds no tool inputs, outputs or phone number: only digests.</p>
<ol>${rows}</ol>
<p class=note>Signer key: <span class=k>${esc(r.report.signer)}</span><br><a href="${esc(base)}/${esc(id)}.json">Download the redacted trail with public keys (JSON)</a><br>Check it yourself: drop that file into the <a href="https://vernot.dev/receipts">Vernot receipt viewer</a>. It checks in your browser.</p></main></html>`;
}

export interface HttpReply { status: number; type: string; body: string; headers?: Record<string, string> }

/** Framework-free route for `${basePath}/:id` (page) and `${basePath}/:id.json` (download). Returns null for other paths. */
export async function recordRoute(store: RecordStore, path: string, o: { title?: string; basePath?: string } = {}): Promise<HttpReply | null> {
  const base = o.basePath ?? "/r";
  const m = new RegExp("^" + base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/([0-9a-f]{24})(\\.json)?$").exec(path);
  if (!m) return null;
  const r = await store.get(m[1]);
  if (!r) return { status: 404, type: "text/plain", body: "not found" };
  if (m[2]) return { status: 200, type: "application/json", headers: { "content-disposition": `attachment; filename="call-record-${m[1].slice(0, 8)}.json"` }, body: JSON.stringify({ records: r.records, keys: r.keys, head: r.report.head }) };
  return { status: 200, type: "text/html", body: recordPage(m[1], r, o) };
}
