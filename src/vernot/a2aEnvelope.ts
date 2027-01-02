/**
 * Signed A2A messages and artifacts (spec Sections 6.3, 6.4 last paragraph, 12.5).
 *
 * Targets A2A 1.0: Message { messageId, role: ROLE_USER | ROLE_AGENT, parts,
 * contextId?, taskId?, metadata?, extensions?, referenceTaskIds? } and Part
 * { text | raw | url | data, mediaType?, filename?, metadata? }.
 *
 * The Section 6.3 envelope rides in `metadata["vernot/envelope"]`. The signed
 * `content` is JCS(parts), as the spec says. This module also signs, in the
 * message's own signed metadata, the fields that place the parts in a
 * conversation (role, contextId, taskId, referenceTaskIds, in_reply_to) and
 * uses the A2A messageId as the VERNOT id, so signed parts cannot be replayed
 * into another task. Those additions are proposed for the spec, not yet in it.
 */
import { bytesToHex } from "../lib/hex";
import type { VernotJ } from "./core";
import { signerMatches, type SignerCheck } from "./signer";
import {
  MCP_META_KEY, CONTENT_MAX_BYTES, jcs, isIJsonValue, signedContent, contentSigns, isDigest,
  toEnvelope, fromEnvelope, fromB64url, type EnvelopeFormat,
} from "./mcpEnvelope";

/** Same member name as MCP (spec 6.4). */
export const A2A_META_KEY = MCP_META_KEY;
/** Key discovery extension (spec 12.5). */
export const VERNOT_KEYS_EXT = "https://vernot.dev/ext/keys/v1";
/** Signed-message extension (spec 6.5). */
export const VERNOT_SIGN_EXT = "https://vernot.dev/ext/sign/v1";
/** Names used up to 0.7. Readers accept them for good; the card and the header still list them for older peers. */
export const LEGACY_KEYS_EXT = "urn:vernot:ext:keys:v1";
export const LEGACY_SIGN_EXT = "urn:vernot:ext:sign:v1";
/** The A2A-Extensions header value a signing client sends. */
export const SIGN_EXT_HEADER = `${VERNOT_SIGN_EXT}, ${LEGACY_SIGN_EXT}`;

/** Plain parts sent beside a BQE message, whose real parts travel encrypted. Proposed. */
export const BQE_PLACEHOLDER_PARTS: A2APart[] = [{ data: { vernot: "encrypted" }, mediaType: "application/json" }];

// ─── A2A 1.0 shapes (the subset we read) ────────────────────────────────────

export type A2ARole = "ROLE_USER" | "ROLE_AGENT";

export interface A2APart {
  text?: string;
  raw?: string;
  url?: string;
  data?: unknown;
  mediaType?: string;
  filename?: string;
  metadata?: Record<string, unknown>;
}

export interface A2AMessage {
  messageId: string;
  role: A2ARole;
  parts: A2APart[];
  contextId?: string;
  taskId?: string;
  referenceTaskIds?: string[];
  extensions?: string[];
  metadata?: Record<string, unknown>;
}

export interface A2AArtifact {
  artifactId: string;
  parts: A2APart[];
  name?: string;
  description?: string;
  extensions?: string[];
  metadata?: Record<string, unknown>;
}

export interface A2AAgentExtension {
  uri: string;
  description?: string;
  required?: boolean;
  params?: Record<string, unknown>;
}

export interface A2AAgentCard {
  name?: string;
  capabilities?: { extensions?: A2AAgentExtension[]; [k: string]: unknown };
  [k: string]: unknown;
}

/** VERNOT types an A2A message or artifact may be signed as (spec 5.1). */
export const A2A_TYPES = [
  "agent_message", "agent_output", "task_request", "task_update", "task_result",
  "handoff", "approval_request", "approval_granted", "approval_denied", "error",
] as const;
export type A2AType = (typeof A2A_TYPES)[number];

const isA2AType = (t: string): t is A2AType => (A2A_TYPES as readonly string[]).includes(t);

// ─── Parts checks ───────────────────────────────────────────────────────────

