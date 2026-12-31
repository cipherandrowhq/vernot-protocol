// SPDX-License-Identifier: Apache-2.0
/**
 * Stamp any record: a call recording, a transcript, a text, a CRM note, any file.
 *
 * The files are hashed here (SHA-256). One signed message lists each file's name, kind, size and hash; that
 * message is what gets stamped, so a whole bundle costs one stamp. A blind stamp sends Vernot Cloud only a key
 * id, a digest and a signature, never the file or its name. Later, verifyRecord re-hashes the files you hold
 * and checks the signature and the receipt.
 *
 * What it proves: these exact bytes existed, signed by this key, at the receipt's time, and are unchanged.
 * What it does not prove: that a transcript matches the audio, or that anything unrecorded was never said.
 * Stamp at capture time: a file stamped later is only proved to have existed then.
 */
import { freshId, type Vernot, type VernotConfig, vernot as makeVernot, nowIso } from "./sdk";
import { jcs, fromEnvelope } from "./mcpEnvelope";
import { isSignedJ, verifySignedJ } from "./signedJ";
import { verifyVernot, StaticKeyResolver, type KeyRecord, type KeyResolver } from "./verifier";
import { bytesToHex } from "./codebook";
import { stampAndWait, type Stamper, type StampOutcome } from "./stampQueue";
import type { AnyEnvelope } from "./sdk";
import { verifyReceipt, type Receipt, type ReceiptVerifyOptions } from "./receipts/attestation";
import { blindStampRequest } from "./receipts/blind";

export const RECORD_KEY = "vernot_record";
export const RECORD_VERSION = 1;
/** Most files in one bundle. */
export const RECORD_MAX_ITEMS = 200;

/** What a file is. It decides which scope switch lets it be stamped. */
export type RecordKind = "message" | "transcript" | "recording" | "file";

/**
 * Everything a stamp can cover. Each is a switch; a preset sets several.
 * tools: the agent's tool calls, results and human approvals (the default, and what the trail records today).
 * conversation: tools plus the spoken or typed turns and transcripts.
 * everything: conversation plus recordings and any other file.
 */
export type ScopeItem = "tool_calls" | "tool_results" | "approvals" | "messages" | "transcripts" | "recordings" | "files";
export type ScopePreset = "tools" | "conversation" | "everything";
export type StampScope = ScopePreset | Partial<Record<ScopeItem, boolean>>;
export type ResolvedScope = Record<ScopeItem, boolean>;

const NONE: ResolvedScope = { tool_calls: false, tool_results: false, approvals: false, messages: false, transcripts: false, recordings: false, files: false };
const TOOLS: ResolvedScope = { ...NONE, tool_calls: true, tool_results: true, approvals: true };
const CONVERSATION: ResolvedScope = { ...TOOLS, messages: true, transcripts: true };
const EVERYTHING: ResolvedScope = { ...CONVERSATION, recordings: true, files: true };
export const SCOPE_PRESETS: Record<ScopePreset, ResolvedScope> = { tools: TOOLS, conversation: CONVERSATION, everything: EVERYTHING };
export const SCOPE_ITEMS = Object.keys(NONE) as ScopeItem[];
/** What an account stamps when it never chose: tool activity only. */
export const DEFAULT_SCOPE: ScopePreset = "tools";

/**
 * A scope setting as a full set of switches. A preset name, or an object: a preset name under `preset` is not
 * supported; an object lists switches, and any you leave out are off. Unknown names throw.
 */
export function resolveScope(s: StampScope | undefined = DEFAULT_SCOPE): ResolvedScope {
  if (typeof s === "string") {
    if (!(s in SCOPE_PRESETS)) throw new TypeError(`scope: unknown preset "${s}" (one of tools, conversation, everything)`);
    return { ...SCOPE_PRESETS[s] };
  }
  if (!s || typeof s !== "object" || Array.isArray(s)) throw new TypeError("scope: a preset name or an object of switches");
  const out = { ...NONE };
  for (const [k, v] of Object.entries(s)) {
    if (!(k in NONE)) throw new TypeError(`scope: unknown item "${k}" (one of ${SCOPE_ITEMS.join(", ")})`);
    if (typeof v !== "boolean") throw new TypeError(`scope: "${k}" must be true or false`);
    out[k as ScopeItem] = v;
  }
  return out;
}

const KIND_ITEM: Record<RecordKind, ScopeItem> = { message: "messages", transcript: "transcripts", recording: "recordings", file: "files" };

