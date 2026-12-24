/**
 * A receipt read back more than 24 hours after its stamp would carry a checkpoint signed now, and spec
 * 10.4 refuses that (`bad_timestamp`): the checkpoint must be signed within 24 hours of attested_at. The
 * hourly anchors keep signed checkpoints from every hour, so an older receipt goes out under the first
 * anchored checkpoint that holds it. The attestation and its signature do not change.
 *
 * The signer's key is judged at the checkpoint time too, so a checkpoint signed after the key was retired
 * would fail a receipt that was good when it was made (`signer_key_revoked`). Such a receipt goes out under
 * a checkpoint from before the key ended: the one kept when it was retired, or an anchored one.
 */
import { ATTEST_MMD_MS, type Receipt } from "./attestation";
import type { AnchorRecord } from "./anchor";

export interface DatedReceiptDeps {
  /** The log's origin line, first in each of its checkpoints. */
  origin: string;
  /** Oldest first, anchors created at or after `iso`. */
  anchorsSince(iso: string, limit: number): Promise<Array<{ id: number; record: string }>>;
  inclusionAt(index: number, size: number): Promise<string[]>;
  /** When the signer's key stops being trusted (ms, Infinity while it is good), and the checkpoints kept when it was retired. */
  signerEnd?(keyId: string): Promise<{ at: number; checkpoints: string[] }>;
}
/** Anchors looked at: hourly, and one hour may take a few records when there are many shards. */
const LOOK = 16;

/** The time line of a checkpoint note: "vernot-time <ISO time>". NaN when it is not there. */
export const noteTime = (note: string) => Date.parse(note.split("\n")[3]?.replace(/^vernot-time /, "") ?? "");

export async function datedReceipt(r: Receipt, d: DatedReceiptDeps): Promise<Receipt> {
  // No anchor from that day, or a failed read: the receipt as the log gave it. This must never fail a stamp or a read.
  try {
    const at = Date.parse(r.attestation.attested_at), index = r.attestation.log_index;
    if (!d.origin) return r;
    const now = noteTime(r.checkpoint), end = (await d.signerEnd?.(r.attestation.signer_key_id)) ?? { at: Infinity, checkpoints: [] };
    const late = now - at > ATTEST_MMD_MS, ended = now >= end.at && at < end.at;
    if (!late && !ended) return r;
    const holds = (note: string, before: number): number | null => {
      const [origin, n] = note.split("\n"), size = Number(n), t = noteTime(note);
      return origin === d.origin && index < size && t >= at && t - at <= ATTEST_MMD_MS && t < before ? size : null;
    };
    const under = async (note: string, size: number) => ({ ...r, inclusion: { tree_size: size, hashes: await d.inclusionAt(index, size) }, checkpoint: note });
    const anchored = (await d.anchorsSince(r.attestation.attested_at, LOOK)).flatMap((row) => (JSON.parse(row.record) as AnchorRecord).statement?.checkpoints ?? []);
    // Before the key ended if there is one; else, for an old receipt, any from its first day.
    for (const [notes, before] of [[[...anchored, ...end.checkpoints], end.at], [late ? anchored : [], Infinity]] as Array<[string[], number]>) {
      for (const note of notes) { const size = holds(note, before); if (size !== null) return await under(note, size); }
    }
  } catch { /* fall through */ }
  return r;
}
