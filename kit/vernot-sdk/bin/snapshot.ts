// SPDX-License-Identifier: Apache-2.0
/**
 * vernot snapshot pull: saves a registry snapshot (spec 12.4.1, draft) for offline and air gapped
 * checks. It fetches the whole revocation feed and, for each --signer, the registry signed key record,
 * checks them against the keys pinned in trust.json, and writes them only if they check out.
 * A verifier then runs `vernot verify ... --snapshot <file> --max-age <age>`.
 *
 * Uses VERNOT_API_KEY, else the key saved by a browser sign in (the revocation feed needs an API key) and VERNOT_API_URL (default api.vernot.dev).
 */
import { readFileSync, openSync, writeSync, closeSync, statSync } from "node:fs";
import type { CliDeps } from "./record";
import type { Io } from "./vernot";
import { cleanApiKey } from "../../../src/vernot/apiKey";
import { loadTrust, TrustError, type RegistrySnapshotJson } from "../../../src/vernot/receipts/offlineVerify";
import { findApiKey, NO_KEY } from "./link";
import { FEED_CHECKPOINT_MAX_AGE_MS, type FeedResponse, type SignedRecord } from "../../../src/vernot/registryAuthority";

const USAGE = "usage: vernot snapshot pull --trust <trust.json> [--signer <key_id>]... [--out <snapshot.json>]";
/** A feed of more pages than this is refused rather than fetched forever. */
const MAX_PAGES = 10_000;

export async function snapshotPullCommand(
  pos: string[], flags: Record<string, string | true>, signerIds: string[], io: Io, deps: CliDeps = {},
): Promise<number> {
  if (pos.length > 0 || typeof flags.trust !== "string") { io.err(USAGE); return 2; }
  const bad = signerIds.find((k) => !/^[0-9a-f]{64}$/.test(k));
  if (bad) { io.err(`--signer must be a key_id (64 lowercase hex characters): ${bad}`); return 2; }
  const env = deps.env ?? process.env;
  let apiKey: string | undefined, keyFile: string | undefined;
  try {
    const found = findApiKey(env, deps.cwd ?? process.cwd());
    keyFile = found?.file; apiKey = cleanApiKey(found?.key ?? "");
  } catch (e) { io.err(`${keyFile ?? "VERNOT_API_KEY"}: ${(e as Error).message}`); return 2; }
  if (!apiKey) { io.err(`the revocation feed needs an API key. ${NO_KEY}`); return 2; }
  const api = (env.VERNOT_API_URL ?? "https://api.vernot.dev").replace(/\/+$/, "");
  const doFetch = deps.fetch ?? fetch;
  const out = typeof flags.out === "string" ? flags.out : "vernot-snapshot.json";
  try { statSync(out); io.err(`${out} already exists; pass another --out`); return 2; } catch { /* free */ }

  let trust;
  try { trust = JSON.parse(readFileSync(flags.trust, "utf8")); } catch (e) { io.err(`cannot read trust file: ${(e as Error).message}`); return 2; }
  const logPk = trust?.revocation_log?.public_key;
  if (!trust?.registry?.public_key || !logPk) { io.err("trust.json must pin the registry and revocation_log keys (GET /api/vernot/trust-keys has both)"); return 2; }

  const get = async (path: string, auth: boolean): Promise<unknown> => {
    const r = await doFetch(`${api}${path}`, { headers: auth ? { "X-API-Key": apiKey } : {} });
    if (!r.ok) throw new Error(`GET ${path}: HTTP ${r.status}`);
    return r.json();
  };
  const pages: FeedResponse[] = [];
  const signers: SignedRecord[] = [];
  try {
    let since = 0;
    for (;;) {
      if (pages.length >= MAX_PAGES) throw new Error("revocation feed has too many pages");
      const page = (await get(`/api/vernot/revocations?since=${since}`, true)) as FeedResponse;
      pages.push(page);
      // Each page is signed at its own end; page on until one comes back empty. loadTrust checks every proof below.
      const n = Array.isArray(page?.entries) ? page.entries.length : 0;
      if (n === 0) break;
      since += n;
    }
    for (const k of signerIds) signers.push((await get(`/api/vernot/public-keys/${k}?signed=1`, false)) as SignedRecord);
  } catch (e) { io.err(`cannot pull the snapshot: ${(e as Error).message}`); return 1; }

  const snapshot: RegistrySnapshotJson = { v: 1, signers, revocation_feed: pages };
  let checked;
  try {
    // A fresh pull must pass the live freshness rule (1 hour) before it is written.
    const { revocation_feed: _f, signers: _s, ...pins } = trust;
    checked = await loadTrust(pins, { snapshot, maxAgeMs: FEED_CHECKPOINT_MAX_AGE_MS });
  } catch (e) { io.err(e instanceof TrustError ? `pulled snapshot refused: ${e.message}` : `cannot check the snapshot: ${(e as Error).message}`); return 1; }

  try {
    const fd = openSync(out, "wx", 0o644);
    try { writeSync(fd, JSON.stringify(snapshot, null, 2) + "\n"); } finally { closeSync(fd); }
  } catch (e) { io.err(`cannot write ${out}: ${(e as Error).message}`); return 2; }
  // The feed also carries custody entries (spec 12.2.1); loadTrust has checked every entry is JSON.
  const revocations = pages.flatMap((p) => p.entries).filter((e) => (JSON.parse(e.entry) as { type?: string }).type === "revocation").length;
  io.out(`saved registry snapshot dated ${checked.feedCheckedAt}: ${revocations} revocations, ${signers.length} signer record${signers.length === 1 ? "" : "s"}: ${out}`);
  return 0;
}