const CONTENT_FIELDS = ["text", "raw", "url", "data"] as const;

/** A2A 1.0: a part has exactly one of text, raw, url, data. */
export function checkParts(parts: unknown): parts is A2APart[] {
  if (!Array.isArray(parts) || parts.length === 0) return false;
  return parts.every((p) => {
    if (!p || typeof p !== "object" || Array.isArray(p)) return false;
    const o = p as Record<string, unknown>;
    const present = CONTENT_FIELDS.filter((f) => o[f] !== undefined);
    if (present.length !== 1) return false;
    if (o.text !== undefined && typeof o.text !== "string") return false;
    if (o.raw !== undefined && typeof o.raw !== "string") return false;
    if (o.url !== undefined && typeof o.url !== "string") return false;
    return true;
  });
}

// ─── Signed metadata ────────────────────────────────────────────────────────

/** The signed context of a message. Arrays are not allowed in VERNOT metadata, so ids lists go as JCS strings. */
/**
 * A streamed reply item (spec 6.5): its position in the stream, counted from 0 over the
 * signed items of one response, and for an artifact update its append and lastChunk flags.
 */
export interface A2AStreamPosition {
  seq: number;
  append?: boolean;
  lastChunk?: boolean;
  /** The last signed item of the stream. Signed as `a2a_stream_end: "true"`, absent otherwise. */
  end?: boolean;
}

function streamContext(md: Record<string, string>, stream?: A2AStreamPosition): Record<string, string> {
  if (!stream) return md;
  if (!Number.isSafeInteger(stream.seq) || stream.seq < 0) throw new Error("invalid_message: stream seq must be a non-negative integer");
  md.a2a_stream_seq = String(stream.seq);
  if (stream.append !== undefined) md.a2a_append = String(stream.append);
  if (stream.lastChunk !== undefined) md.a2a_last_chunk = String(stream.lastChunk);
  if (stream.end) md.a2a_stream_end = "true";
  return md;
}

function messageContext(m: A2AMessage, inReplyTo?: string, stream?: A2AStreamPosition): Record<string, string> {
  const md: Record<string, string> = { a2a_role: roleOf(m.role) ?? String(m.role) };
  if (m.contextId !== undefined) md.a2a_context_id = m.contextId;
  if (m.taskId !== undefined) md.a2a_task_id = m.taskId;
  if (m.referenceTaskIds !== undefined && m.referenceTaskIds.length > 0) md.a2a_reference_task_ids = jcs(m.referenceTaskIds);
  if (inReplyTo !== undefined) md.in_reply_to = inReplyTo;
  return streamContext(md, stream);
}

function sameContext(signed: Record<string, unknown>, expected: Record<string, string>): boolean {
  const keys = ["a2a_role", "a2a_context_id", "a2a_task_id", "a2a_reference_task_ids", "in_reply_to", "a2a_artifact_id", "a2a_stream_seq", "a2a_append", "a2a_last_chunk", "a2a_stream_end"];
  return keys.every((k) => signed[k] === expected[k]);
}

/** A2A 0.3 roles ("user", "agent") are the 1.0 roles under older names; both sign the same. */
const ROLE_03: Record<string, A2ARole> = { user: "ROLE_USER", agent: "ROLE_AGENT" };
const roleOf = (role: unknown): A2ARole | null =>
  role === "ROLE_USER" || role === "ROLE_AGENT" ? role : typeof role === "string" ? ROLE_03[role] ?? null : null;

const defaultType = (role: A2ARole): A2AType => (role === "ROLE_USER" ? "task_request" : "agent_message");

// ─── Messages ───────────────────────────────────────────────────────────────

export interface A2AMessageOptions {
  type?: A2AType;
  /** messageId of the message this one answers. Signed. */
  inReplyTo?: string;
  timestamp?: string;
  /** Set for an item of a streamed reply. Signed. */
  stream?: A2AStreamPosition;
  /**
   * A fresh VERNOT id for a message signed again (a task's status message on each task read).
   * The A2A messageId is then signed as metadata a2a_message_id, so each read passes the
   * receiver's replay check and still binds to the message.
   */
  vernotId?: string;
}

