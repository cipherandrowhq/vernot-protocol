/**
 * Gateway stamping: sends every envelope the gateway signs to a VERNOT stamp service
 * (POST /v1/stamp) and keeps the receipt it gets back, keyed by the wire's SHA-256.
 *
 * best_effort (default): the message goes out at once; stamping runs beside it, with retries
 * on 503. required: the gateway waits for the receipt and refuses to send what it could not stamp.
 *
 * blind (spec 10.4.1, the default): send key_id, mu and the signature instead of the wire, so no
 * message content leaves the gateway. The receipt then proves who signed which digest, and when.
 * blind: false sends the full wire; the account must have opted in to full stamps.
 */
import type { Receipt } from "../receipts/attestation";
import { fromB64url } from "../mcpEnvelope";
import { bytesToHex } from "../codebook";
import { blindDigestHex, blindStampRequest, parseBlindRequest } from "../receipts/blind";

export type StampMode = "best_effort" | "required";

export interface StampRecord {
  /** hex SHA-256 of the wire. The lookup key (GET /v1/receipts/<it>), for full and blind stamps. */
  message_sha256: string;
  /** Sent as a blind request: the receipt's attestation holds SHA-256 of mu instead. */
  blind?: true;
  status: "stamped" | "rejected" | "failed";
  receipt?: Receipt;
  /** Why a stamp was rejected or failed: the service's reject_reason or error code. */
  reason?: string;
  at: string;
}

export interface ReceiptStore {
  put(rec: StampRecord): void | Promise<void>;
  get(messageSha256: string): StampRecord | undefined | Promise<StampRecord | undefined>;
}

export interface StampConfig {
  /** Full stamp endpoint, e.g. https://<vernot cloud>/v1/stamp. */
  url: string;
  /** VERNOT Cloud API key, sent as x-api-key. */
  apiKey: string;
  mode?: StampMode;
  /** Where receipts go. Default: memory, newest 10,000. */
  store?: ReceiptStore;
  /** Per-attempt timeout. Default 10 s. */
  timeoutMs?: number;
  /** Attempts on 503 or network errors. Default 3. */
  attempts?: number;
  /** Send blind requests (spec 10.4.1). Default true; false sends full wires. A route's `blind` overrides it. */
  blind?: boolean;
  /** Called once per stamp with its final record. */
  onResult?: (rec: StampRecord) => void;
}

/** Bounded in-memory receipt store. */
export function memoryReceiptStore(max = 10_000): ReceiptStore {
  const m = new Map<string, StampRecord>();
  return {
    put: (r) => { m.delete(r.message_sha256); m.set(r.message_sha256, r); while (m.size > max) m.delete(m.keys().next().value!); },
    get: (id) => m.get(id),
  };
}

interface EnvelopeLike { vernot: 1; format: string; key_id: string; wire: string }

const isEnvelope = (x: unknown): x is EnvelopeLike =>
  !!x && typeof x === "object" && (x as EnvelopeLike).vernot === 1 &&
  typeof (x as EnvelopeLike).wire === "string" && typeof (x as EnvelopeLike).key_id === "string" && typeof (x as EnvelopeLike).format === "string";

/** Envelopes signed by `keyId` anywhere inside a JSON value (MCP _meta, A2A metadata, JSON route wires). */
export function ownEnvelopes(value: unknown, keyId: string, out: EnvelopeLike[] = [], depth = 0): EnvelopeLike[] {
  if (depth > 32 || value === null || typeof value !== "object") return out;
  if (isEnvelope(value)) { if (value.key_id === keyId) out.push(value); return out; }
  for (const v of Array.isArray(value) ? value : Object.values(value)) ownEnvelopes(v, keyId, out, depth + 1);
  return out;
}

/** Binary wires only: the stamp service takes NQ, NQ2 to NQ6 and BQE, not the JSON form. */
const STAMPABLE = new Set(["NQ", "NQ2", "NQ3", "NQ4", "NQ5", "NQ6", "BQE"]);
export const stampable = (e: { format: string }) => STAMPABLE.has(e.format);

