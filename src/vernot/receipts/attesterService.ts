/**
 * The attester as a separate worker (workers/vernot-attester), and the client
 * the receipt log uses to reach it over a service binding (PRO-06 residual).
 *
 * The attester worker holds only the attester key and the registry PUBLIC key.
 * It resolves the signer from a signed registry record (registryAuthority.ts)
 * that the caller passes in, fresh within 5 minutes, so it needs no binding back.
 */
import { checkKeyCustody, custodyExt, CUSTODY_MEMBER_PREFIX } from "../custody";
import { kmsSignerFromEnv, type KmsEnv } from "../kms/env";
import { KeySignerError } from "../kms/mlDsaSigner";
import { fromB64url } from "../mcpEnvelope";
import { verifySignedRecord, type SignedRecord } from "../registryAuthority";
import type { KeyRecord, KeyResolver } from "../verifier";
import { inspectWire, type SignedAttestation } from "./attestation";
import type { ExtValue } from "./attestation";
import { AttestError, attestCore, attestBatchCore, type AttestContext, type Attester, type AttesterTiming, type BatchAttestation, type BatchContext, type SigningKey } from "./attester";
import { ATTEST_BATCH_MAX } from "./attestation";

/** Largest wire the attester accepts. */
export const ATTEST_WIRE_MAX_BYTES = 2 * 1024 * 1024;

export interface AttestRequest {
  wire: Uint8Array;
  log_id: string;
  log_index: number;
  not_before: string | null;
  /** Signed registry record for the wire's signer key. */
  signer_record: SignedRecord | null;
  /** Members to sign into the attestation's `ext` (spec 10.4). */
  ext?: Record<string, ExtValue>;
}

export type AttestResponse = { ok: true; signed: SignedAttestation } | { ok: false; code: string };

/** Secrets of the attester worker. Keys are base64url. */
export interface AttesterWorkerEnv extends KmsEnv {
  VERNOT_ATTESTER_PK?: string;
  VERNOT_ATTESTER_SK?: string;
  /** AWS KMS key (id, ARN or alias) holding the attester key. When set, VERNOT_ATTESTER_SK is not read. */
  VERNOT_ATTESTER_KMS_KEY_ID?: string;
  VERNOT_REGISTRY_PK?: string;
}

/** A batch: one wire and its signer's signed registry record per item. */
export interface AttestBatchRequest {
  items: { wire: Uint8Array; signer_record: SignedRecord | null; ext?: Record<string, ExtValue> }[];
  log_id: string;
  first_index: number;
  not_before: string | null;
}

export type AttestBatchResponse = { ok: true; batch: BatchAttestation } | { ok: false; code: string };

class NotConfigured extends Error {}

/** The worker's signing key, from env: a KMS key when VERNOT_ATTESTER_KMS_KEY_ID is set, else the local secret. */
function attesterKey(env: AttesterWorkerEnv, fetchImpl?: typeof fetch): SigningKey {
  if (!env.VERNOT_ATTESTER_PK || !(env.VERNOT_ATTESTER_SK || env.VERNOT_ATTESTER_KMS_KEY_ID) || !env.VERNOT_REGISTRY_PK) throw new NotConfigured();
  const publicKey = fromB64url(env.VERNOT_ATTESTER_PK);
  let signer;
  try { signer = kmsSignerFromEnv(env.VERNOT_ATTESTER_KMS_KEY_ID, publicKey, env, fetchImpl); } catch { throw new NotConfigured(); }
  return signer ? { publicKey, signer } : { publicKey, secretKey: fromB64url(env.VERNOT_ATTESTER_SK!) };
}

function errorCode(e: unknown): string {
  if (e instanceof NotConfigured) return "attester_not_configured";
  if (e instanceof KeySignerError) return e.code === "kms_unavailable" ? "attester_unavailable" : "attester_key_error";
  return e instanceof AttestError ? e.code : "attester_error";
}

/**
 * The attester signs custody members only as the registry signed them: a log that asks for others gets the
 * key treated as unknown. Leaving them out is allowed, because an owner may hide them.
 */
