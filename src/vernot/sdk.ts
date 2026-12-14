/**
 * High-level VERNOT API for the MCP and A2A wrappers: one identity, one set of trusted
 * peers. The wire is signed binary by default (NQ2, or NQ4 for a hybrid identity), carried
 * in the JSON envelope of spec 6.3. `format: "json"` sends readable signed JSON (SJ1)
 * instead. Either way a verified message comes back as VERNOT-J for models and people.
 */
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import type { VernotJ } from "./core";
import { encodeVernotNQ2, encodeVernotNQ2With, encodeVernotNQ4, encodeVernotNQLevel, NQ2_BROADCAST } from "./encoderNQ";
import { ML_DSA_LEVELS, isHigherMlDsa, type HigherMlDsa } from "./mlDsaLevels";
import type { MlDsa44KeySigner } from "./kms/mlDsaSigner";
import { compositeKeygen } from "./composite";
import { signJ, verifySignedJ, isSignedJ, type SignedJ, type SjAlg } from "./signedJ";
import { verifyVernot, StaticKeyResolver, keyRecordProblem, type KeyRecord, type KeyResolver, type VerifyResult } from "./verifier";
import { toEnvelope, fromEnvelope, b64url, fromB64url, type VernotEnvelope, type EnvelopeFormat } from "./mcpEnvelope";
import { ReplayGuard } from "./replayGuard";
import { bytesToHex, TYPE_MAP } from "./codebook";
import { jcs } from "./jcs";
import { signBatch, verifyBatchMessage, StreamSigner, StreamReceiver, type BatchResult } from "./batchStream";
import { encodeVernotBQE } from "./encoderBQE";
import { encodeChain, DELEGATION_META_KEY, type DelegationGrant } from "./delegation";
import { encodeProvenance, MODEL_META_KEY, type ModelProvenance } from "./provenance";

export { NQ2_BROADCAST };

export interface VernotIdentity {
  alg: SjAlg;
  keyId: string;
  publicKey: Uint8Array;
  /** Empty for a KMS/HSM identity: the secret never enters this process. */
  secretKey: Uint8Array;
  /** Set for a KMS/HSM identity (see kmsIdentity). Signs NQ2 and SJ1; not yet BQE, batch or stream. */
  keySigner?: MlDsa44KeySigner;
}

async function sha256Hex(b: Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
}

/**
 * A new signing identity. Default ML-DSA-44. `hybrid: true` gives an ML-DSA-44 + Ed25519
 * composite key (RFC 10073): it signs NQ4 on the binary wire and SJ1 as JSON.
 */
export async function createIdentity(opts: { hybrid?: boolean; seed?: Uint8Array; alg?: "ML-DSA-44" | HigherMlDsa } = {}): Promise<VernotIdentity> {
  if (opts.alg !== undefined && opts.alg !== "ML-DSA-44") {
    // Optional higher levels (spec 8.8): sign NQ5/NQ6 and SJ1 only.
    if (opts.hybrid || !isHigherMlDsa(opts.alg)) throw new TypeError(`createIdentity: unknown alg ${String(opts.alg)}`);
    const k = ML_DSA_LEVELS[opts.alg].noble.keygen(opts.seed);
    return { alg: opts.alg, keyId: await sha256Hex(k.publicKey), publicKey: k.publicKey, secretKey: k.secretKey };
  }
  if (opts.hybrid) {
    const k = compositeKeygen(opts.seed);
    return { alg: "MLDSA44-Ed25519", keyId: await sha256Hex(k.publicKey), publicKey: k.publicKey, secretKey: k.secretKey };
  }
  const k = ml_dsa44.keygen(opts.seed);
  return { alg: "ML-DSA-44", keyId: await sha256Hex(k.publicKey), publicKey: k.publicKey, secretKey: k.secretKey };
}

/**
 * An ML-DSA-44 identity whose secret key stays in a KMS or HSM, for example
 * `kmsIdentity(await awsKmsSigner({ keyId: "alias/my-agent", region, credentials }))`.
 */
export async function kmsIdentity(signer: MlDsa44KeySigner): Promise<VernotIdentity> {
  return { alg: "ML-DSA-44", keyId: await sha256Hex(signer.publicKey), publicKey: signer.publicKey, secretKey: new Uint8Array(0), keySigner: signer };
}

const kmsUnsupported = (what: string) => new Error(`${what} is not supported with a KMS/HSM identity yet`);
const levelUnsupported = (alg: string, what: string) => new Error(`${what} is not supported with an ${alg} identity yet (spec 8.8)`);

