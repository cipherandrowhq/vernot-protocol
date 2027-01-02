// SPDX-License-Identifier: Apache-2.0
/**
 * A key registry that a self-hoster runs (spec 12.2 to 12.4), with no hosted service.
 *
 * It keeps key records and a revocation feed, signs records with its own registry key and the feed
 * checkpoints with its own revocation log key, and answers the same HTTP routes as the hosted
 * registry, so the existing clients work against it unchanged:
 *
 *   GET /api/vernot/public-keys/<key_id>?signed=1     signed record (SignedRegistryResolver)
 *   GET /api/vernot/revocations?since=N               feed page (RevocationFeedClient)
 *   GET /api/vernot/revocations/consistency?from=&to= consistency proof
 *   GET /api/vernot/trust-keys                        the two public keys, to pin out of band
 *   GET /api/vernot/snapshot                          registry snapshot (spec 12.4.1)
 *
 * Rules follow the hosted registry: keys live at most 180 days; a rotation keeps the old key for at
 * most 7 days; a revocation writes exactly one feed entry, feed first; on a revoked key
 * compromised_since may only move earlier, at most 3 times and within 7 days of the revocation.
 *
 * State is plain JSON (SelfRegistryState) so the caller chooses where it lives (a file, a database
 * row). The two seeds (SelfRegistryKeys) are secrets: keep them apart from the state.
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex } from "./codebook";
import { COMPOSITE_PK_SIZE } from "./composite";
import { jcs } from "./mcpEnvelope";
import { revocationCutoff } from "./verifier";
import type { KeyAlgorithm } from "./registrationProof";
import type { StoredKeyRecord, RevocationReason, SignedFormat } from "./registryTypes";
import { isRevocationReason } from "./registryTypes";
import { buildFeed, revocationEntry, signRecord, type FeedResponse, type SignedRecord } from "./registryAuthority";
import { MemoryLogStore, TransparencyLog, logIdOf } from "./transparencyLog";

const DAY = 86_400_000;
export const SELF_MAX_LIFETIME_DAYS = 180;
export const SELF_MAX_OVERLAP_DAYS = 7;
const MAX_CORRECTIONS = 3;
const CORRECTION_WINDOW_MS = 7 * DAY;

/** Public key sizes per algorithm (FIPS 204, X-Wing -11, composite ML-DSA-44 + Ed25519). */
const PK_SIZE: Record<KeyAlgorithm, number> = {
  "ML-DSA-44": 1312, "ML-DSA-65": 1952, "ML-DSA-87": 2592, "X-Wing": 1216, "MLDSA44-Ed25519": COMPOSITE_PK_SIZE,
};

export interface SelfRegistryState {
  v: 1;
  /** Written into every record's owner. Use your domain or organisation name. */
  owner: string;
  /** Checkpoint origin of the revocation feed, for example "example.com/revocations". Fixed once the feed has entries. */
  origin: string;
  records: StoredKeyRecord[];
  /** Feed entries in order, each the JCS string of a revocation entry. Append only. */
  feed: string[];
}

/** 32-byte seeds as hex. Secrets. */
export interface SelfRegistryKeys { registry_seed: string; log_seed: string }

export class SelfRegistryError extends Error {
  constructor(readonly code: "invalid_request" | "exists" | "not_found", message: string) {
    super(message);
    this.name = "SelfRegistryError";
  }
}

const hexToBytes = (h: string) => {
  if (!/^(?:[0-9a-f]{2})+$/.test(h)) throw new SelfRegistryError("invalid_request", "seed must be lowercase hex");
  return new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)));
};
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const b64url = (b: Uint8Array) => b64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const iso = (ms: number) => new Date(ms).toISOString();
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const sha256Hex = async (b: Uint8Array) => bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));

export interface AddKeyInput {
  public_key: Uint8Array;
  algorithm?: KeyAlgorithm;
  agent_id: string;
  /** Days until the key expires. Default and maximum 180. */
  lifetime_days?: number;
  formats?: SignedFormat[];
  suites?: number[];
}

export class SelfRegistry {
  private readonly registrySk: Uint8Array;
  readonly registryPublicKey: Uint8Array;
  private readonly log: TransparencyLog;
  private readonly logStore = new MemoryLogStore();
  private loaded: Promise<void>;