const KIND_BY_EXT: Record<string, RecordKind> = {
  wav: "recording", mp3: "recording", m4a: "recording", mp4: "recording", ogg: "recording", opus: "recording", flac: "recording",
  aac: "recording", amr: "recording", webm: "recording", mov: "recording",
  txt: "transcript", vtt: "transcript", srt: "transcript", eml: "message",
};
/** The record kind a file name suggests (.wav is a recording, .txt a transcript, .eml a message); anything else is "file". */
export function inferRecordKind(name: string): RecordKind {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase();
  return (ext && KIND_BY_EXT[ext]) || "file";
}

/** True when the scope lets a file of this kind be stamped. */
export function stampScopeAllows(scope: StampScope | ResolvedScope | undefined, kind: RecordKind | ScopeItem): boolean {
  const r = resolveScope(scope as StampScope);
  const item = (kind in KIND_ITEM ? KIND_ITEM[kind as RecordKind] : kind) as ScopeItem;
  return r[item] === true;
}

export interface RecordItem {
  /** A name you will recognise later: a file name, a call id and part. 1 to 200 characters. Not sent in a blind stamp. */
  name: string;
  kind: RecordKind;
  /** The content. Pass `sha256` and `size` instead for a file too big to load, hashed elsewhere. */
  bytes?: Uint8Array | string;
  sha256?: string;
  size?: number;
  mime?: string;
}

export interface RecordManifestItem { name: string; kind: RecordKind; sha256: string; size: number; mime?: string }
export interface RecordManifest {
  /** What this bundle is about, for example a call id or a ticket number. */
  subject?: string;
  items: RecordManifestItem[];
  /** Small facts you want signed with it (call id, direction, channel). Keep them free of personal data. */
  context?: Record<string, unknown>;
}

/** The file a bundle is saved as, and what verifyRecord reads. It holds no file content. */
export interface RecordBundle {
  vernot_record: typeof RECORD_VERSION;
  envelope: AnyEnvelope;
  manifest: RecordManifest;
  stamp?: { status: string; receipt?: unknown; id?: string; reason?: string };
}

export interface StampRecordOptions {
  /** Signs the bundle. A Vernot instance, or its config. */
  v: Vernot | VernotConfig;
  items: RecordItem[];
  subject?: string;
  context?: Record<string, unknown>;
  /** What may be stamped. Default "tools": a recording, transcript, message or file is skipped, not an error. */
  scope?: StampScope;
  /** Without one the bundle is signed but not stamped. */
  stamper?: Stamper;
  /** Who it is addressed to. Default: the signer itself. */
  to?: string;
  /**
   * Default true: a blind stamp, so Vernot Cloud sees a key id, a digest and a signature only. Blind stamps need an
   * ML-DSA-44 key signing binary wires; any other key or format is refused before anything is sent. false sends the
   * whole signed bundle, so Cloud sees every file name and hash (never the files).
   */
  blind?: boolean;
}

export interface StampRecordResult {
  /** Null when nothing in the scope was left to stamp. */
  bundle: RecordBundle | null;
  /** Names of items the scope left out. */
  skipped: { name: string; kind: RecordKind }[];
  stamp?: StampOutcome;
}

const te = new TextEncoder();
const NAME_MAX = 200;
const MISSING = "file not provided";
const hex = async (b: Uint8Array) => bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
const toBytes = (b: Uint8Array | string) => (typeof b === "string" ? te.encode(b) : b);

async function describe(it: RecordItem): Promise<RecordManifestItem> {
  if (!it || typeof it.name !== "string" || [...it.name].length < 1 || [...it.name].length > NAME_MAX) throw new TypeError(`record: name must be 1 to ${NAME_MAX} characters`);
  if (!(it.kind in KIND_ITEM)) throw new TypeError(`record: "${it.name}" has an unknown kind "${String(it.kind)}" (one of ${Object.keys(KIND_ITEM).join(", ")})`);
  let sha256: string, size: number;
  if (it.bytes !== undefined) {
    const b = toBytes(it.bytes);
    sha256 = await hex(b);
    size = b.length;
  } else if (typeof it.sha256 === "string" && Number.isSafeInteger(it.size) && (it.size as number) >= 0) {
    if (!/^[0-9a-f]{64}$/.test(it.sha256)) throw new TypeError(`record: "${it.name}" sha256 must be 64 lowercase hex characters`);
    sha256 = it.sha256;
    size = it.size as number;
  } else throw new TypeError(`record: "${it.name}" needs bytes, or sha256 and size`);
  return { name: it.name, kind: it.kind, sha256, size, ...(it.mime ? { mime: it.mime } : {}) };
}