function custodyChecked(rec: KeyRecord | null, ext: Record<string, ExtValue> | undefined): KeyRecord | null {
  const asked = Object.entries(ext ?? {}).filter(([k]) => k.startsWith(CUSTODY_MEMBER_PREFIX));
  if (!asked.length) return rec;
  const real = custodyExt(rec?.vernot_custody) ?? {};
  return asked.length === Object.keys(real).length && asked.every(([k, v]) => real[k] === v) ? rec : null;
}

/** The attester worker's single-wire operation. Never throws: refusals come back as codes. */
export async function handleAttestRequest(req: AttestRequest, env: AttesterWorkerEnv, nowMs = Date.now(), fetchImpl?: typeof fetch): Promise<AttestResponse> {
  try {
    const keyPair = attesterKey(env, fetchImpl);
    if (!req || !(req.wire instanceof Uint8Array) || req.wire.length > ATTEST_WIRE_MAX_BYTES) return { ok: false, code: "invalid_request" };
    if (req.not_before !== null && typeof req.not_before !== "string") return { ok: false, code: "invalid_request" };
    const registryPk = fromB64url(env.VERNOT_REGISTRY_PK!);
    const sr = req.signer_record;
    const resolver: KeyResolver = { resolve: async (id) => custodyChecked(sr ? await verifySignedRecord(sr, registryPk, id, nowMs) : null, req.ext) };
    const ctx: AttestContext = { logId: req.log_id, logIndex: req.log_index, notBefore: req.not_before };
    return { ok: true, signed: await attestCore(req.wire, ctx, { resolver, keyPair, nowMs }, req.ext) };
  } catch (e) {
    return { ok: false, code: errorCode(e) };
  }
}

/** The attester worker's batch operation: one signature for every accepted wire. Never throws. */
export async function handleAttestBatchRequest(req: AttestBatchRequest, env: AttesterWorkerEnv, nowMs = Date.now(), fetchImpl?: typeof fetch): Promise<AttestBatchResponse> {
  try {
    const keyPair = attesterKey(env, fetchImpl);
    if (!req || !Array.isArray(req.items) || req.items.length < 1 || req.items.length > ATTEST_BATCH_MAX) return { ok: false, code: "invalid_request" };
    if (!req.items.every((it) => it && it.wire instanceof Uint8Array && it.wire.length <= ATTEST_WIRE_MAX_BYTES)) return { ok: false, code: "invalid_request" };
    if (req.not_before !== null && typeof req.not_before !== "string") return { ok: false, code: "invalid_request" };
    const registryPk = fromB64url(env.VERNOT_REGISTRY_PK!);
    // Each wire is judged only against its own signed record. A record many wires share is verified once.
    const verified = new Map<string, Promise<KeyRecord | null>>();
    const verifyOnce = (sr: SignedRecord, id: string) => {
      const k = `${id}|${sr.issued_at}|${sr.signature}`;
      let p = verified.get(k);
      if (!p) verified.set(k, p = verifySignedRecord(sr, registryPk, id, nowMs));
      return p;
    };
    const resolvers: KeyResolver[] = req.items.map((it) => ({ resolve: async (id) => custodyChecked(it.signer_record ? await verifyOnce(it.signer_record, id) : null, it.ext) }));
    const batch = await attestBatchCore(req.items.map((it) => it.wire), { logId: req.log_id, firstIndex: req.first_index, notBefore: req.not_before },
      { resolver: { resolve: () => null }, keyPair, nowMs }, resolvers, req.items.map((it) => it.ext));
    return { ok: true, batch };
  } catch (e) {
    return { ok: false, code: errorCode(e) };
  }
}

/** The service binding's RPC surface (the attester worker's default entrypoint). */
export interface AttesterBinding {
  attest(req: AttestRequest): Promise<AttestResponse>;
  attestBatch?(req: AttestBatchRequest): Promise<AttestBatchResponse>;
}

/**
 * Attester reached over the VERNOT_ATTESTER service binding. Fails closed when
 * the binding is missing. The log still checks every answer against publicKey.
 */