  constructor(readonly state: SelfRegistryState, keys: SelfRegistryKeys, private now: () => number = Date.now) {
    if (state?.v !== 1 || !Array.isArray(state.records) || !Array.isArray(state.feed)) throw new SelfRegistryError("invalid_request", "not a registry state (v 1)");
    if (typeof state.origin !== "string" || !state.origin) throw new SelfRegistryError("invalid_request", "state needs an origin");
    const reg = ml_dsa44.keygen(hexToBytes(keys.registry_seed));
    this.registrySk = reg.secretKey;
    this.registryPublicKey = reg.publicKey;
    this.log = TransparencyLog.fromSeed(this.logStore, hexToBytes(keys.log_seed), state.origin, now);
    if (bytesToHex(this.registryPublicKey) === bytesToHex(this.log.publicKey)) throw new SelfRegistryError("invalid_request", "registry and log keys must differ");
    this.loaded = (async () => { for (const e of state.feed) await this.logStore.append(e); })();
  }

  /** A new empty state and fresh random seeds. */
  static create(owner: string, origin: string): { state: SelfRegistryState; keys: SelfRegistryKeys } {
    if (!owner.trim()) throw new SelfRegistryError("invalid_request", "owner is required");
    if (!/^[a-z0-9.-]+(?:\/[a-z0-9._-]+)+$/.test(origin)) throw new SelfRegistryError("invalid_request", "origin looks like example.com/revocations");
    const seed = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    return { state: { v: 1, owner: owner.trim(), origin, records: [], feed: [] }, keys: { registry_seed: seed(), log_seed: seed() } };
  }

  get logPublicKey(): Uint8Array { return this.log.publicKey; }

  list(): StoredKeyRecord[] { return this.state.records.map((r) => ({ ...r })); }

  get(keyId: string): StoredKeyRecord | null {
    const r = this.state.records.find((x) => x.key_id === keyId);
    return r ? { ...r } : null;
  }

