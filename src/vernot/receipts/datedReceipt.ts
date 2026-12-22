/**
 * A receipt read back more than 24 hours after its stamp would carry a checkpoint signed now, and spec
 * 10.4 refuses that (`bad_timestamp`): the checkpoint must be signed within 24 hours of attested_at. The
 * hourly anchors keep signed checkpoints from every hour, so an older receipt goes out under the first
 * anchored checkpoint that holds it. The attestation and its signature do not change.
 */
import { ATTEST_MMD_MS, type Receipt } from "./attestation";
import type { AnchorRecord } from "./anchor";

export interface DatedReceiptDeps {
  /** The log's origin line, first in each of its checkpoints. */
  origin: string;
  /** Oldest first, anchors created at or after `iso`. */
  anchorsSince(iso: string, limit: number): Promise<Array<{ id: number; record: string }>>;
  inclusionAt(index: number, size: number): Promise<string[]>;
}
/** Anchors looked at: hourly, and one hour may take a few records when there are many shards. */
const LOOK = 16;

/** The time line of a checkpoint note: "vernot-time <ISO time>". NaN when it is not there. */
export const noteTime = (note: string) => Date.parse(note.split("\n")[3]?.replace(/^vernot-time /, "") ?? "");

export async function datedReceipt(r: Receipt, d: DatedReceiptDeps): Promise<Receipt> {
  // No anchor from that day, or a failed read: the receipt as the log gave it. This must never fail a stamp or a read.
  try {
    const at = Date.parse(r.attestation.attested_at), index = r.attestation.log_index;
    if (!d.origin || !(noteTime(r.checkpoint) - at > ATTEST_MMD_MS)) return r;
    for (const row of await d.anchorsSince(r.attestation.attested_at, LOOK)) {
      for (const note of (JSON.parse(row.record) as AnchorRecord).statement?.checkpoints ?? []) {
        const [origin, n] = note.split("\n"), size = Number(n), t = noteTime(note);
        if (origin !== d.origin || !(index < size) || !(t >= at) || t - at > ATTEST_MMD_MS) continue;
        return { ...r, inclusion: { tree_size: size, hashes: await d.inclusionAt(index, size) }, checkpoint: note };
      }
    }
  } catch { /* fall through */ }
  return r;
}