export class ServiceAttester implements Attester {
  /** Signer keys from the log side's own signed records, for the log's signature check (R3S-01). */
  readonly signerResolver: KeyResolver = { resolve: async (id) => keyRecordOf(await this.signedRecord(id).catch(() => null)) };
  lastBatchTiming?: AttesterTiming;

  constructor(
    private binding: AttesterBinding | undefined,
    readonly publicKey: Uint8Array,
    /** Fresh signed registry record for a signer key, or null if unknown. */
    private signedRecord: (keyId: string) => Promise<SignedRecord | null>,
  ) {}

  /** The members to ask for: the caller's, plus where the signer key is held when its record says so. */
  async extFor(wire: Uint8Array, ext?: Record<string, ExtValue>): Promise<Record<string, ExtValue> | undefined> {
    let id: string;
    try { id = inspectWire(wire).signerKeyId; } catch { return ext; }
    const c = (await this.signedRecord(id).catch(() => null))?.record.vernot_custody;
    const own = checkKeyCustody(c) ? custodyExt(c) : undefined;
    return own ? { ...ext, ...own } : ext;
  }

  async attest(wire: Uint8Array, ctx: AttestContext, ext?: Record<string, ExtValue>): Promise<SignedAttestation> {
    if (!this.binding) throw new AttestError("attester_unavailable");
    let signerKeyId: string;
    try { signerKeyId = inspectWire(wire).signerKeyId; } catch (e) { throw new AttestError((e as Error).message.split(":")[0]); }
    const signer_record = await this.signedRecord(signerKeyId);
    let res: AttestResponse;
    try {
      res = await this.binding.attest({ wire, log_id: ctx.logId, log_index: ctx.logIndex, not_before: ctx.notBefore, signer_record, ...(ext ? { ext } : {}) });
    } catch { throw new AttestError("attester_unavailable"); }
    if (!res || res.ok !== true) throw new AttestError(typeof res?.code === "string" ? res.code : "attester_error");
    return res.signed;
  }

  async attestBatch(wires: Uint8Array[], ctx: BatchContext, exts?: (Record<string, ExtValue> | undefined)[]): Promise<BatchAttestation> {
    if (!this.binding?.attestBatch) throw new AttestError("attester_unavailable");
    const t0 = Date.now();
    const items = await Promise.all(wires.map(async (wire, k) => {
      let id: string | null = null;
      try { id = inspectWire(wire).signerKeyId; } catch { id = null; }
      // An unknown key refuses that item only; our own signing outage refuses the batch as retryable.
      return { wire, signer_record: id ? await this.signedRecord(id).catch((e) => { if (e instanceof AttestError) throw e; return null; }) : null, ...(exts?.[k] ? { ext: exts[k] } : {}) };
    }));
    const t1 = Date.now();
    let res: AttestBatchResponse;
    try {
      res = await this.binding.attestBatch({ items, log_id: ctx.logId, first_index: ctx.firstIndex, not_before: ctx.notBefore });
    } catch { throw new AttestError("attester_unavailable"); }
    this.lastBatchTiming = { records_ms: t1 - t0, call_ms: Date.now() - t1 };
    if (!res || res.ok !== true) throw new AttestError(typeof res?.code === "string" ? res.code : "attester_error");
    return res.batch;
  }
}

/** The key record inside a log-side signed record, without re-checking the registry signature. */
function keyRecordOf(sr: SignedRecord | null): KeyRecord | null {
  const r = sr?.record;
  if (!r || typeof r.public_key !== "string") return null;
  try {
    return {
      key_id: r.key_id, public_key: fromB64url(r.public_key), algorithm: r.algorithm, agent_id: r.agent_id, owner: r.owner,
      registered_at: r.registered_at, expires_at: r.expires_at, revoked_at: r.revoked_at,
      ...(r.compromised_since ? { compromised_since: r.compromised_since } : {}),
      ...(r.formats ? { formats: [...r.formats] } : {}),
    };
  } catch { return null; }
}
