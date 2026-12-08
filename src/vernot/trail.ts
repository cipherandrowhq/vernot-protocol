/**
 * A signed, hash-chained record of what an agent did, for the framework drop-ins
 * (wrap/langchain.ts, wrap/openaiAgents.ts). Same records as the Python `vernot.trail`.
 *
 * Each tool call, tool result, handoff and final answer becomes one VERNOT message signed
 * by the agent's key. Every message carries the trail id, its sequence number and the
 * SHA-256 of the previous message's wire, so an edited, dropped or reordered record shows
 * up in verifyTrail. With a Stamper, each wire is also stamped into a receipt log.
 */
import { vernot as makeVernot, freshId, type Vernot, type VernotConfig, type AnyEnvelope } from "./sdk";
import { jcs, signedContent, fromEnvelope, type VernotEnvelope } from "./mcpEnvelope";
import { isSignedJ, verifySignedJ } from "./signedJ";
import { verifyVernot, StaticKeyResolver, type KeyRecord, type KeyResolver } from "./verifier";
import { bytesToHex } from "./codebook";
import type { Stamper, StampOutcome } from "./stampQueue";

export const TRAIL_KEY = "vernot_trail";
export type StampMode = "best_effort" | "required";
export type TrailKind = "tool_call" | "tool_result" | "handoff" | "agent_output";

export interface TrailRecord {
  trail: string;
  seq: number;
  kind: TrailKind;
  signed_at: string;
  wire_sha256: string;
  envelope: AnyEnvelope;
  /**
   * Redactable trails only: the values the signed message holds as salted digests, and the
   * salts. Not signed themselves; verifyTrail checks each value against its digest. Drop
   * both to share a trail (redactTrail).
   */
  values?: Record<string, unknown>;
  salts?: Record<string, string>;
  stamp?: { status: string; receipt?: unknown; id?: string; reason?: string };
}

export interface TrailOptions {
  /** Who the records are addressed to (an auditor's key_id). Default: the agent's own key_id. */
  to?: string;
  /** Stamp every record. Needs the binary format. */
  stamper?: Stamper;
  /**
   * "best_effort" (default): stamping runs beside the agent and never holds it up.
   * "required": each record waits for its receipt, and a failed stamp throws
   * `stamp_failed`, so the framework stops before the tool runs.
   */
  stamp?: StampMode;
  /** Called with each record once it is final (signed, and stamped if a stamper is set). */
  onRecord?: (rec: TrailRecord) => void | Promise<void>;
  trailId?: string;
  /**
   * Sign SHA-256 digests of arguments and outputs instead of the values, and keep the values
   * beside each record in `values`. Tool names, order and errors stay signed in the clear, so
   * a copy with the values removed still verifies (see redactTrail).
   */
  redactable?: boolean;
}

const te = new TextEncoder();
const sha256Hex = async (b: Uint8Array) => bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));

export const SALTED_DIGEST = "sha256-salted-jcs";

/**
 * The digest a redactable trail signs in place of a value: SHA-256 of a random 128-bit salt
 * (hex), ":" and the value's JCS form. The salt stays with the value, so a shared trail
 * without values cannot be checked against guesses (an amount, a path).
 */
export async function valueDigest(x: unknown, salt: string): Promise<{ vernot_digest: typeof SALTED_DIGEST; sha256: string }> {
  return { vernot_digest: SALTED_DIGEST, sha256: await sha256Hex(te.encode(`${salt}:${jcs(x)}`)) };
}

/** A copy of the records with every value and salt removed. It still verifies with verifyTrail. */
export function redactTrail(records: TrailRecord[]): TrailRecord[] {
  return records.map(({ values: _v, salts: _s, ...r }) => r);
}

/** The bytes a record's wire_sha256 covers: the binary wire, or the JCS of an SJ1 envelope. */
export function wireBytes(env: AnyEnvelope): Uint8Array {
  return isSignedJ(env) ? te.encode(jcs(env)) : fromEnvelope(env);
}

/** A JSON value for x: objects with toJSON become their JSON form, everything else plain JSON. */
export function jsonable(x: unknown): unknown {
  if (x === undefined) return null;
  return JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) ?? "null");
}

export class StampFailedError extends Error {
  readonly code = "stamp_failed";
  constructor(reason: string) { super(`stamp_failed: ${reason}`); }
}

export class Trail {
  readonly v: Vernot;
  readonly to: string;
  readonly trailId: string;
  readonly stampMode: StampMode;
  readonly stamper?: Stamper;
  readonly records: TrailRecord[] = [];
  private seq = 0;
  private prev = "";
  private chain: Promise<unknown> = Promise.resolve();
  private background: Promise<unknown>[] = [];
  private open = new Map<unknown, string>();