/**
 * Hashes the items the scope allows, signs one message that lists them, and stamps it (one stamp for the whole
 * bundle). Save `bundle` as JSON next to the files; it holds hashes, names and the receipt, never content.
 */
export async function stampRecord(opts: StampRecordOptions): Promise<StampRecordResult> {
  if (!Array.isArray(opts.items) || opts.items.length === 0) throw new TypeError("record: no items");
  if (opts.items.length > RECORD_MAX_ITEMS) throw new TypeError(`record: at most ${RECORD_MAX_ITEMS} items in one bundle`);
  const scope = resolveScope(opts.scope);
  const kept: RecordItem[] = [], skipped: StampRecordResult["skipped"] = [];
  for (const it of opts.items) (scope[KIND_ITEM[it?.kind]] === true ? kept : skipped).push(it);
  if (!kept.length) return { bundle: null, skipped: skipped.map(({ name, kind }) => ({ name, kind })) };
  const items = await Promise.all(kept.map(describe));
  const names = new Set(items.map((i) => i.name));
  if (names.size !== items.length) throw new TypeError("record: two items have the same name");
  const manifest: RecordManifest = { ...(opts.subject ? { subject: opts.subject } : {}), items, ...(opts.context ? { context: opts.context } : {}) };
  const v = "sign" in opts.v ? opts.v : makeVernot(opts.v);
  const env = await v.sign({
    id: freshId("rec"), type: "agent_output", content: jcs(manifest), confidence: null, timestamp: nowIso(v.config.now?.() ?? Date.now()),
    signature: "", metadata: { [RECORD_KEY]: { v: RECORD_VERSION } },
  }, opts.to ?? v.config.identity.keyId);
  const bundle: RecordBundle = { vernot_record: RECORD_VERSION, envelope: env, manifest };
  let stamp: StampOutcome | undefined;
  if (opts.stamper) {
    const blind = opts.blind ?? true;
    if (blind) {
      try { if (isSignedJ(env)) throw new Error("SJ1"); blindStampRequest(fromEnvelope(env), v.config.identity.publicKey); } catch {
        throw new TypeError("record: blind stamps need an ML-DSA-44 key signing binary wires; this key or format cannot be stamped blind. " +
          "Pass blind: false to stamp the whole bundle (Vernot Cloud then sees file names and hashes, never the files).");
      }
    }
    if (!blind && isSignedJ(env)) throw new TypeError("record: a readable signed JSON (SJ1) bundle has no wire to stamp; sign with format \"binary\"");
    stamp = await stampAndWait(opts.stamper, fromEnvelope(env), { blind, signerPublicKey: v.config.identity.publicKey, evenIfDown: true });
    bundle.stamp = stampJson(stamp);
  }
  return { bundle, skipped: skipped.map(({ name, kind }) => ({ name, kind })), ...(stamp ? { stamp } : {}) };
}

function stampJson(out: StampOutcome): NonNullable<RecordBundle["stamp"]> {
  switch (out.status) {
    case "stamped": return { status: out.status, receipt: out.receipt };
    case "pending": return { status: out.status, id: out.id, reason: out.reason };
    case "rejected": return { status: out.status, reason: out.reason };
    case "cap_reached": return { status: out.status, reason: out.message ?? "cap_reached" };
    case "queue_full": return { status: out.status, id: out.id };
  }
}

export interface VerifyRecordOptions {
  /** Check the receipt with these settings. Without them the bundle's signature and the files are checked, not the stamp. */
  receipts?: Omit<ReceiptVerifyOptions, "signerResolver" | "skipSignerCheck">;
  /** Refuse a bundle without a verified receipt. Needs `receipts`. */
  requireStamped?: boolean;
  /** Refuse unless this key signed it. */
  from?: string;
  /** A file you do not hold is reported (ok: false, "file not provided") but does not fail the bundle. Default false. */
  allowMissing?: boolean;
}

/** A file you hold: its bytes or text, or its SHA-256 (lowercase hex) and size when you hashed it yourself, e.g. streamed. */
export type RecordFile = Uint8Array | string | { sha256: string; size: number };

export interface RecordReport {
  ok: boolean;
  problems: string[];
  signer: string;
  signedAt: string;
  /** The receipt's trusted time, when a receipt was checked and passed. */
  stampedAt?: string;
  stamped: boolean;
  /** Per file in the bundle: true when you held it and it matched. */
  items: { name: string; kind: RecordKind; ok: boolean; reason?: string }[];
}

