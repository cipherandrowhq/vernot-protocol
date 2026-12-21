/** The Server-Timing header of a stamp answer: where the request waited. Durations in ms. */
import type { BatchTiming } from "./log";

/**
 * `front` is the route before the log call (plan, account, rate limit), `log` the whole log call;
 * the rest split `log` by batch phase. `batch` carries the batch size in its description.
 * With stamp batchers on, `collect` is the wait in the batcher and `sigcheck` its signature checks.
 */
export function stampServerTiming(frontMs: number, logMs: number, t?: BatchTiming, b?: { wait_ms: number; check_ms: number; size: number }): string {
  const part = (name: string, ms: number) => `${name};dur=${Math.max(0, Math.round(ms))}`;
  const parts = [part("front", frontMs), part("log", logMs)];
  if (b) parts.push(part("collect", b.wait_ms), part("sigcheck", b.check_ms), `flush;desc="${b.size}"`);
  if (t) {
    parts.push(part("queue", t.queue_ms), part("precheck", t.precheck_ms), part("attest", t.attest_ms));
    if (t.attester) parts.push(part("records", t.attester.records_ms), part("attester", t.attester.call_ms));
    parts.push(part("write", t.write_ms), part("checkpoint", t.checkpoint_ms), `batch;desc="${t.size}"`);
  }
  return parts.join(", ");
}