  constructor(v: Vernot | VernotConfig, private readonly opts: TrailOptions = {}) {
    this.v = "sign" in v ? v : makeVernot(v);
    this.to = opts.to ?? this.v.config.identity.keyId;
    this.trailId = opts.trailId ?? freshId("trail");
    this.stampMode = opts.stamp ?? "best_effort";
    this.stamper = opts.stamper;
    if (this.stampMode !== "best_effort" && this.stampMode !== "required") throw new TypeError("stamp must be best_effort or required");
    if (opts.stamper && (this.v.config.format ?? "binary") !== "binary") throw new TypeError("stamping needs the binary format");
  }

  /**
   * Records a tool call. `key` is the framework's id for this call, used to pair the result.
   * `meta` is signed into the record's metadata (for example what a proxy checked).
   */
  call(key: unknown, name: string, args: unknown, meta: Record<string, unknown> = {}): Promise<TrailRecord> {
    let a = jsonable(args);
    if (!a || typeof a !== "object" || Array.isArray(a)) a = { input: a };
    const vid = freshId("call");
    this.open.set(key, vid);
    return this.append("tool_call", { name: String(name), arguments: a }, ["arguments"], meta, vid);
  }

  /** Records the result of the call recorded under `key`. */
  result(key: unknown, output: unknown, isError = false, meta: Record<string, unknown> = {}): Promise<TrailRecord> {
    const callId = this.open.get(key);
    this.open.delete(key);
    return this.append("tool_result", { output: jsonable(output), isError }, ["output"], { ...meta, ...(callId ? { in_reply_to: callId } : {}) }, freshId("res"));
  }

  handoff(fromAgent: string, toAgent: string): Promise<TrailRecord> {
    return this.append("handoff", { from: String(fromAgent), to: String(toAgent) }, null, {}, freshId("handoff"));
  }

  /** Records an agent's final answer. */
  output(output: unknown, agent = ""): Promise<TrailRecord> {
    const body: Record<string, unknown> = { output: jsonable(output) };
    if (agent) body.agent = agent;
    return this.append("agent_output", body, ["output"], {}, freshId("out"));
  }

  /** Waits for every record and background stamp started so far. */
  async flush(): Promise<void> {
    await this.chain.catch(() => {});
    const bg = this.background;
    this.background = [];
    await Promise.allSettled(bg);
  }

  /**
   * Records are signed one at a time, in the order the framework reported them. `secret`
   * names the body fields a redactable trail signs as digests; null means never digest.
   */
  private append(kind: TrailKind, body: Record<string, unknown>, secret: string[] | null, meta: Record<string, unknown>, vid: string): Promise<TrailRecord> {
    const run = this.chain.catch(() => {}).then(async () => {
      const seq = this.seq, prev = this.prev;
      const signedAt = new Date(this.v.config.now?.() ?? Date.now()).toISOString();
      let content: string, values: Record<string, unknown> | undefined, salts: Record<string, string> | undefined;
      if (this.opts.redactable && secret) {
        const signed = { ...body };
        values = {};
        salts = {};
        for (const k of secret) {
          salts[k] = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
          values[k] = body[k];
          signed[k] = await valueDigest(body[k], salts[k]);
        }
        content = jcs(signed);
      } else {
        content = secret ? await signedContent(jcs(body)) : jcs(body);
      }
      const env = await this.v.sign({
        id: vid, type: kind, content, confidence: null, timestamp: signedAt, signature: "",
        metadata: { ...meta, [TRAIL_KEY]: { id: this.trailId, seq, prev } },
      }, this.to);
      const wire_sha256 = await sha256Hex(wireBytes(env));
      this.seq = seq + 1;
      this.prev = wire_sha256;
      const rec: TrailRecord = { trail: this.trailId, seq, kind, signed_at: signedAt, wire_sha256, envelope: env, ...(values ? { values, salts } : {}) };
      if (this.stamper && this.stampMode === "required") {
        const out = await this.stamper.stamp(wireBytes(env));
        rec.stamp = stampJson(out);
        await this.keep(rec);
        if (out.status !== "stamped") throw new StampFailedError(rec.stamp.reason ?? out.status);
      } else if (this.stamper) {
        // Stamps finish in order, then each record is kept.
        const prevBg = this.background[this.background.length - 1] ?? Promise.resolve();
        this.background.push(prevBg.then(async () => {
          try { rec.stamp = stampJson(await this.stamper!.stamp(wireBytes(env as VernotEnvelope))); }
          catch (e) { rec.stamp = { status: "error", reason: (e as Error).message }; }
          await this.keep(rec);
        }));
      } else {
        await this.keep(rec);
      }
      return rec;
    });
    this.chain = run;
    return run;
  }

  private async keep(rec: TrailRecord): Promise<void> {
    this.records.push(rec);
    await this.opts.onRecord?.(rec);
  }
}

function stampJson(out: StampOutcome): NonNullable<TrailRecord["stamp"]> {
  switch (out.status) {
    case "stamped": return { status: out.status, receipt: out.receipt };
    case "pending": return { status: out.status, id: out.id, reason: out.reason };
    case "rejected": return { status: out.status, reason: out.reason };
    case "cap_reached": return { status: out.status, reason: out.message ?? "cap_reached" };
    case "queue_full": return { status: out.status, id: out.id };
  }
}