/**
 * Checks a bundle against the files you hold. `files` maps an item's name to its bytes, its text, or its
 * `{ sha256, size }`. A changed file fails. A file you do not list is reported as "file not provided" and fails
 * the bundle, unless `allowMissing` is set (for example when the recording is kept somewhere else).
 */
export async function verifyRecord(
  bundle: RecordBundle, files: Record<string, RecordFile>, peers: KeyRecord[] | KeyResolver, opts: VerifyRecordOptions = {},
): Promise<RecordReport> {
  const rep: RecordReport = { ok: false, problems: [], signer: "", signedAt: "", stamped: false, items: [] };
  if (!bundle || bundle.vernot_record !== RECORD_VERSION || !bundle.envelope || !bundle.manifest || !Array.isArray(bundle.manifest.items)) {
    rep.problems.push("not a Vernot record bundle");
    return rep;
  }
  const resolver = Array.isArray(peers) ? new StaticKeyResolver(peers) : peers;
  let wire: Uint8Array;
  try { wire = isSignedJ(bundle.envelope) ? te.encode(jcs(bundle.envelope)) : fromEnvelope(bundle.envelope); } catch { rep.problems.push("unreadable envelope"); return rep; }
  let trustedTime: string | undefined;
  const stampReceipt = bundle.stamp?.receipt;
  if (opts.receipts && stampReceipt !== undefined) {
    let rv: Awaited<ReturnType<typeof verifyReceipt>>;
    try { rv = await verifyReceipt(stampReceipt as Receipt, wire, { ...opts.receipts, signerResolver: resolver }); } catch { rv = { ok: false, reason: "invalid_message" }; }
    if (!rv.ok) { rep.problems.push(`receipt ${rv.reason}`); return rep; }
    trustedTime = rv.trustedTime;
    rep.stamped = true;
    rep.stampedAt = rv.trustedTime;
  } else if (opts.requireStamped) {
    rep.problems.push(opts.receipts ? "no receipt in the bundle" : "requireStamped needs receipts settings to check the stamp");
    return rep;
  }
  const keyId = (bundle.envelope as unknown as { key_id?: string }).key_id ?? "";
  const vo = { mode: "archive" as const, resolver, recipientKeyIds: [keyId], ...(trustedTime ? { trustedTime } : {}) };
  const r = isSignedJ(bundle.envelope) ? await verifySignedJ(bundle.envelope, vo) : await verifyVernot(fromEnvelope(bundle.envelope), vo);
  if (!r.verified) { rep.problems.push(r.rejectReason ?? "not verified"); return rep; }
  const m = r.msg;
  rep.signer = r.keyId;
  rep.signedAt = m.timestamp;
  if (opts.from !== undefined && r.keyId !== opts.from) rep.problems.push("signed by a different key");
  if (m.type !== "agent_output" || (m.metadata?.[RECORD_KEY] as { v?: unknown } | undefined)?.v !== RECORD_VERSION) rep.problems.push("the signed message is not a record bundle");
  let signed: RecordManifest | undefined;
  try { signed = JSON.parse(m.content) as RecordManifest; } catch { rep.problems.push("the signed manifest is unreadable"); }
  if (signed && jcs(signed) !== jcs(bundle.manifest)) rep.problems.push("the bundle's manifest is not the one that was signed");
  for (const it of signed?.items ?? []) {
    const f = Object.prototype.hasOwnProperty.call(files, it.name) ? files[it.name] : undefined;
    if (f === undefined) { rep.items.push({ name: it.name, kind: it.kind, ok: false, reason: MISSING }); continue; }
    let size: number, sha: string;
    if (typeof f === "string" || f instanceof Uint8Array) {
      const b = toBytes(f);
      size = b.length;
      sha = size === it.size ? await hex(b) : "";
    } else if (f && typeof f.sha256 === "string" && Number.isSafeInteger(f.size)) {
      size = f.size;
      sha = f.sha256.toLowerCase();
    } else { rep.items.push({ name: it.name, kind: it.kind, ok: false, reason: "unreadable file entry" }); continue; }
    if (size !== it.size) { rep.items.push({ name: it.name, kind: it.kind, ok: false, reason: "size differs from the stamped file" }); continue; }
    const same = sha === it.sha256;
    rep.items.push({ name: it.name, kind: it.kind, ok: same, ...(same ? {} : { reason: "content differs from the stamped file" }) });
  }
  for (const i of rep.items) if (!i.ok && !(opts.allowMissing && i.reason === MISSING)) rep.problems.push(`${i.name}: ${i.reason}`);
  rep.ok = rep.problems.length === 0;
  return rep;
}
