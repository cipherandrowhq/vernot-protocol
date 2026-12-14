/**
 * Client policy for a required witness (spec 10.5.1) and the hand-off of a checkpoint to a monitor.
 *
 * Fails closed: a checkpoint whose log signature is good but which lacks the required cosignatures
 * is refused, never accepted on the log's signature alone. The refused note is returned so the
 * caller can keep it and give it to a monitor (spec 15.14).
 */
import { verifyCheckpoint, type Checkpoint } from "./checkpoint";
import { cosignatures, meetsWitnessQuorum, type Witness } from "./witness";

export interface WitnessPolicy { witnesses: Witness[]; quorum: number }

export type WitnessPolicyResult =
  | { ok: true; checkpoint: Checkpoint; cosigners: string[] }
  | { ok: false; reason: "log_signature" | "witness_missing"; note: string; seenAt: number };

export function checkWitnessPolicy(
  note: string,
  o: WitnessPolicy & { logPublicKey: Uint8Array; origin: string; nowSeconds?: number },
): WitnessPolicyResult {
  if (o.witnesses.length < o.quorum) throw new RangeError("witness policy: fewer witnesses configured than the quorum");
  const seenAt = o.nowSeconds ?? Math.floor(Date.now() / 1000);
  const checkpoint = verifyCheckpoint(note, o.logPublicKey, o.origin);
  if (!checkpoint) return { ok: false, reason: "log_signature", note, seenAt };
  if (!meetsWitnessQuorum(note, o.witnesses, o.quorum, seenAt)) return { ok: false, reason: "witness_missing", note, seenAt };
  return { ok: true, checkpoint, cosigners: cosignatures(note, o.witnesses, { nowSeconds: seenAt }).map((c) => c.witness) };
}

export type HandOffResult =
  | { ok: true; status: "new" | "known" | "equivocation" | "unchecked" }
  | { ok: false; reason: "unreachable" | "rejected" | "bad_reply"; httpStatus?: number };

/**
 * Posts one signed checkpoint note to a monitor. Sends the note only: no message, receipt or key.
 * `apiKey` (VERNOT Cloud's account watch, /api/vernot/monitor/watch) is sent as X-API-Key, over https only.
 */
export async function handOffCheckpoint(note: string, monitorUrl: string, source?: string, doFetch: typeof fetch = fetch, apiKey?: string): Promise<HandOffResult> {
  let res: Response;
  try {
    res = await doFetch(monitorUrl, {
      method: "POST", body: note, redirect: "manual", signal: AbortSignal.timeout(10_000),
      headers: { "content-type": "text/plain; charset=utf-8", ...(source ? { "vernot-source": source.slice(0, 64) } : {}), ...(apiKey && monitorUrl.startsWith("https://") ? { "x-api-key": apiKey } : {}) },
    });
  } catch { return { ok: false, reason: "unreachable" }; }
  if (res.status !== 200) return { ok: false, reason: "rejected", httpStatus: res.status };
  try {
    const j = (await res.json()) as { status?: string };
    if (j.status === "new" || j.status === "known" || j.status === "equivocation" || j.status === "unchecked") return { ok: true, status: j.status };
  } catch { /* fall through */ }
  return { ok: false, reason: "bad_reply", httpStatus: 200 };
}