/**
 * The VERNOT message an agent signs for an A2A message. Its id is the A2A
 * messageId, which is then the replay identifier (spec 11): never reuse one.
 * Sign it (NQ2, or BQE suite 0x03 for private parts), then call attachA2AMessage.
 */
export async function a2aMessageToVernot(m: A2AMessage, opts: A2AMessageOptions = {}): Promise<VernotJ> {
  if (!m.messageId) throw new Error("invalid_message: messageId required");
  const role = roleOf(m.role);
  if (!role) throw new Error("invalid_message: role must be ROLE_USER or ROLE_AGENT (or 0.3 user or agent)");
  if (!checkParts(m.parts)) throw new Error("invalid_message: parts must be a non-empty list of A2A 1.0 parts");
  const type = opts.type ?? defaultType(role);
  if (!isA2AType(type)) throw new Error(`invalid_message: type ${type} is not an A2A type`);
  return {
    id: opts.vernotId ?? m.messageId, type, content: await signedContent(jcs(m.parts)), confidence: null,
    metadata: opts.vernotId ? { ...messageContext(m, opts.inReplyTo, opts.stream), a2a_message_id: m.messageId } : messageContext(m, opts.inReplyTo, opts.stream), timestamp: opts.timestamp ?? new Date().toISOString(), signature: "",
  };
}

/**
 * Puts the envelope in the message metadata and lists the sign extension.
 * With BQE the plain parts are replaced by BQE_PLACEHOLDER_PARTS.
 */
export function attachA2AMessage(m: A2AMessage, wire: Uint8Array): A2AMessage {
  const env = toEnvelope(wire);
  if (env.format === "BQE" && new TextEncoder().encode(jcs(m.parts)).length > CONTENT_MAX_BYTES) {
    throw new RangeError("BQE A2A message over 65,535 bytes: send the data as an attachment bound by hash");
  }
  const extensions = m.extensions?.includes(VERNOT_SIGN_EXT) ? m.extensions : [...(m.extensions ?? []), VERNOT_SIGN_EXT];
  return {
    ...m,
    parts: env.format === "BQE" ? BQE_PLACEHOLDER_PARTS : m.parts,
    extensions,
    metadata: { ...(m.metadata ?? {}), [A2A_META_KEY]: env },
  };
}

/** The envelope's wire, or null when the message is unsigned. Throws on a malformed envelope. */
export function a2aEnvelopeWire(m: { metadata?: Record<string, unknown> }): Uint8Array | null {
  const env = m.metadata?.[A2A_META_KEY];
  if (env === undefined) return null;
  return fromEnvelope(env);
}

export type A2ABindingResult =
  | { ok: true; type: A2AType; parts: A2APart[] }
  | { ok: false; reason: "binding_mismatch" | "invalid_message" | "wrong_signer" };

export interface A2ABindOptions extends Partial<SignerCheck> {
  /**
   * For a reply: the messageId we sent. The signed in_reply_to must equal it, and `signer`
   * (from verifyVernot) must match `expected` (the agent we sent to), or it is wrong_signer.
   */
  inReplyTo?: string;
  /** For an item of a streamed reply: the position the client expects. */
  stream?: A2AStreamPosition;
}

/** A reply must name who it should come from; any message that names one is checked. */
function signerRefused(opts: A2ABindOptions): boolean {
  if (opts.inReplyTo === undefined && opts.expected === undefined) return false;
  return !(opts.signer && opts.expected && signerMatches(opts.signer, opts.expected));
}

/**
 * After the wire verified (verifyVernot, live mode): checks the verified message
 * is this A2A message, and returns the parts to act on. Bind against the message
 * as received, before the server fills in a contextId.
 */