/** The registry record to give peers for this identity (public half only). */
export function publicRecord(id: VernotIdentity, agentId = "", owner = ""): KeyRecord {
  return {
    key_id: id.keyId, public_key: id.publicKey, algorithm: id.alg, agent_id: agentId, owner,
    registered_at: new Date().toISOString(), expires_at: null, revoked_at: null,
  };
}

/** A key record as JSON (spec 12.2 record form): public_key is base64url. */
export interface KeyRecordJson {
  key_id: string; public_key: string; algorithm: KeyRecord["algorithm"];
  agent_id?: string; owner?: string; registered_at?: string;
  expires_at?: string | null; revoked_at?: string | null; compromised_since?: string | null;
  formats?: string[]; suites?: number[]; codebook_version?: number;
}

/** A key record as JSON, to save or hand to a peer: `JSON.stringify(keyRecordToJson(publicRecord(id)))`. */
export function keyRecordToJson(r: KeyRecord): KeyRecordJson {
  return {
    key_id: r.key_id, public_key: b64url(r.public_key), algorithm: r.algorithm, agent_id: r.agent_id, owner: r.owner,
    registered_at: r.registered_at, expires_at: r.expires_at, revoked_at: r.revoked_at,
    ...(r.compromised_since !== undefined ? { compromised_since: r.compromised_since } : {}),
    ...(r.formats ? { formats: [...r.formats] } : {}),
    ...(r.suites ? { suites: [...r.suites] } : {}),
    ...(r.codebook_version !== undefined ? { codebook_version: r.codebook_version } : {}),
  };
}

/**
 * A key record from JSON (keyRecordToJson's output, a registry record, or a gateway peers file).
 * Missing agent_id, owner, expires_at and revoked_at default to "", "", null and null.
 * Throws a TypeError starting "invalid_key_record:" for anything else that is missing or wrong.
 */
export function keyRecordFromJson(j: unknown): KeyRecord {
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new TypeError("invalid_key_record: not an object");
  const o = j as Record<string, unknown>;
  if (typeof o.public_key !== "string") throw new TypeError(`invalid_key_record: ${String(o.key_id ?? "?")}: public_key must be a base64url string`);
  let pk: Uint8Array;
  try { pk = fromB64url(o.public_key); } catch { throw new TypeError(`invalid_key_record: ${String(o.key_id ?? "?")}: public_key is not base64url`); }
  const r = {
    ...o, public_key: pk, agent_id: o.agent_id ?? "", owner: o.owner ?? "",
    registered_at: o.registered_at ?? "1970-01-01T00:00:00.000Z", expires_at: o.expires_at ?? null, revoked_at: o.revoked_at ?? null,
  } as unknown as KeyRecord;
  const p = keyRecordProblem(r);
  if (p) throw new TypeError(`invalid_key_record: ${String(o.key_id ?? "?")}: ${p}`);
  return r;
}

export type WireFormat = "json" | "binary";

export interface VernotConfig {
  identity: VernotIdentity;
  /** Who we trust: their key records, or a resolver backed by a registry. */
  peers: KeyRecord[] | KeyResolver;
  /** "binary" (default): NQ2, or NQ4 for a hybrid identity. "json": readable signed JSON (SJ1). */
  format?: WireFormat;
  /** Replay window store. Default: in memory, 5 minutes. Share one across machines (spec 11.2). */
  replayGuard?: ReplayGuard;
  /** Refuse unsigned messages. Default true. */
  requireSigned?: boolean;
  /** Accept batch-signed (NB) and stream-signed (NS) messages. Both default false (spec 8.6, 8.7). */
  allowBatch?: boolean;
  allowStream?: boolean;
  /** Our X-Wing secret key, to read encrypted (BQE) messages sent to us. */
  xwingSecretKey?: Uint8Array;
  /** Grants that let this key act for a person (spec 12.8). Added to every message we sign. */
  delegation?: DelegationGrant[];
  /** Model provenance (spec 12.9), signed into every message under `vernot.model` unless it already has one. */
  model?: ModelProvenance;
  now?: () => number;
}

export type AnyEnvelope = SignedJ | VernotEnvelope;