  async add(input: AddKeyInput): Promise<StoredKeyRecord> {
    const alg: KeyAlgorithm = input.algorithm ?? "ML-DSA-44";
    if (!(alg in PK_SIZE)) throw new SelfRegistryError("invalid_request", `unknown algorithm ${alg}`);
    if (!(input.public_key instanceof Uint8Array) || input.public_key.length !== PK_SIZE[alg]) {
      throw new SelfRegistryError("invalid_request", `${alg} public key must be ${PK_SIZE[alg]} bytes`);
    }
    const agent = String(input.agent_id ?? "").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(agent)) throw new SelfRegistryError("invalid_request", "agent_id: 1 to 128 letters, digits, . _ : -");
    const days = input.lifetime_days ?? SELF_MAX_LIFETIME_DAYS;
    if (!Number.isFinite(days) || days <= 0 || days > SELF_MAX_LIFETIME_DAYS) throw new SelfRegistryError("invalid_request", `lifetime is 1 to ${SELF_MAX_LIFETIME_DAYS} days (spec 12.3)`);
    if (input.formats !== undefined && (alg === "X-Wing" || input.formats.length === 0)) throw new SelfRegistryError("invalid_request", "formats apply to signing keys only");
    if (input.suites !== undefined && (alg !== "X-Wing" || input.suites.length === 0 || !input.suites.every((s) => s >= 2 && s <= 5))) {
      throw new SelfRegistryError("invalid_request", "suites apply to X-Wing keys only, values 2 to 5");
    }
    const keyId = await sha256Hex(input.public_key);
    if (this.state.records.some((r) => r.key_id === keyId)) throw new SelfRegistryError("exists", "this key is already registered");
    const now = this.now();
    const rec: StoredKeyRecord = {
      key_id: keyId, public_key_b64: b64(input.public_key), algorithm: alg, agent_id: agent, owner: this.state.owner,
      registered_at: iso(now), expires_at: iso(now + days * DAY), revoked_at: null,
      ...(input.formats ? { formats: [...input.formats] } : {}),
      ...(input.suites ? { suites: [...input.suites] } : {}),
    };
    this.state.records.push(rec);
    return { ...rec };
  }

  /**
   * Rotation (spec 12.3): registers the new key for the same agent and shortens the old key's life to
   * at most `overlap_days` (default and maximum 7). The old key is not revoked, so nothing it signed
   * before is disowned; revoke it as well if it was stolen.
   */
  async rotate(oldKeyId: string, input: Omit<AddKeyInput, "agent_id"> & { overlap_days?: number }): Promise<{ added: StoredKeyRecord; old: StoredKeyRecord }> {
    const old = this.state.records.find((r) => r.key_id === oldKeyId);
    if (!old) throw new SelfRegistryError("not_found", "unknown key");
    if (old.revoked_at) throw new SelfRegistryError("invalid_request", "that key is revoked; add a new key instead");
    const overlap = input.overlap_days ?? SELF_MAX_OVERLAP_DAYS;
    if (!Number.isFinite(overlap) || overlap < 0 || overlap > SELF_MAX_OVERLAP_DAYS) throw new SelfRegistryError("invalid_request", `overlap is 0 to ${SELF_MAX_OVERLAP_DAYS} days (spec 12.3)`);
    const added = await this.add({ ...input, agent_id: old.agent_id, algorithm: input.algorithm ?? old.algorithm });
    const end = this.now() + overlap * DAY;
    if (end < Date.parse(old.expires_at)) old.expires_at = iso(end);
    return { added, old: { ...old } };
  }

  /**
   * Revocation (spec 12.4). The first call sets revoked_at to now and logs one feed entry.
   * On a revoked key, an earlier compromised_since logs a new entry (at most 3, within 7 days);
   * a later time is refused, the same time changes nothing.
   */
  revoke(keyId: string, opts: { compromised_since?: string; reason?: RevocationReason } = {}): Promise<{ record: StoredKeyRecord; logged: boolean }> {
    // One at a time, so two calls at once cannot both see the key as not yet revoked.
    const run = this.revoking.then(() => this.revokeOne(keyId, opts));
    this.revoking = run.catch(() => {});
    return run;
  }
  private revoking: Promise<unknown> = Promise.resolve();

  private async revokeOne(keyId: string, opts: { compromised_since?: string; reason?: RevocationReason }): Promise<{ record: StoredKeyRecord; logged: boolean }> {
    await this.loaded;
    const rec = this.state.records.find((r) => r.key_id === keyId);
    if (!rec) throw new SelfRegistryError("not_found", "unknown key");
    if (opts.reason !== undefined && !isRevocationReason(opts.reason)) throw new SelfRegistryError("invalid_request", "reason is superseded or compromised");
    const now = this.now();
    let since: string | undefined;
    if (opts.compromised_since !== undefined) {
      const t = ISO_TIME.test(opts.compromised_since) ? Date.parse(opts.compromised_since) : NaN;
      if (!Number.isFinite(t)) throw new SelfRegistryError("invalid_request", "compromised_since must be an ISO 8601 UTC time");
      if (t > now) throw new SelfRegistryError("invalid_request", "compromised_since may not be in the future");
      if (t < Date.parse(rec.registered_at)) throw new SelfRegistryError("invalid_request", "compromised_since may not be before registered_at");
      if (opts.reason === "superseded" && t < Date.parse(rec.revoked_at ?? iso(now))) {
        throw new SelfRegistryError("invalid_request", "a superseded key was not stolen; report it compromised to move compromised_since earlier");
      }
      since = iso(t);
    }
    if (!rec.revoked_at) {
      const at = iso(now);
      const cs = since ?? at;
      // Feed first: a key is never shown revoked without its entry.
      await this.appendEntry(revocationEntry(keyId, at, now, cs));
      rec.revoked_at = at;
      rec.compromised_since = cs;
      if (opts.reason) rec.revocation_reason = opts.reason;
      return { record: { ...rec }, logged: true };
    }
    const cut = revocationCutoff(rec);
    if (since !== undefined && cut !== null && Date.parse(since) > cut) throw new SelfRegistryError("invalid_request", `compromised_since can only move earlier than ${iso(cut)}; leave it out to keep that time`);
    if (opts.reason === "compromised") rec.revocation_reason = "compromised";
    if (since === undefined || (cut !== null && Date.parse(since) === cut)) return { record: { ...rec }, logged: false };
    if ((rec.compromise_corrections ?? 0) >= MAX_CORRECTIONS || now - Date.parse(rec.revoked_at) > CORRECTION_WINDOW_MS) {
      throw new SelfRegistryError("invalid_request", "compromised_since can no longer be corrected for this key");
    }
    await this.appendEntry(revocationEntry(keyId, rec.revoked_at, now, since));
    rec.compromised_since = since;
    rec.compromise_corrections = (rec.compromise_corrections ?? 0) + 1;
    return { record: { ...rec }, logged: true };
  }

  private async appendEntry(entry: unknown): Promise<void> {
    const s = jcs(entry);
    await this.logStore.append(s);
    this.state.feed.push(s);
  }

  /** The record signed for the lookup route, or null for an unknown key. */
  signedRecord(keyId: string): SignedRecord | null {
    const r = this.state.records.find((x) => x.key_id === keyId);
    return r ? signRecord(r, this.registrySk, this.now()) : null;
  }

  async feed(since: number, limit = 500): Promise<FeedResponse> {
    await this.loaded;
    return buildFeed(this.log, since, limit);
  }

  async consistency(from: number, to?: number): Promise<{ from: number; to: number; hashes: string[] }> {
    await this.loaded;
    const size = await this.log.size();
    const end = to ?? size;
    if (!Number.isSafeInteger(from) || from < 0 || !Number.isSafeInteger(end) || end < from || end > size) throw new SelfRegistryError("invalid_request", "need 0 <= from <= to <= size");
    return { from, to: end, hashes: await this.log.consistencyProof(from, end) };
  }

  /** The keys a verifier pins (trust.json `registry` and `revocation_log`). */
  trustKeys(): { registry: { public_key: string }; revocation_log: { public_key: string; origin: string; log_id: string } } {
    return {
      registry: { public_key: b64url(this.registryPublicKey) },
      revocation_log: { public_key: b64url(this.log.publicKey), origin: this.state.origin, log_id: logIdOf(this.log.publicKey) },
    };
  }

  /** Registry snapshot (spec 12.4.1): signed records for `signers` (default all) and the whole feed. */
  async snapshot(signers?: string[]): Promise<{ v: 1; signers: SignedRecord[]; revocation_feed: FeedResponse[] }> {
    const ids = signers ?? this.state.records.filter((r) => r.algorithm !== "X-Wing").map((r) => r.key_id);
    const recs = ids.map((id) => {
      const s = this.signedRecord(id);
      if (!s) throw new SelfRegistryError("not_found", `unknown key ${id}`);
      return s;
    });
    const pages: FeedResponse[] = [];
    let since = 0;
    for (;;) {
      const p = await this.feed(since);
      pages.push(p);
      if (p.entries.length === 0) break;
      since += p.entries.length;
    }
    return { v: 1, signers: recs, revocation_feed: pages };
  }

  /** Answers the read-only routes above; null for any other path. No route changes state. */
  async handle(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const path = url.pathname;
    const json = (body: unknown, status = 200, cache = "no-store") =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": cache, "Access-Control-Allow-Origin": "*" } });
    const known = path.startsWith("/api/vernot/public-keys/") || ["/api/vernot/revocations", "/api/vernot/revocations/consistency", "/api/vernot/trust-keys", "/api/vernot/snapshot"].includes(path);
    if (!known) return null;
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    try {
      if (path.startsWith("/api/vernot/public-keys/")) {
        const id = path.slice("/api/vernot/public-keys/".length);
        if (!/^[0-9a-f]{64}$/.test(id)) return json({ error: "invalid_request", message: "key_id must be 64 lowercase hex characters" }, 400);
        const s = this.signedRecord(id);
        // Signed records go stale after 5 minutes (spec 12.4); a 60 s cache keeps each one well inside that.
        return s ? json(s, 200, "public, max-age=60") : json({ error: "key_unknown" }, 404);
      }
      if (path === "/api/vernot/revocations") {
        const since = Number(url.searchParams.get("since") ?? "0");
        if (!Number.isSafeInteger(since) || since < 0) return json({ error: "invalid_request", message: "since must be a non-negative integer" }, 400);
        return json(await this.feed(since));
      }
      if (path === "/api/vernot/revocations/consistency") {
        const to = url.searchParams.get("to");
        return json(await this.consistency(Number(url.searchParams.get("from")), to === null ? undefined : Number(to)));
      }
      if (path === "/api/vernot/trust-keys") return json(this.trustKeys(), 200, "public, max-age=300");
      return json(await this.snapshot());
    } catch (e) {
      if (e instanceof SelfRegistryError) return json({ error: e.code, message: e.message }, e.code === "not_found" ? 404 : 400);
      return json({ error: "internal_error" }, 500);
    }
  }
}