export async function bindA2AMessage(
  m: A2AMessage, verified: VernotJ, format: EnvelopeFormat, opts: A2ABindOptions = {}
): Promise<A2ABindingResult> {
  if (signerRefused(opts)) return { ok: false, reason: "wrong_signer" };
  if (!isA2AType(verified.type)) return { ok: false, reason: "binding_mismatch" };
  // The VERNOT id is the messageId, or (a message signed again) a fresh id with the messageId signed beside it.
  const signedId = verified.metadata.a2a_message_id;
  if (signedId !== undefined ? signedId !== m.messageId || verified.id === m.messageId : verified.id !== m.messageId) return { ok: false, reason: "binding_mismatch" };
  let want: Record<string, string>;
  try { want = messageContext(m, opts.inReplyTo, opts.stream); } catch { return { ok: false, reason: "binding_mismatch" }; } // nobody signed what canonical JSON can't hold
  if (!sameContext(verified.metadata, want)) return { ok: false, reason: "binding_mismatch" };
  return bindParts(m.parts, verified, format);
}

async function bindParts(plain: A2APart[], verified: VernotJ, format: EnvelopeFormat): Promise<A2ABindingResult> {
  const type = verified.type as A2AType;
  // Spec 6.5 (as 6.4): plain parts that are not I-JSON are refused before any JCS form is computed.
  if (!isIJsonValue(plain)) return { ok: false, reason: "binding_mismatch" };
  if (isDigest(verified.content)) {
    if (format === "BQE") return { ok: false, reason: "invalid_message" };
    if (!checkParts(plain)) return { ok: false, reason: "invalid_message" };
    return (await contentSigns(verified.content, jcs(plain))) ? { ok: true, type, parts: plain } : { ok: false, reason: "binding_mismatch" };
  }
  let signed: unknown;
  try { signed = JSON.parse(verified.content); } catch { return { ok: false, reason: "invalid_message" }; }
  if (!checkParts(signed) || jcs(signed) !== verified.content) return { ok: false, reason: "invalid_message" };
  if (format === "BQE") {
    if (jcs(plain) !== jcs(BQE_PLACEHOLDER_PARTS)) return { ok: false, reason: "binding_mismatch" };
  } else if (jcs(plain) !== verified.content) {
    return { ok: false, reason: "binding_mismatch" };
  }
  return { ok: true, type, parts: signed };
}

// ─── Artifacts ──────────────────────────────────────────────────────────────

function artifactContext(a: A2AArtifact, taskId: string, inReplyTo?: string, stream?: A2AStreamPosition): Record<string, string> {
  const md: Record<string, string> = { a2a_artifact_id: a.artifactId, a2a_task_id: taskId };
  if (inReplyTo !== undefined) md.in_reply_to = inReplyTo;
  return streamContext(md, stream);
}

/**
 * The VERNOT message an agent signs for a task artifact (type agent_output by
 * default). `id` is fresh per artifact version and is the replay identifier.
 */
export async function a2aArtifactToVernot(
  a: A2AArtifact, taskId: string, id: string, opts: A2AMessageOptions = {}
): Promise<VernotJ> {
  if (!a.artifactId || !taskId || !id) throw new Error("invalid_message: artifactId, taskId and id required");
  if (!checkParts(a.parts)) throw new Error("invalid_message: parts must be a non-empty list of A2A 1.0 parts");
  const type = opts.type ?? "agent_output";
  if (!isA2AType(type)) throw new Error(`invalid_message: type ${type} is not an A2A type`);
  return {
    id, type, content: await signedContent(jcs(a.parts)), confidence: null,
    metadata: artifactContext(a, taskId, opts.inReplyTo, opts.stream), timestamp: opts.timestamp ?? new Date().toISOString(), signature: "",
  };
}

export function attachA2AArtifact(a: A2AArtifact, wire: Uint8Array): A2AArtifact {
  const env = toEnvelope(wire);
  if (env.format === "BQE" && new TextEncoder().encode(jcs(a.parts)).length > CONTENT_MAX_BYTES) {
    throw new RangeError("BQE A2A artifact over 65,535 bytes: send the data as an attachment bound by hash");
  }
  const extensions = a.extensions?.includes(VERNOT_SIGN_EXT) ? a.extensions : [...(a.extensions ?? []), VERNOT_SIGN_EXT];
  return {
    ...a,
    parts: env.format === "BQE" ? BQE_PLACEHOLDER_PARTS : a.parts,
    extensions,
    metadata: { ...(a.metadata ?? {}), [A2A_META_KEY]: env },
  };
}