export interface TrailReport {
  ok: boolean;
  records: number;
  problems: string[];
  /** Signed ids of calls with no result. */
  unansweredCalls: string[];
  signer: string;
}

/** Parses a JSONL trail file's text. */
export function parseTrail(text: string): TrailRecord[] {
  return text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as TrailRecord);
}

/**
 * Checks every signature, the chain (sequence and previous hash) and the call/result pairing.
 * Archive mode: no replay window, and the key must be active now (or at `trustedTime`),
 * so a trail signed by a key that was later revoked no longer verifies.
 */
export async function verifyTrail(records: TrailRecord[], peers: KeyRecord[] | KeyResolver, opts: { to?: string } = {}): Promise<TrailReport> {
  const resolver = Array.isArray(peers) ? new StaticKeyResolver(peers) : peers;
  const recs = [...records].sort((a, b) => (a.seq ?? -1) - (b.seq ?? -1));
  const rep: TrailReport = { ok: false, records: recs.length, problems: [], unansweredCalls: [], signer: "" };
  let trailId: string | undefined, prev = "", signer = "";
  const seen = new Set<string>();
  const calls = new Map<string, boolean>();
  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i];
    const where = `record ${rec.seq}`;
    if (rec.seq !== i) { rep.problems.push(`${where}: expected seq ${i} (record missing or duplicated)`); break; }
    const env = rec.envelope as unknown as { key_id?: string };
    let wireHash: string;
    try { wireHash = await sha256Hex(wireBytes(rec.envelope)); } catch { rep.problems.push(`${where}: unreadable envelope`); break; }
    const vo = { mode: "archive" as const, resolver, recipientKeyIds: [opts.to ?? env?.key_id ?? ""] };
    const r = isSignedJ(rec.envelope) ? await verifySignedJ(rec.envelope, vo) : await verifyVernot(fromEnvelope(rec.envelope), vo);
    if (!r.verified) { rep.problems.push(`${where}: ${r.rejectReason ?? "not verified"}`); break; }
    const m = r.msg;
    const meta = (m.metadata[TRAIL_KEY] ?? {}) as { id?: string; seq?: number; prev?: string };
    trailId ??= meta.id;
    signer ||= r.keyId;
    if (r.keyId !== signer) rep.problems.push(`${where}: signed by a different key`);
    if (m.timestamp !== rec.signed_at || m.type !== rec.kind) rep.problems.push(`${where}: record fields do not match the signed message`);
    if (meta.id !== trailId || meta.id !== rec.trail) rep.problems.push(`${where}: belongs to another trail`);
    if (meta.seq !== i) rep.problems.push(`${where}: signed seq is ${meta.seq}`);
    if (meta.prev !== prev) rep.problems.push(`${where}: does not follow the previous record`);
    if (rec.wire_sha256 !== wireHash) rep.problems.push(`${where}: wire_sha256 does not match the envelope`);
    if (rec.values !== undefined) {
      const bad = await valuesProblem(rec.values, rec.salts, m.content);
      if (bad) rep.problems.push(`${where}: ${bad}`);
    }
    if (seen.has(m.id)) rep.problems.push(`${where}: message id used twice`);
    seen.add(m.id);
    if (m.type === "tool_call") calls.set(m.id, false);
    else if (m.type === "tool_result") {
      const ref = m.metadata.in_reply_to as string;
      if (!calls.has(ref)) rep.problems.push(`${where}: result for a call that is not in the trail`);
      else if (calls.get(ref)) rep.problems.push(`${where}: second result for one call`);
      else calls.set(ref, true);
    }
    prev = wireHash;
  }
  rep.signer = signer;
  rep.unansweredCalls = [...calls].filter(([, done]) => !done).map(([id]) => id);
  rep.ok = rep.problems.length === 0;
  return rep;
}

/** Why a record's kept values do not match the digests its signed content holds, or null. */
async function valuesProblem(values: unknown, salts: unknown, content: string): Promise<string | null> {
  if (!values || typeof values !== "object" || Array.isArray(values)) return "values is not an object";
  const salt = (k: string) => (salts && typeof salts === "object" ? (salts as Record<string, unknown>)[k] : undefined);
  let signed: Record<string, unknown>;
  try { signed = JSON.parse(content) as Record<string, unknown>; } catch { return "values given for a record that signs no digests"; }
  for (const [k, v] of Object.entries(values as Record<string, unknown>)) {
    const d = signed?.[k] as { vernot_digest?: unknown } | undefined;
    if (!d || typeof d !== "object" || d.vernot_digest !== SALTED_DIGEST) return `values.${k} is not signed as a digest`;
    const s = salt(k);
    if (typeof s !== "string" || !/^[0-9a-f]{32}$/.test(s)) return `values.${k} has no salt`;
    let want: Awaited<ReturnType<typeof valueDigest>>;
    try { want = await valueDigest(v, s); } catch { return `values.${k} is not JSON`; }
    if (jcs(d) !== jcs(want)) return `values.${k} does not match its signed digest`;
  }
  return null;
}