async function sha256Hex(b: Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class GatewayStamper {
  readonly mode: StampMode;
  readonly store: ReceiptStore;
  private pending = new Set<Promise<unknown>>();

  constructor(private cfg: StampConfig, private doFetch: typeof fetch, private nowIso: () => string, private signerPublicKey: Uint8Array) {
    let u: URL;
    try { u = new URL(cfg.url); } catch { throw new Error("gateway: stamp.url is not a URL"); }
    if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) {
      throw new Error("gateway: stamp.url must be https (http only for localhost)");
    }
    if (!cfg.apiKey) throw new Error("gateway: stamp.apiKey is not set");
    if (cfg.mode && cfg.mode !== "best_effort" && cfg.mode !== "required") throw new Error("gateway: stamp.mode must be best_effort or required");
    this.mode = cfg.mode ?? "best_effort";
    this.store = cfg.store ?? memoryReceiptStore();
  }

  /** Stamps one wire (base64url) and stores the outcome. Never throws. */
  stamp(wireB64: string, blind = this.cfg.blind !== false): Promise<StampRecord> {
    return this.track(this.run(wireB64, blind));
  }

  /** Counts background work (reading a response copy) as in flight until it settles. */
  track<T>(p: Promise<T>): Promise<T> {
    const q = p as Promise<unknown>;
    this.pending.add(q);
    void q.catch(() => {}).finally(() => this.pending.delete(q));
    return p;
  }

  /** Waits for every stamp in flight (tests, shutdown). */
  async drain(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  /**
   * Stamps every stampable envelope `keyId` signed inside `value`. required mode: resolves to
   * the first failure, or null when all were stamped. best_effort: starts them and returns null.
   */
  async stampAll(value: unknown, keyId: string, blind?: boolean): Promise<StampRecord | null> {
    const envs = ownEnvelopes(value, keyId).filter(stampable);
    const runs = envs.map((e) => this.stamp(e.wire, blind ?? this.cfg.blind !== false));
    if (this.mode !== "required") return null;
    for (const r of await Promise.all(runs)) if (r.status !== "stamped") return r;
    return null;
  }

  private async run(wireB64: string, blind: boolean): Promise<StampRecord> {
    let wire: Uint8Array;
    try { wire = fromB64url(wireB64); } catch { return this.finish({ message_sha256: "", status: "failed", reason: "bad_wire", at: this.nowIso() }); }
    const sha = await sha256Hex(wire);
    const base = { message_sha256: sha, ...(blind ? { blind: true as const } : {}) };
    // What the stamp service must have attested: the wire's hash, or SHA-256 of mu when blind.
    let send = wire, expect = sha;
    if (blind) {
      try { send = blindStampRequest(wire, this.signerPublicKey); } catch (e) {
        return this.finish({ ...base, status: "failed", reason: (e as Error).message.split(":")[0], at: this.nowIso() });
      }
      expect = blindDigestHex(parseBlindRequest(send).mu);
    }
    const attempts = Math.max(1, this.cfg.attempts ?? 3);
    let reason = "unavailable";
    for (let i = 0; i < attempts; i++) {
      let res: Response;
      try {
        res = await this.doFetch(this.cfg.url, {
          method: "POST", body: send,
          headers: { "content-type": "application/octet-stream", "x-api-key": this.cfg.apiKey },
          signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10_000),
        });
      } catch { reason = "stamp_unreachable"; if (i + 1 < attempts) await sleep(250 * 2 ** i); continue; }
      let body: { stamped?: boolean; receipt?: Receipt; reject_reason?: string; error?: string } = {};
      try { body = (await res.json()) as typeof body; } catch { /* handled below */ }
      if (res.status === 200 && body.stamped === true && body.receipt) {
        // The service must have stamped this wire and no other.
        if (body.receipt.attestation?.message_sha256 !== expect) return this.finish({ ...base, status: "failed", reason: "receipt_mismatch", at: this.nowIso() });
        return this.finish({ ...base, status: "stamped", receipt: body.receipt, at: this.nowIso() });
      }
      if (res.status === 422) return this.finish({ ...base, status: "rejected", reason: body.reject_reason ?? "rejected", at: this.nowIso() });
      if (res.status === 503 || res.status === 429) {
        reason = body.error ?? "unavailable";
        const ra = Number(res.headers.get("retry-after"));
        if (i + 1 < attempts) await sleep(Math.min(5_000, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 250 * 2 ** i));
        continue;
      }
      // 401 bad key, 402 cap reached, 403 paused, 400 bad request: retrying will not help.
      return this.finish({ ...base, status: "failed", reason: body.error ?? `http_${res.status}`, at: this.nowIso() });
    }
    return this.finish({ ...base, status: "failed", reason, at: this.nowIso() });
  }

  private async finish(rec: StampRecord): Promise<StampRecord> {
    if (rec.message_sha256) { try { await this.store.put(rec); } catch { /* the stamp result still goes to onResult */ } }
    try { this.cfg.onResult?.(rec); } catch { /* never let a callback break traffic */ }
    return rec;
  }
}