export async function bindA2AArtifact(
  a: A2AArtifact, taskId: string, verified: VernotJ, format: EnvelopeFormat, opts: A2ABindOptions = {}
): Promise<A2ABindingResult> {
  if (signerRefused(opts)) return { ok: false, reason: "wrong_signer" };
  if (!isA2AType(verified.type)) return { ok: false, reason: "binding_mismatch" };
  if (!sameContext(verified.metadata, artifactContext(a, taskId, opts.inReplyTo, opts.stream))) return { ok: false, reason: "binding_mismatch" };
  return bindParts(a.parts, verified, format);
}

// ─── Extension activation (A2A-Extensions header) ───────────────────────────

/** Parses an A2A-Extensions header value: comma-separated URIs. */
export function parseExtensionsHeader(value: string | null | undefined): string[] {
  if (!value) return [];
  return value.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
}

/** True when the client asked for signed messages. */
export function wantsVernotSigning(headerValue: string | null | undefined): boolean {
  return parseExtensionsHeader(headerValue).some((u) => u === VERNOT_SIGN_EXT || u === LEGACY_SIGN_EXT);
}

// ─── Agent Card key discovery (spec 12.5) ───────────────────────────────────

export interface KeyDocumentKey {
  use: "sign" | "encrypt";
  alg: "ML-DSA-44" | "X-Wing";
  key_id: string;
  public_key: string;
  expires_at: string;
  suites?: number[];
}

export interface KeyDocument {
  vernot: 1;
  agent_id: string;
  keys: KeyDocumentKey[];
  registry?: string;
}

/** The Agent Card entries for capabilities.extensions: key discovery plus signed messages. */
export function vernotAgentExtensions(doc: KeyDocument, opts: { requireSigned?: boolean } = {}): A2AAgentExtension[] {
  return [
    { uri: VERNOT_KEYS_EXT, description: "VERNOT public keys. Confirm them with a registry before trusting them.", required: false, params: doc as unknown as Record<string, unknown> },
    { uri: VERNOT_SIGN_EXT, description: "Messages and artifacts signed with VERNOT, envelope in metadata[\"vernot/envelope\"].", required: opts.requireSigned === true },
    { uri: LEGACY_KEYS_EXT, description: `Older name of ${VERNOT_KEYS_EXT}.`, required: false, params: doc as unknown as Record<string, unknown> },
  ];
}

/** A key read from an Agent Card. Untrusted until a resolver confirms it (spec 12.5). */
export interface ClaimedKey extends KeyDocumentKey {
  agent_id: string;
  trusted: false;
}

async function sha256Hex(b: Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
}

/**
 * Reads the key document from an Agent Card and checks each key_id equals
 * SHA256(public_key). Keys that fail are dropped. The result is never trusted:
 * pass each key_id to your KeyResolver before relying on it.
 */
export async function readAgentCardKeys(card: A2AAgentCard): Promise<ClaimedKey[]> {
  const exts = card.capabilities?.extensions;
  const ext = exts?.find((e) => e?.uri === VERNOT_KEYS_EXT) ?? exts?.find((e) => e?.uri === LEGACY_KEYS_EXT);
  const doc = ext?.params as Partial<KeyDocument> | undefined;
  if (!doc || doc.vernot !== 1 || typeof doc.agent_id !== "string" || !Array.isArray(doc.keys)) return [];
  const out: ClaimedKey[] = [];
  for (const k of doc.keys) {
    if (!k || (k.use !== "sign" && k.use !== "encrypt") || (k.alg !== "ML-DSA-44" && k.alg !== "X-Wing")) continue;
    if (typeof k.key_id !== "string" || typeof k.public_key !== "string" || typeof k.expires_at !== "string") continue;
    let pk: Uint8Array;
    try { pk = fromB64url(k.public_key); } catch { continue; }
    if ((await sha256Hex(pk)) !== k.key_id) continue;
    out.push({ ...k, agent_id: doc.agent_id, trusted: false });
  }
  return out;
}
