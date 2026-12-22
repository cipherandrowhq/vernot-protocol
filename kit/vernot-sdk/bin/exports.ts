// SPDX-License-Identifier: Apache-2.0
/**
 * vernot exports: how the account's scheduled audit exports are going (Enterprise).
 * vernot exports --from <day> --to <day>: sends those past days once, to the destination an owner or admin set
 * in the dashboard. A key cannot see that destination's secret or change where exports go.
 * Exit 0 ok, 1 VERNOT Cloud refused or a delivery is failing, 2 bad usage.
 */
import { linkApiKey, linkApiUrl, NO_KEY } from "./link";
import { cleanText } from "./record";
import type { CliDeps } from "./record";

export const EXPORTS_USAGE = "vernot exports [--from <YYYY-MM-DD> --to <YYYY-MM-DD>] [--json]";

interface View {
  exports: null | {
    every: "day" | "week" | "month" | null; destination: { label: string }; status: "ok" | "sending" | "failing" | "paused";
    error?: string; next: { from: string; to: string; at: string } | null; once: { from: string; to: string } | null;
    history: Array<{ at: string; from: string; to: string; files: number; receipts: number }>;
  };
}
const span = (r: { from: string; to: string }) => (r.from === r.to ? r.from : `${r.from} to ${r.to}`);

export async function exportsCommand(pos: string[], flags: Record<string, string | true>, raw: { out: (s: string) => void; err: (s: string) => void }, deps: CliDeps = {}): Promise<number> {
  const json = flags.json === true, env = deps.env ?? process.env;
  const io = { out: (s: string) => raw.out(cleanText(s, json)), err: (s: string) => raw.err(cleanText(s, false)) };
  const { from, to } = flags;
  if (pos.length || (from === undefined) !== (to === undefined)) { io.err(`usage: ${EXPORTS_USAGE}`); return 2; }
  const key = linkApiKey(env, deps.cwd ?? process.cwd());
  if (!key) { io.err(NO_KEY); return 2; }
  let url: string;
  try { url = `${linkApiUrl(env)}/api/vernot/account/exports${from ? "/run" : ""}`; } catch (e) { io.err((e as Error).message); return 2; }
  let body: Partial<View> & { error?: unknown; message?: string }, status: number;
  try {
    const r = await (deps.fetch ?? fetch)(url, { method: from ? "POST" : "GET", redirect: "error", headers: { "X-API-Key": key, Accept: "application/json", ...(from ? { "Content-Type": "application/json" } : {}) }, ...(from ? { body: JSON.stringify({ from, to }) } : {}) });
    status = r.status;
    body = (await r.json().catch(() => ({}))) as typeof body;
  } catch (e) { io.err(`could not reach VERNOT Cloud: ${(e as Error).message.split(key).join("[key]")}`); return 1; }
  if (status >= 300 || body.exports === undefined) {
    if (json) io.out(JSON.stringify({ ok: false, status, ...body }, null, 2));
    else io.err(status === 401 || status === 403 ? "VERNOT Cloud did not accept the API key" : status === 404 ? "scheduled exports are not available on this server" : body.message ?? `VERNOT Cloud answered ${status}`);
    return 1;
  }
  const x = body.exports, failing = x?.status === "failing";
  if (json) { io.out(JSON.stringify({ ok: !failing, ...body }, null, 2)); return failing ? 1 : 0; }
  if (!x) { io.out("No scheduled exports. An owner or admin sets them up in the dashboard: Audit log, Scheduled exports."); return 0; }
  if (from) { io.out(`Asked for ${span({ from: from as string, to: to as string })}. It goes to ${x.destination.label} within the hour.`); return 0; }
  io.out(`${x.every ? `Every ${x.every}` : "No schedule"}, to ${x.destination.label}`);
  if (x.status === "paused") io.out("Paused: the plan does not include scheduled exports. Nothing is skipped; it goes on when the plan does.");
  if (failing) io.out(`The last delivery failed: ${x.error ?? "unknown error"} It is tried again every hour.`);
  if (x.once) io.out(`Waiting to send ${span(x.once)}`);
  if (x.next) io.out(`Next: ${span(x.next)}, at ${x.next.at}`);
  for (const h of x.history) io.out(`Sent ${span(h)}: ${h.receipts} receipt${h.receipts === 1 ? "" : "s"} in ${h.files} file${h.files === 1 ? "" : "s"}, ${h.at}`);
  return failing ? 1 : 0;
}