export interface Vernot {
  config: VernotConfig;
  resolver: KeyResolver;
  replayGuard: ReplayGuard;
  /**
   * Signs msg for recipient `to` (their signing key_id, or NQ2_BROADCAST for anyone; a
   * verifier refuses broadcast unless it opts in). Metadata is put in JCS order first, so
   * one message gives one NQ body.
   */
  sign(msg: VernotJ, to: string): Promise<AnyEnvelope>;
  /**
   * Signs and encrypts msg to one recipient's X-Wing public key (BQE): suite 0x05 for a
   * hybrid identity, else 0x03. Check the recipient's record lists it (sendSuiteFor).
   */
  encrypt(msg: VernotJ, recipientXwingPublicKey: Uint8Array): Promise<VernotEnvelope>;
  /**
   * Verifies an envelope in live mode. Pass `from`, the sender key_id(s) you expect: a message from
   * any other key is refused (sender_mismatch), and only then is the result `actionable`. Without `from`
   * the message is refused with rejectReason "sender_mismatch" (before the replay slot is used), so you can retry with `from`.
   * Wrappers and relays that cannot know the sender ahead pass `anySender: true`: the result can be `verified` but is never `actionable`.
   */
  verify(env: unknown, opts?: { from?: string | readonly string[]; anySender?: true }): Promise<VerifyResult & { envelopeFormat: EnvelopeFormat | "SJ1" | null }>;
  /** Opt-in, for logs: one signature over many messages (spec 8.6). Returns one wire per message. Never for actions. */
  signBatch(items: { msg: VernotJ; to: string }[]): Promise<Uint8Array[]>;
  /** Verifies one batch-signed message. Needs `allowBatch`. Caches each verified batch root. */
  verifyBatch(wire: Uint8Array): Promise<BatchResult>;
  /** Opt-in, for telemetry and teleop: a hash-chained stream to `to` with signed checkpoints (spec 8.7). */
  openStream(to: string): StreamSigner;
  /** A receiver for one incoming stream. Needs `allowStream`. */
  receiveStream(): StreamReceiver;
}

export function vernot(config: VernotConfig): Vernot {
  const resolver = Array.isArray(config.peers) ? new StaticKeyResolver(config.peers) : config.peers;
  const replayGuard = config.replayGuard ?? new ReplayGuard({ now: config.now });
  const format = config.format ?? "binary";
  const id = config.identity;
  // Batch and stream signing (spec 8.6, 8.7) are for ML-DSA-44 and composite keys only.
  const signer = { alg: id.alg as "ML-DSA-44" | "MLDSA44-Ed25519", secretKey: id.secretKey, publicKey: id.publicKey };
  const higher = isHigherMlDsa(id.alg);
  const batchCache = new Set<string>();
  return {
    config, resolver, replayGuard,
    async sign(msg0, to) {
      const msg = { ...msg0, metadata: JSON.parse(jcs(withDefaults(msg0.metadata, config))) as VernotJ["metadata"] };
      if (id.keySigner) {
        return format === "binary"
          ? toEnvelope(await encodeVernotNQ2With(msg, id.keySigner, to))
          : signJ(msg, { alg: "ML-DSA-44", secretKey: id.secretKey, keySigner: id.keySigner }, to);
      }
      if (format === "binary" && isHigherMlDsa(id.alg)) {
        return toEnvelope(await encodeVernotNQLevel(id.alg, msg, id.secretKey, id.publicKey, to));
      }
      if (format === "binary") {
        const enc = id.alg === "MLDSA44-Ed25519" ? encodeVernotNQ4 : encodeVernotNQ2;
        return toEnvelope(await enc(msg, id.secretKey, id.publicKey, to));
      }
      return signJ(msg, { alg: id.alg, secretKey: id.secretKey, publicKey: id.publicKey }, to);
    },
    async encrypt(msg0, recipientXwingPublicKey) {
      const msg = { ...msg0, metadata: JSON.parse(jcs(withDefaults(msg0.metadata, config))) as VernotJ["metadata"] };
      if (id.keySigner) throw kmsUnsupported("encrypt (BQE)");
      if (isHigherMlDsa(id.alg)) throw levelUnsupported(id.alg, "encrypt (BQE)");
      const suite = id.alg === "MLDSA44-Ed25519" ? 0x05 : 0x03;
      return toEnvelope(await encodeVernotBQE(msg, id.secretKey, id.publicKey, recipientXwingPublicKey, { suite, nowMs: config.now?.() }));
    },
    async verify(env, vopts) {
      // The SDK refuses an unnamed sender before parsing or touching the replay guard, so the caller can retry with `from`.
      if (vopts?.from === undefined && vopts?.anySender !== true) {
        return {
          verified: false, mode: "live", format: null, keyId: "", actionable: false, rejectReason: "sender_mismatch", envelopeFormat: null,
          msg: { id: "", type: "", content: "", confidence: null, metadata: {}, timestamp: "", signature: "" },
        };
      }
      const opts = {
        mode: "live" as const, replayGuard, resolver, recipientKeyIds: [id.keyId], now: config.now,
        recipientSecretKey: config.xwingSecretKey, ...(vopts?.from !== undefined ? { from: vopts.from } : {}),
      };
      if (isSignedJ(env)) return { ...(await verifySignedJ(env, opts)), envelopeFormat: "SJ1" as const };
      let wire: Uint8Array;
      try { wire = fromEnvelope(env); } catch (e) {
        const reason = /key_mismatch/.test((e as Error).message) ? "key_mismatch" : "invalid_message";
        return {
          verified: false, mode: "live", format: null, keyId: "", actionable: false, rejectReason: reason, envelopeFormat: null,
          msg: { id: "", type: "", content: "", confidence: null, metadata: {}, timestamp: "", signature: "" },
        };
      }
      const r = await verifyVernot(wire, opts);
      return { ...r, envelopeFormat: r.format };
    },
    signBatch: (items) => (id.keySigner ? Promise.reject(kmsUnsupported("signBatch")) : higher ? Promise.reject(levelUnsupported(id.alg, "signBatch")) : signBatch(items, signer, { signedAt: config.now?.() })),
    verifyBatch: (wire) => verifyBatchMessage(wire, {
      mode: "live", resolver, recipientKeyIds: [id.keyId], replayGuard, allowBatch: config.allowBatch, now: config.now, cache: batchCache,
    }),
    openStream: (to) => { if (id.keySigner) throw kmsUnsupported("openStream"); if (higher) throw levelUnsupported(id.alg, "openStream"); return new StreamSigner(signer, to, { now: config.now }); },
    receiveStream: () => new StreamReceiver({ resolver, recipientKeyIds: [id.keyId], allowStream: config.allowStream, replayGuard, now: config.now }),
  };
}

