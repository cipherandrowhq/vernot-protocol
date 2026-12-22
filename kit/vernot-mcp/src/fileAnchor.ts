// SPDX-License-Identifier: Apache-2.0
/**
 * File dating for agents: outside services sign "a file with this digest existed at this time". Only the
 * SHA-256 of each file is sent. An agent cannot name its own authority here: a person adds one with the command.
 */
import { resolve } from "node:path";
// Namespace imports: the reference code is loaded as CommonJS by tsx.
import * as filesNs from "../../../src/vernot/selfAnchorFiles";
import * as coreNs from "../../../src/vernot/selfAnchor";
import type { Fetcher } from "../../../src/vernot/receipts/anchor";
import type { PackResult } from "./proofPackage.js";

const cjs = <T>(ns: T): T => ((ns as { default?: T }).default ?? ns);
const files = cjs(filesNs), core = cjs(coreNs);
interface Deps { cwd?: string; fetch?: Fetcher; nonce?: () => Uint8Array }
const says = { finished: "Bitcoin proof finished", waiting: "not in a Bitcoin block yet; try again in a few hours", already_finished: "already finished", no_bitcoin_proof: "has no Bitcoin proof to finish" };

export async function makeAnchors(i: { paths: string[]; finish?: boolean }, d: Deps = {}): Promise<PackResult> {
  const net = { ...(d.fetch ? { fetch: d.fetch } : {}), ...(d.nonce ? { nonce: d.nonce } : {}) };
  const done: Array<Record<string, unknown>> = [];
  let ok = true;
  for (const given of i.paths) {
    const p = resolve(d.cwd ?? process.cwd(), given);
    try {
      if (i.finish) {
        const s = await files.finishPath(p.endsWith(core.FILE_ANCHOR_SUFFIX) ? p : p + core.FILE_ANCHOR_SUFFIX, net);
        done.push({ path: given, state: s, message: says[s] });
      } else {
        const r = await files.anchorPath(p, net);
        done.push({ path: given, record: r.path, sha256: r.record.sha256, dated_by: r.record.tsa.map((t) => t.name), bitcoin: r.record.ots ? "sent" : "no calendar answered" });
      }
    } catch (e) { ok = false; done.push({ path: given, error: (e as { code?: string }).code ?? "failed", message: (e as Error).message }); }
  }
  return { ok, body: { files: done, ...(i.finish ? {} : { next: "Keep each record next to its file. Some hours later call this again with finish: true." }) } };
}

export async function checkAnchor(i: { path: string; anchor?: string }, d: Deps = {}): Promise<PackResult> {
  try {
    const cwd = d.cwd ?? process.cwd(), p = resolve(cwd, i.path);
    const rec = files.readAnchorRecord(i.anchor ? resolve(cwd, i.anchor) : p + core.FILE_ANCHOR_SUFFIX);
    const v = await core.checkFileAnchor(rec, await files.fingerprintFile(p));
    return { ok: v.ok, body: {
      ok: v.ok, ...(v.reason ? { reason: v.reason, message: core.FILE_ANCHOR_REASONS[v.reason] } : {}), ...(v.existed_by ? { existed_by: v.existed_by } : {}),
      authorities: v.tokens.length, bitcoin: v.bitcoin, note: "This dates the file. It does not show who made it or that it is true.",
    } };
  } catch (e) { return { ok: false, body: { ok: false, error: "failed", message: (e as Error).message } }; }
}