/** Adds the configured grant chain and model record, unless the message already carries them. */
function withDefaults(meta: VernotJ["metadata"] | undefined, config: VernotConfig): VernotJ["metadata"] {
  let m = meta ?? {};
  const chain = config.delegation;
  if (chain && chain.length > 0 && m[DELEGATION_META_KEY] === undefined) m = { ...m, [DELEGATION_META_KEY]: encodeChain(chain) };
  if (config.model && m[MODEL_META_KEY] === undefined) m = { ...m, [MODEL_META_KEY]: encodeProvenance(config.model) };
  return m;
}

/** A fresh message id with 128 random bits (spec 4). */
export function freshId(prefix = "msg"): string {
  return `${prefix}_${bytesToHex(crypto.getRandomValues(new Uint8Array(16)))}`;
}

/** Every message type the codebook knows (spec 5.1). A message with any other type is refused. */
export const MESSAGE_TYPES: readonly string[] = Object.freeze(Object.keys(TYPE_MAP));

/** The current time in the one timestamp form VERNOT accepts: YYYY-MM-DDTHH:MM:SS.sssZ (UTC, milliseconds). */
export function nowIso(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString();
}

export interface NewMessageOptions {
  confidence?: number | null;
  metadata?: Record<string, unknown>;
  id?: string;
  timestamp?: string;
}

/**
 * Builds a VERNOT-J message ready for sign(): a fresh id, the current time and an empty
 * signature. `content` is text; for structured data pass JSON.stringify(data), or put
 * small fields in `metadata`. Throws on a type that is not in MESSAGE_TYPES.
 */
export function newMessage(type: string, content: string, opts: NewMessageOptions = {}): VernotJ {
  if (!(type in TYPE_MAP)) {
    throw new Error(`newMessage: unknown type "${type}" (one of: ${MESSAGE_TYPES.join(", ")})`);
  }
  if (typeof content !== "string") {
    throw new Error("newMessage: content must be a string; use JSON.stringify(data) for structured content");
  }
  return {
    id: opts.id ?? freshId("msg"),
    type,
    content,
    confidence: opts.confidence ?? null,
    metadata: opts.metadata ?? {},
    timestamp: opts.timestamp ?? nowIso(),
    signature: "",
  };
}
