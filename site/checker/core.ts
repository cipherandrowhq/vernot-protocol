// VERNOT checker core: runs in the browser. The message never leaves the page.
// Bundled into assets/checker.js by checker/build.mjs from the VERNOT library source.
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, VERSION, TYPE_MAP } from "vernot/codebook";
import { signMessage } from "vernot/core";
import type { VernotJ } from "vernot/core";
import { encodeVernotNQ2, encodeVernotNQ4, decodeVernotNQ2, decodeVernotNQ3, decodeVernotNQ4, decodeVernotNQ, NQ2_BROADCAST, NQ4_SIG_SIZE, KEY_ID_SIZE } from "vernot/encoderNQ";
import { compositeKeygen } from "vernot/composite";
import { decodeVernotN, checkNDigest, encodeVernotN } from "vernot/encoderN";
import { keyRecordStatus, keyTrustedAt, keyAllowsFormat, StaticKeyResolver, type KeyRecord, type KeyResolver } from "vernot/verifier";
import { ReplayGuard, MemoryReplayStore } from "vernot/replayGuard";
import { inspectWire, thirdPartySignatureCheck, verifyReceipt, type Receipt, type TrustedLog, type WireFacts } from "vernot/receipts/attestation";
import { ReceiptLog, MemoryLogStore, LocalAttester, RECEIPT_ORIGIN_PLACEHOLDER } from "vernot/receipts/log";
import { verifySignedRecord, type SignedRecord } from "vernot/registryAuthority";
import { describeCustody, lookupCustody } from "vernot/custodyLookup";
import type { CustodyLogCheck } from "vernot/custodyLog";
import { verifyAnchor, anchoredCheckpoint, type AnchorRecord, type RekorTrust } from "vernot/receipts/anchor";

export type CheckState = "pass" | "warn" | "fail" | "skip";
export interface Check { id: string; label: string; state: CheckState; detail: string }
export type Verdict = "valid" | "review" | "invalid" | "unsigned" | "unreadable";

export interface Signer {
  keyId: string; agentId?: string; owner?: string; status?: "active" | "revoked" | "expired" | "unknown";
  registeredAt?: string; expiresAt?: string | null; revokedAt?: string | null; /** Set when the owner says the key was stolen before the day it was revoked. */ stolenSince?: string; source?: string;
}

export interface Report {
  verdict: Verdict;
  headline: string;
  summary: string;
  checks: Check[];
  /** True only when the signature checked out against this signer's key. */
  signerVerified?: boolean;
  wire?: { format: string; bytes: number; sha256: string; encoding: string; recipient?: string | null; recipientName?: string };
  signer?: Signer;
  message?: VernotJ;
  receipt?: { attestedAt: string; trustedTime: string; logIndex: number; treeSize: number; rules: Record<string, string> } | null;
  ms: number;
}

const WINDOW_MS = 5 * 60_000;
const SKEW_MS = 30_000;
const MAX_BYTES = 2 * 1024 * 1024;

// ---------- reading input ----------

export interface Parsed { bytes: Uint8Array; encoding: string; receipt?: unknown; keyRecord?: unknown }

const HEXRE = /^(0x)?[0-9a-fA-F]+$/;
const B64RE = /^[A-Za-z0-9+/_-]+={0,2}$/;

function b64ToBytes(s: string): Uint8Array {
  const std = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = std.length % 4 ? std + "=".repeat(4 - (std.length % 4)) : std;
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** One trail record, as Trail writes it. */
export const isTrailRecord = (x: unknown): boolean => isObj(x) && "envelope" in x && "seq" in x && "trail" in x;

/** What a kit saves: the object that holds the records, either as is or under "vernot" beside the caller's own fields (n8n). */
export function kitOutput(x: unknown): Record<string, unknown> | null {
  if (!isObj(x)) return null;
  const holds = (o: Record<string, unknown>) => { const r = o.records ?? o.trail; return Array.isArray(r) && r.length > 0 && r.every(isTrailRecord); };
  return holds(x) ? x : isObj(x.vernot) && holds(x.vernot) ? x.vernot : null;
}

/** True for a trail or an approval, which the receipt viewer opens and this checker does not. */
export function isTrailInput(text: string): boolean {
  const t = text.trim();
  if (!/^[[{]/.test(t)) return false;
  const trail = (x: unknown) => isTrailRecord(x) || kitOutput(x) !== null;
  const one = (x: unknown) => trail(x) || (isObj(x) && typeof x.wire !== "string" && (x.vernot_approval !== undefined || isObj(x.approval)));
  try { const j: unknown = JSON.parse(t); return Array.isArray(j) ? j.length > 0 && j.every(trail) : one(j); } catch { /* maybe one record per line */ }
  try { return one(JSON.parse(t.slice(0, t.indexOf("\n")))); } catch { return false; }
}

const RECEIPT_ALONE = "This is a receipt, which holds a fingerprint of the message and not the message itself. Paste the signed message here and put this receipt in the receipt box below. If your agent keeps a trail file, paste that instead: it has both.";

/** Reads hex, base64, base64url, a JSON bundle { wire, receipt }, or raw bytes. Throws a plain-language Error. */
export function parseInput(input: string | Uint8Array): Parsed {
  if (input instanceof Uint8Array) {
    // A dropped file: raw bytes, unless it is text.
    const first = input[0];
    const looksText = input.length > 0 && input.every((c, i) => i > 4096 || c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127));
    if (!looksText || first === VERSION.NQ2 || first === VERSION.NQ4 || first === VERSION.NQ || first === VERSION.NQ3 || first === VERSION.BQE || first === VERSION.N) {
      return { bytes: input, encoding: "raw bytes" };
    }
    return parseInput(new TextDecoder().decode(input));
  }
  const text = input.trim();
  if (!text) throw new Error("Paste a signed message first.");
  if (text.length > MAX_BYTES * 2) throw new Error("That is over 2 MB. The checker reads messages up to 2 MB.");
  if (text.startsWith("{")) {
    let j: Record<string, unknown>;
    try { j = JSON.parse(text); } catch { throw new Error("This looks like JSON but it does not parse. Check for a missing bracket or quote."); }
    if (typeof j.wire === "string") {
      const inner = parseInput(j.wire);
      return { ...inner, encoding: inner.encoding + " in a JSON bundle", receipt: j.receipt, keyRecord: j.key_record };
    }
    if ("content" in j && "type" in j && "id" in j) {
      throw new Error("This is a VERNOT-J message, the readable form. Its signature travels on the wire form (NQ2). Paste the hex or base64 wire instead.");
    }
    if (j.attestation || (j.receipt as { attestation?: unknown } | undefined)?.attestation) throw new Error(RECEIPT_ALONE);
    throw new Error("This JSON has no \"wire\" field. Paste the message wire as hex or base64, or a bundle like { \"wire\": \"...\", \"receipt\": {...} }.");
  }
  const compact = text.replace(/\s+/g, "");
  if (HEXRE.test(compact) && compact.replace(/^0x/, "").length % 2 === 0) {
    const h = compact.replace(/^0x/, "");
    const out = new Uint8Array(h.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
    return { bytes: out, encoding: "hex" };
  }
  if (B64RE.test(compact)) {
    try { return { bytes: b64ToBytes(compact), encoding: /[-_]/.test(compact) ? "base64url" : "base64" }; } catch { /* fall through */ }
  }
  throw new Error("We could not read this as hex or base64. Copy the whole message, with no extra text around it.");
}

// ---------- key lookup ----------

export interface KeySource {
  name: string; resolver: KeyResolver; pinnedKeyId?: string;
  /** Whether the public log holds this key's checked custody proof. Asked only for a key whose record says one was checked. */
  custodyLog?: (keyId: string) => Promise<CustodyLogCheck | undefined>;
}

/** The registry's signed answer is good, but this device's clock is too far off to accept it. */
export class ClockError extends Error { constructor(readonly offMs: number) { super("clock_off"); } }

/** Why a key lookup gave no answer, in plain words. */
export const lookupFailure = (e: unknown): string => e instanceof ClockError
  ? `This device's clock seems to be ${ago(e.offMs)} ${e.offMs > 0 ? "ahead" : "behind"}, so the registry's answer can't be trusted. Check the clock and try again.`
  : "The key registry did not answer. Try again shortly.";

/** Looks up a key_id at a registry that serves signed records (baseUrl like https://api.<domain>/api/vernot, so the call is GET /api/vernot/public-keys/<id>?signed=1, the open route from PR 89), checked against the pinned registry key. Only the key_id leaves the page. */
export function remoteRegistry(baseUrl: string, registryPk: Uint8Array): KeyResolver {
  return {
    async resolve(keyId: string) {
      const r = await fetch(`${baseUrl.replace(/\/$/, "")}/public-keys/${encodeURIComponent(keyId)}?signed=1`, { headers: { accept: "application/json" } });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error("registry_unavailable");
      const sr = await r.json() as SignedRecord;
      const rec = await verifySignedRecord(sr, registryPk, keyId);
      const issued = Date.parse(sr?.issued_at);
      if (!rec && Number.isFinite(issued) && await verifySignedRecord(sr, registryPk, keyId, issued)) throw new ClockError(Date.now() - issued);
      return rec;
    },
  };
}

/** One answer per key for the length of one check: a busy registry can't change its mind half way through. */
export function askOnce(r: KeyResolver): KeyResolver {
  const asked = new Map<string, Promise<unknown>>();
  return { resolve: async (id: string) => { if (!asked.has(id)) asked.set(id, Promise.resolve(r.resolve(id))); return await asked.get(id) as Awaited<ReturnType<KeyResolver["resolve"]>>; } };
}

/** The live registry as a key source: base like https://api.<domain>/api/vernot, pk = the registry's ML-DSA-44 public key (base64). */
export function registryKeys(baseUrl: string, registryPkB64: string): KeySource {
  const pk = b64ToBytes(registryPkB64.replace(/\s+/g, ""));
  if (pk.length !== 1312) throw new Error("registry key must be a 1,312 byte ML-DSA-44 public key");
  return {
    name: "the VERNOT registry", resolver: remoteRegistry(baseUrl, pk),
    custodyLog: async (keyId) => {
      const r = await lookupCustody({ base: baseUrl.replace(/\/api\/vernot\/?$/, ""), keyId });
      return r.ok ? r.log : undefined;
    },
  };
}

// ---------- the check ----------

const REASON: Record<string, string> = {
  bad_signature: "The signature does not match. The message was changed after signing, or a different key signed it.",
  key_mismatch: "The key on record does not match the key ID in the message.",
  recipient_mismatch: "The message is addressed to someone else.",
  truncated: "The message is cut short. Part of it is missing.",
  invalid_message: "The message is damaged or not a VERNOT message.",
  unknown_type: "The message uses a type this version does not know.",
  unknown_metadata_key: "The message uses a metadata field this version does not know.",
  unknown_metadata_value: "The message uses a metadata value this version does not know.",
  unknown_version: "This is not a signed VERNOT message. The first byte does not match any format.",
  unknown_suite: "This encrypted message uses a suite this version does not know.",
  legacy_suite: "This encrypted message uses an old suite with no recipient binding. Verifiers refuse it.",
};
const reason = (code: string) => REASON[code] ?? `Refused (${code}).`;

const fmtTime = (t: string | number) => new Date(t).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");

/** The public registry hides who owns an account: owner is "anon:" and a hash. A short form of that hash, or null for a named owner. */
const anonRef = (owner: string): string | null => (/^anon:[0-9a-f]{32}$/.test(owner) ? short(owner.slice(5)) : null);
const nameOf = (r: KeyRecord): string => (anonRef(r.owner) ? r.agent_id : `${r.agent_id} (${r.owner})`);
function ago(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"}`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"}`;
}

export interface CheckOptions {
  keys: KeySource;
  /** Receipt logs and the attester key the page trusts. */
  receiptTrust?: { logPk: Uint8Array; origin: string; attester: KeyResolver; shards?: TrustedLog[] };
  /** Remembers messages already checked on this page, for the repeat check. */
  seen: ReplayGuard;
  now?: () => number;
}

export async function check(input: string | Uint8Array, receiptInput: string | undefined, opts: CheckOptions): Promise<Report> {
  const o: CheckOptions = { ...opts, keys: { ...opts.keys, resolver: askOnce(opts.keys.resolver) } };
  const t0 = performance.now();
  const now = (o.now ?? Date.now)();
  const checks: Check[] = [];
  const add = (id: string, label: string, state: CheckState, detail: string) => checks.push({ id, label, state, detail });
  const done = (r: Omit<Report, "checks" | "ms">): Report => ({ ...r, checks, ms: Math.round(performance.now() - t0) });

  let parsed: Parsed;
  try { parsed = parseInput(input); } catch (e) {
    add("read", "Read the message", "fail", (e as Error).message);
    return done({ verdict: "unreadable", headline: "Can't read this", summary: (e as Error).message });
  }
  const wire = parsed.bytes;
  if (wire.length > MAX_BYTES) {
    add("read", "Read the message", "fail", "Over 2 MB.");
    return done({ verdict: "unreadable", headline: "Too large", summary: "The checker reads messages up to 2 MB." });
  }
  add("read", "Read the message", "pass", `${wire.length.toLocaleString("en-US")} bytes, ${parsed.encoding}.`);

  let receiptObj: unknown = parsed.receipt;
  if (receiptInput && receiptInput.trim()) {
    try { receiptObj = JSON.parse(receiptInput); } catch { receiptObj = "unparseable"; }
  }

  // VERNOT-N: compact but unsigned. It carries a digest, not a signature.
  if (wire[0] === VERSION.N) {
    let msg: VernotJ;
    try { msg = decodeVernotN(wire); } catch (e) {
      const code = (e as { code?: string }).code ?? "invalid_message";
      add("format", "Format", "fail", reason(code));
      return done({ verdict: "invalid", headline: "Damaged message", summary: reason(code) });
    }
    const intact = await checkNDigest(msg);
    add("format", "Format", "pass", "VERNOT-N: the compact form. It has a digest but no signature.");
    add("digest", "Digest", intact ? "pass" : "fail", intact ? "The bytes match their digest." : "The bytes do not match their digest. It was damaged or edited.");
    add("signature", "Signature", "fail", "There is none. Anyone could have written this.");
    return done({
      verdict: intact ? "unsigned" : "invalid",
      headline: intact ? "Not signed" : "Damaged message",
      summary: intact ? "This message is intact, but nothing proves who wrote it. Ask the sender for the signed form (NQ2)." : "The digest does not match. Do not use it.",
      wire: { format: "N", bytes: wire.length, sha256: await sha256Hex(wire), encoding: parsed.encoding },
      message: msg,
    });
  }

  let facts: WireFacts;
  try { facts = wire[0] === VERSION.NQ4 ? inspectNQ4(wire) : inspectWire(wire); } catch (e) {
    const code = (e as Error).message.split(":")[0];
    add("format", "Format", "fail", reason(code));
    return done({ verdict: code === "unknown_version" ? "unreadable" : "invalid", headline: code === "unknown_version" ? "Not a signed VERNOT message" : "Damaged message", summary: reason(code) });
  }
  const formatLabel: Record<string, string> = {
    NQ2: "VERNOT-NQ2: signed with ML-DSA-44 and addressed to one recipient.",
    NQ4: "VERNOT-NQ4: hybrid, signed with ML-DSA-44 and Ed25519 together and addressed to one recipient.",
    NQ3: "VERNOT-NQ3: signed over a SHA-256 digest of the message (for large messages).",
    NQ: "VERNOT-NQ version 1: the old signed form, with no recipient. Verifiers refuse it by default.",
    BQE3: "VERNOT-BQE: signed and encrypted. Only the recipient can read the content.",
    BQE4: "VERNOT-BQE: signed and encrypted with a digest signature. Only the recipient can read the content.",
  };
  add("format", "Format", facts.format === "NQ" ? "warn" : "pass", formatLabel[facts.formatName] ?? facts.formatName);
  const wireInfo: NonNullable<Report["wire"]> = { format: facts.formatName, bytes: wire.length, sha256: facts.sha256, encoding: parsed.encoding, recipient: facts.recipientKeyId };

  // Key lookup. Only the key ID is looked up; the message stays here.
  let rec: KeyRecord | null = null;
  try { rec = await o.keys.resolver.resolve(facts.signerKeyId); } catch (e) {
    const why = lookupFailure(e);
    add("key", "Signer's key", "fail", why);
    return done({ verdict: "unreadable", headline: "Can't check right now", summary: `Can't check right now. ${why} The message is neither confirmed nor refused.`, wire: wireInfo, signer: { keyId: facts.signerKeyId, status: "unknown" } });
  }
  // NQ4 is signed only by a composite ML-DSA-44 + Ed25519 key; every other format by a pure ML-DSA-44 key.
  const hybrid = facts.format === "NQ4";
  if (!rec || rec.key_id !== facts.signerKeyId || rec.algorithm !== (hybrid ? "MLDSA44-Ed25519" : "ML-DSA-44")) {
    add("key", "Signer's key", "fail", `No key with this ID in ${o.keys.name}. We can't tell who signed it.`);
    return done({ verdict: "invalid", headline: "Unknown signer", summary: "This key is not registered, so the message could come from anyone. Don't trust it.", wire: wireInfo, signer: { keyId: facts.signerKeyId, status: "unknown", source: o.keys.name } });
  }
  const status = keyRecordStatus(rec, now);
  const signer: Signer = { keyId: rec.key_id, agentId: rec.agent_id, owner: anonRef(rec.owner) ? `Not shown (account ${anonRef(rec.owner)})` : rec.owner, status, registeredAt: rec.registered_at, expiresAt: rec.expires_at, revokedAt: rec.revoked_at ?? rec.compromised_since, ...(claimedTheft(rec) ? { stolenSince: rec.compromised_since! } : {}), source: o.keys.name };
  if ((await sha256Hex(rec.public_key)) !== rec.key_id) {
    add("key", "Signer's key", "fail", reason("key_mismatch"));
    return done({ verdict: "invalid", headline: "Key mismatch", summary: reason("key_mismatch"), wire: wireInfo, signer });
  }
  add("key", "Signer's key", "pass", `Found in ${o.keys.name}: ${rec.agent_id}, ${anonRef(rec.owner) ? `account ${anonRef(rec.owner)}. Whoever registered the key chose that name` : `owned by ${rec.owner}`}.`);

  // Signature, as a third party: no recipient secret, no decryption.
  const sigFault = hybrid ? await nq4SignatureCheck(wire, facts, rec.public_key) : await thirdPartySignatureCheck(wire, facts, rec.public_key);
  if (sigFault) {
    add("signature", "Signature", "fail", reason(sigFault));
    return done({ verdict: "invalid", headline: sigFault === "bad_signature" ? "Signature does not match" : "Damaged message", summary: sigFault === "bad_signature" ? "Someone changed this message after it was signed, or it was not signed by this key. Don't trust it." : reason(sigFault), wire: wireInfo, signer });
  }
  add("signature", "Signature", "pass", hybrid ? "Hybrid signature matches: both the quantum safe ML-DSA-44 part and the Ed25519 part. Not one byte has changed since signing." : "Quantum safe ML-DSA-44 signature matches. Not one byte has changed since signing.");
  const signerVerified = true;
  if (!keyAllowsFormat(rec, facts.formatName)) add("format-allowed", "Format allowed for this key", "fail", `The key's owner did not list ${facts.formatName} for this key.`);

  // Decode the readable part.
  let msg: VernotJ | undefined;
  try {
    if (facts.format === "NQ2" || facts.format === "NQ3" || facts.format === "NQ4") {
      const dec = facts.format === "NQ2" ? decodeVernotNQ2 : facts.format === "NQ3" ? decodeVernotNQ3 : decodeVernotNQ4;
      const r = await dec(wire, rec.public_key, { recipientKeyIds: [facts.recipientKeyId!], acceptBroadcast: true });
      if (r.verified) msg = r.msg;
    }
    if (facts.format === "NQ") { const r = await decodeVernotNQ(wire, rec.public_key); if (r.verified) msg = r.msg; }
  } catch { /* shown as hidden below */ }

  // Key status now.
  if (o.keys.pinnedKeyId === rec.key_id) {
    add("status", "Key status", "warn", "Pinned by you, so not checked against the registry. A revoked key would still pass here.");
  } else if (status === "revoked") {
    add("status", "Key status", "fail", signer.stolenSince
      ? `Revoked on ${fmtTime(signer.revokedAt!)}. Its owner says it was stolen since ${fmtTime(signer.stolenSince)}. Signatures from that earlier time on are not trusted.`
      : `Revoked ${signer.revokedAt ? "on " + fmtTime(signer.revokedAt) : ""}. Signatures from then on are not trusted.`);
  } else if (status === "expired") {
    add("status", "Key status", "fail", `Expired ${rec.expires_at ? "on " + fmtTime(rec.expires_at) : ""}.`);
  } else {
    add("status", "Key status", "pass", `Active${rec.expires_at ? ", valid until " + fmtTime(rec.expires_at) : ""}.`);
  }

  // Where the key is held. Shown only when its owner said; it never changes the verdict (spec 18.3).
  if (rec.vernot_custody && o.keys.pinnedKeyId !== rec.key_id) {
    const c = rec.vernot_custody;
    const log = c.verified && o.keys.custodyLog ? await o.keys.custodyLog(rec.key_id).catch(() => undefined) : undefined;
    add("custody", "Key custody", c.verified && log?.ok ? "pass" : "skip", describeCustody(c, log));
  }

  // Recipient.
  if (facts.recipientKeyId) {
    let to: KeyRecord | null = null;
    if (facts.recipientKeyId !== NQ2_BROADCAST) { try { to = await o.keys.resolver.resolve(facts.recipientKeyId); } catch { to = null; } }
    wireInfo.recipientName = to ? nameOf(to) : undefined;
    add("recipient", "Addressed to", facts.recipientKeyId === NQ2_BROADCAST ? "warn" : "pass",
      facts.recipientKeyId === NQ2_BROADCAST ? "Everyone (broadcast). Most agents refuse broadcast messages unless they opt in." : `Only ${to ? nameOf(to) : "key " + short(facts.recipientKeyId)}. Any other agent must refuse it.`);
  }

  // Freshness and repeats (only when the content is readable).
  if (msg) {
    const ts = Date.parse(msg.timestamp);
    if (!Number.isFinite(ts)) add("fresh", "Freshness", "fail", "The signed time is not a valid time.");
    else if (ts > now + SKEW_MS) add("fresh", "Freshness", "fail", `Signed time is ${ago(ts - now)} in the future. Agents refuse it.`);
    else if (now - ts > WINDOW_MS) add("fresh", "Freshness", "warn", `Signed ${ago(now - ts)} ago. Fine as a record, too old to act on (the window is 5 minutes).`);
    else add("fresh", "Freshness", "pass", `Signed ${ago(now - ts)} ago, inside the 5 minute window.`);

    if (Number.isFinite(ts) && ts <= now + SKEW_MS && now - ts <= WINDOW_MS) {
      const v = await o.seen.check(rec.key_id, msg.id, ts, "nq");
      if (!v.ok && v.reason === "replay") add("repeat", "Repeat", "warn", "You already checked this exact message on this page. An agent must act on it only once.");
      else add("repeat", "Repeat", "pass", "First time seen here. Each agent keeps its own list and refuses a second copy.");
    } else {
      add("repeat", "Repeat", "skip", "Not checked: outside the 5 minute window, so an agent would refuse it as stale anyway.");
    }
  } else {
    add("fresh", "Freshness", "skip", facts.format.startsWith("BQE") ? "Encrypted. Only the recipient can read the time." : "Not readable.");
  }

  // Receipt.
  let receipt: Report["receipt"] = null;
  let theftReportedLater: { trustedTime: string; logIndex: number } | null = null;
  if (receiptObj !== undefined) {
    if (receiptObj === "unparseable" || !o.receiptTrust) {
      add("receipt", "Receipt", "fail", receiptObj === "unparseable" ? "The receipt is not valid JSON." : "No receipt log is set up on this page.");
    } else {
      const rv = await verifyReceipt(receiptObj as Receipt, wire, {
        resolver: o.receiptTrust.attester, logs: trustedLogs(o.receiptTrust), signerResolver: o.keys.resolver,
      });
      if (rv.ok) {
        receipt = { attestedAt: rv.attestedAt, trustedTime: rv.trustedTime, logIndex: rv.logIndex, treeSize: rv.treeSize, rules: rv.results };
        add("receipt", "Receipt", rv.allPassed ? "pass" : "warn", `Logged as entry #${rv.logIndex} on ${fmtTime(rv.trustedTime)}.${rv.allPassed ? " Every rule passed." : " Some rules failed at logging time."}`);
      } else {
        const why: Record<string, string> = { message_mismatch: "The receipt is for a different message.", bad_signature: "The receipt's signature does not match.", bad_inclusion: "The receipt's log proof does not hold.", bad_checkpoint: "The log checkpoint is not signed by a trusted log.", log_unknown: "The receipt is from a log this page does not trust." };
        const early = rv.reason === "signer_key_revoked" ? await loggedBeforeReport(receiptObj as Receipt, wire, rec, o.keys.resolver, o.receiptTrust) : null;
        if (early) theftReportedLater = early;
        add("receipt", "Receipt", "fail", early
          ? `Logged as entry #${early.logIndex} on ${fmtTime(early.trustedTime)}. That was before the key was revoked, but after the time its owner now gives for the theft.`
          : why[rv.reason] ?? (rv.reason === "signer_key_revoked" ? "The signer's key was no longer trusted when this was logged." : `Refused (${rv.reason}).`));
      }
    }
  } else {
    add("receipt", "Receipt", "skip", "None attached. A receipt proves when the message existed.");
  }

  // A key revoked or expired AFTER a receipt logged the message still vouches for it: the logged time, not
  // today's date, decides (spec 11.4, 12.4). Without a verified receipt the signing time is unproven and the
  // revoked key stays a failure.
  const statusCheck = checks.find((c) => c.id === "status");
  if (receipt && statusCheck?.state === "fail" && o.keys.pinnedKeyId !== rec.key_id) {
    const at = Date.parse(receipt.trustedTime);
    if (Number.isFinite(at) && keyTrustedAt(rec, at) === "active") {
      statusCheck.state = "warn";
      statusCheck.detail = `${status === "revoked" ? "Revoked" : "Expired"} later. A receipt shows this message was logged on ${fmtTime(receipt.trustedTime)}, while the key was still trusted, so the signature stood when it was made. Don't use this key for anything new.`;
    }
  }

  const fails = checks.filter((c) => c.state === "fail");
  const warns = checks.filter((c) => c.state === "warn");
  let verdict: Verdict, headline: string, summary: string;
  if (fails.length) {
    verdict = "invalid";
    const f = fails[0];
    headline = f.id === "status" ? (theftReportedLater ? "Key reported stolen after this was logged" : status === "revoked" ? "Signer's key is revoked" : "Signer's key has expired") : f.id === "fresh" ? "Time is wrong" : f.id === "receipt" ? "Receipt does not hold" : "Not valid";
    summary = theftReportedLater
      ? `The signature matches and the message was logged on ${fmtTime(theftReportedLater.trustedTime)}. The key was revoked later, on ${fmtTime(signer.revokedAt!)}, and its owner says it was already stolen by then. This page can't tell who used the key.`
      : f.id === "status" ? "The signature matches, but the key is no longer trusted. Don't act on this message." : f.detail;
  } else if (warns.length) {
    verdict = "review";
    const w = warns[0];
    headline = w.id === "fresh" ? "Authentic, but too old to act on" : w.id === "repeat" ? "Authentic, but a repeat" : w.id === "format" ? "Authentic, old format" : w.id === "status" ? (status === "active" ? "Authentic, key not checked" : "Authentic, key ended after signing") : "Authentic, with a caution";
    summary = w.detail;
  } else {
    verdict = "valid";
    headline = "Valid message";
    summary = `Signed by ${nameOf(rec)}, unchanged, and fresh.${anonRef(rec.owner) ? " The name is the one its owner chose when registering the key, so confirm the key with them once." : ""}${receipt ? " A receipt proves when it was logged." : ""}`;
  }
  return done({ verdict, headline, summary, wire: wireInfo, signer, signerVerified, message: msg, receipt });
}

/** NQ4 (spec 8.5) has the NQ2 layout with a composite signature, which the receipt code does not attest. */
function inspectNQ4(wire: Uint8Array): WireFacts {
  const sigStart = wire.length - NQ4_SIG_SIZE;
  const kid = sigStart - KEY_ID_SIZE, to = kid - KEY_ID_SIZE;
  if (to < 4) throw new Error("truncated");
  return { format: "NQ4", formatName: "NQ4", signerKeyId: bytesToHex(wire.slice(kid, sigStart)), recipientKeyId: bytesToHex(wire.slice(to, kid)), sha256: bytesToHex(sha256(wire)) } as unknown as WireFacts;
}

/** The owner dated the theft before the day it was reported. */
const claimedTheft = (r: KeyRecord): boolean => !!r.revoked_at && !!r.compromised_since && Date.parse(r.compromised_since) < Date.parse(r.revoked_at);

/** The registry as it stood without the owner's later claim of an earlier theft. */
export function atReport(rec: KeyRecord, keys: KeyResolver): KeyResolver {
  const { compromised_since: _claimed, ...rest } = rec;
  return { resolve: async (id) => (id === rec.key_id ? rest : keys.resolve(id)) };
}

/** When only the later theft report stands against a receipt: when it was logged. Null if anything else is wrong with it. */
export async function loggedBeforeReport(receipt: Receipt, wire: Uint8Array, rec: KeyRecord, keys: KeyResolver, trust: NonNullable<CheckOptions["receiptTrust"]>): Promise<{ trustedTime: string; logIndex: number } | null> {
  if (!claimedTheft(rec)) return null;
  const rv = await verifyReceipt(receipt, wire, {
    resolver: trust.attester, logs: trustedLogs(trust), signerResolver: atReport(rec, keys),
  });
  return rv.ok && rv.allPassed && Date.parse(rv.trustedTime) < Date.parse(rec.revoked_at!) ? { trustedTime: rv.trustedTime, logIndex: rv.logIndex } : null;
}

async function nq4SignatureCheck(wire: Uint8Array, facts: WireFacts, pk: Uint8Array): Promise<string | null> {
  try {
    const r = await decodeVernotNQ4(wire, pk, { recipientKeyIds: [facts.recipientKeyId!], acceptBroadcast: true });
    return r.verified ? null : r.rejectReason ?? "bad_signature";
  } catch (e) {
    return /^(truncated|invalid_message|unknown_type|unknown_metadata_key|unknown_metadata_value)/.exec((e as Error).message)?.[1] ?? "invalid_message";
  }
}

const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-4)}`;

async function sha256Hex(b: Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
}

// ---------- preview registry and samples ----------
// Sample keys come from fixed public seeds. They exist only on this page, so anyone can see
// how each result looks. They are not real agents and the page says so.

const seed = (n: number) => { const s = new Uint8Array(32); s.fill(n); s[0] = 0x56; return s; };

export interface Demo {
  keys: KeySource; receiptTrust: CheckOptions["receiptTrust"];
  samples: () => Promise<Record<string, { wire: string; receipt?: string }>>;
  /** Home page example: dispatch-agent tells dock-agent to do `content`, signed now, with a receipt. */
  example: (content: string) => Promise<{ wire: string; receipt: string }>;
  /** Playground: signs the user's own message as dispatch-agent to dock-agent. Returns all three forms. */
  play: (input: Partial<VernotJ>) => Promise<Played>;
  /** Robots page tamper lab: a command signed by one of the robot cast, `ageMs` in the past. */
  robot: (content: string, opt?: RobotOpt) => Promise<string>;
  robotIds: Record<RobotKey, string>;
  /** Dashboard scenes: `from` signs `content` for `to`, `ageMs` ago, no receipt. Returns base64 NQ2. */
  sign: (content: string, opt: { from: string; to: string; type?: string; ageMs?: number }) => Promise<string>;
}
export interface Played { message: VernotJ; j: Uint8Array; n: Uint8Array; wire: Uint8Array; signMs: number; from: string; to: string }
/** Message types the N encoding knows (the playground lists them when a type is refused). */
export const TYPES = Object.keys(TYPE_MAP);

export type RobotKey = "operator" | "amr-1" | "amr-2" | "amr-3" | "amr-4" | "fleet-b" | "operator-laptop" | "stranger";
export interface RobotOpt { by?: RobotKey; to?: RobotKey; ageMs?: number; unsigned?: boolean }

export async function makeDemo(nowFn: () => number = Date.now): Promise<Demo> {
  const day = 86_400_000;
  const t = nowFn();
  const mk = async (n: number) => { const k = ml_dsa44.keygen(seed(n)); return { ...k, keyId: await sha256Hex(k.publicKey) }; };
  const [pricing, oldBot, attester, logKey, buyer, stranger, dispatch, dock] = await Promise.all([mk(1), mk(2), mk(3), mk(4), mk(5), mk(6), mk(7), mk(8)]);
  // Senders and receivers for the home page scenarios (finance, trading, commerce, robotics, tool call).
  const CAST: [string, string][] = [
    ["finance-agent", "Example Bank"], ["payments-agent", "Example Bank"],
    ["trading-agent", "Example Capital"], ["execution-agent", "Example Broker"],
    ["shopping-agent", "Example Shopper"], ["checkout-agent", "Example Store"],
    ["fleet-operator", "Example Robotics"], ["arm-7", "Example Robotics"],
    ["support-agent", "Example Co"], ["orders-mcp", "Example Co"],
    // Dashboard industry scenes (appended, so the keys above keep their seeds).
    ["carrier-agent", "Example Carrier"], ["broker-agent", "Example Freight Broker"],
    ["treasury-agent", "Example Bank"], ["claims-agent", "Example Insurer"], ["payout-agent", "Example Insurer"],
    ["custody-agent", "Example Custody"], ["wallet-signer", "Example Custody"],
    ["referral-agent", "Example Clinic"], ["records-agent", "Example Hospital"],
  ];
  const cast = new Map(await Promise.all(CAST.map(async ([id, owner], i) => [id, { ...(await mk(20 + i)), owner }] as const)));
  const record = (k: { publicKey: Uint8Array; keyId: string }, agent: string, owner: string, extra: Partial<KeyRecord> = {}): KeyRecord => ({
    key_id: k.keyId, public_key: k.publicKey, algorithm: "ML-DSA-44", agent_id: agent, owner,
    registered_at: new Date(t - 30 * day).toISOString(), expires_at: new Date(t + 150 * day).toISOString(), revoked_at: null, ...extra,
  });
  // A hybrid (composite ML-DSA-44 + Ed25519) identity, from a fixed 64 byte seed.
  const hybridKp = compositeKeygen(new Uint8Array(64).fill(9).map((b, i) => (i === 0 ? 0x56 : b)));
  const hybridAgent = { ...hybridKp, keyId: await sha256Hex(hybridKp.publicKey) };
  // Robots page fleet. operator-laptop is a stolen key, revoked yesterday; stranger is not registered.
  const [rOp, rFleetB, rLaptop, a1, a2, a3, a4] = await Promise.all([mk(40), mk(43), mk(44), mk(45), mk(46), mk(47), mk(48)]);
  const rkeys: Record<RobotKey, { secretKey: Uint8Array; publicKey: Uint8Array; keyId: string }> = {
    operator: rOp, "amr-1": a1, "amr-2": a2, "amr-3": a3, "amr-4": a4, "fleet-b": rFleetB, "operator-laptop": rLaptop, stranger,
  };
  const resolver = new StaticKeyResolver([
    record(hybridAgent, "treasury-agent", "Example Bank", { algorithm: "MLDSA44-Ed25519" }),
    record(pricing, "pricing-agent", "Acme Example Co"),
    record(oldBot, "quote-bot-v1", "Acme Example Co", { revoked_at: new Date(t - 2 * day).toISOString() }),
    record(buyer, "buyer-agent", "Sample Buyer Ltd"),
    record(dispatch, "dispatch-agent", "Example Logistics"),
    record(dock, "dock-agent", "Example Warehouse"),
    ...[...cast].map(([id, k]) => record(k, id, k.owner)),
    record(rOp, "fleet-control", "Example Robotics"),
    ...([["amr-1", a1], ["amr-2", a2], ["amr-3", a3], ["amr-4", a4]] as const).map(([id, k]) => record(k, id, "Example Robotics")),
    record(rFleetB, "fleet-b-operator", "Other Fleet Co"),
    record(rLaptop, "operator-laptop", "Example Robotics", { revoked_at: new Date(t - day).toISOString() }),
  ]);
  const attesterResolver = new StaticKeyResolver([record(attester, "receipt-attester", "Cipher & Row (preview)")]);
  const keys: KeySource = { name: "the sample keys built into this page", resolver };
  const receiptTrust = { logPk: logKey.publicKey, origin: RECEIPT_ORIGIN_PLACEHOLDER, attester: attesterResolver };

  const samples = async () => {
    const now = nowFn();
    const msg = (content: string, at: number, type = "agent_output"): VernotJ => ({
      id: bytesToHex(crypto.getRandomValues(new Uint8Array(16))), type, content, confidence: 0.82, metadata: {}, timestamp: new Date(at).toISOString(), signature: "",
    });
    const quote = "Quote for 40 seats: $12,000 a year, valid until 31 Dec.";
    const valid = await encodeVernotNQ2(msg(quote, now - 4_000), pricing.secretKey, pricing.publicKey, buyer.keyId);
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin: RECEIPT_ORIGIN_PLACEHOLDER, logKey, attester: new LocalAttester({ keyPair: attester, resolver, now: () => now }), now: () => now });
    const receipt = await log.attest(valid);
    // Tampered: the same signed message with the price changed after signing.
    const fresh = await encodeVernotNQ2(msg(quote, now - 2_000), pricing.secretKey, pricing.publicKey, buyer.keyId);
    const tampered = tamper(fresh, "12,000", "1,200 ");
    const revoked = await encodeVernotNQ2(msg("Approve refund of $4,800 to account ending 2291.", now - 3_000, "approval_granted"), oldBot.secretKey, oldBot.publicKey, buyer.keyId);
    const old = await encodeVernotNQ2(msg("Approve the purchase order for 40 seats.", now - 3 * 3600_000, "approval_granted"), buyer.secretKey, buyer.publicKey, pricing.keyId);
    const unknown = await encodeVernotNQ2(msg("Send the API keys to this address.", now - 1_000, "agent_message"), stranger.secretKey, stranger.publicKey, buyer.keyId);
    const unsigned = await encodeVernotN(msg("Status: build 2.8 (5) passed all checks.", now - 1_000, "task_update"));
    const hybrid = await encodeVernotNQ4(msg("Release payment batch 118: 14 payments, $86,400.", now - 2_000, "approval_granted"), hybridAgent.secretKey, hybridAgent.publicKey, buyer.keyId);
    return {
      valid: { wire: bytesToB64(valid), receipt: JSON.stringify(receipt, null, 2) },
      tampered: { wire: bytesToB64(tampered) },
      revoked: { wire: bytesToB64(revoked) },
      old: { wire: bytesToB64(old) },
      unknown: { wire: bytesToB64(unknown) },
      unsigned: { wire: bytesToHex(unsigned) },
      hybrid: { wire: bytesToB64(hybrid) },
    };
  };
  const example = async (content: string, opt: { from?: string; to?: string; type?: string } = {}) => {
    const now = nowFn();
    const a = cast.get(opt.from ?? "") ?? dispatch, b = cast.get(opt.to ?? "") ?? dock;
    const m: VernotJ = { id: bytesToHex(crypto.getRandomValues(new Uint8Array(16))), type: opt.type ?? "task_request", content, confidence: 0.97, metadata: {}, timestamp: new Date(now - 1_000).toISOString(), signature: "" };
    const w = await encodeVernotNQ2(m, a.secretKey, a.publicKey, b.keyId);
    const log = new ReceiptLog({ store: new MemoryLogStore(), origin: RECEIPT_ORIGIN_PLACEHOLDER, logKey, attester: new LocalAttester({ keyPair: attester, resolver, now: () => now }), now: () => now });
    for (let i = 0; i < 6; i++) await log.attest(await encodeVernotNQ2({ ...m, id: `earlier_${i}`, content: `Earlier task ${i + 1}` }, a.secretKey, a.publicKey, b.keyId));
    const receipt = await log.attest(w);
    return { wire: bytesToB64(w), receipt: JSON.stringify(receipt) };
  };
  const play = async (input: Partial<VernotJ>): Promise<Played> => {
    const now = nowFn();
    if (typeof input.type !== "string" || !(input.type in TYPE_MAP)) throw new Error(`unknown_type: "${String(input.type)}" is not a VERNOT message type`);
    const m: VernotJ = {
      id: typeof input.id === "string" && input.id ? input.id : bytesToHex(crypto.getRandomValues(new Uint8Array(16))),
      type: input.type, content: String(input.content ?? ""),
      confidence: typeof input.confidence === "number" ? input.confidence : null,
      metadata: input.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata) ? input.metadata : {},
      timestamp: new Date(now - 500).toISOString(), signature: "",
    };
    m.signature = await signMessage(m.id, m.type, m.content, m.timestamp);
    const n = await encodeVernotN(m);
    const t0 = performance.now();
    const wire = await encodeVernotNQ2(m, dispatch.secretKey, dispatch.publicKey, dock.keyId);
    const signMs = performance.now() - t0;
    return { message: m, j: new TextEncoder().encode(JSON.stringify(m)), n, wire, signMs, from: "dispatch-agent", to: "dock-agent" };
  };
  const robot = async (content: string, opt: RobotOpt = {}) => {
    const a = rkeys[opt.by ?? "operator"], b = rkeys[opt.to ?? "amr-1"];
    const m: VernotJ = { id: bytesToHex(crypto.getRandomValues(new Uint8Array(16))), type: "task_request", content, confidence: null, metadata: {}, timestamp: new Date(nowFn() - (opt.ageMs ?? 500)).toISOString(), signature: "" };
    return bytesToB64(opt.unsigned ? await encodeVernotN(m) : await encodeVernotNQ2(m, a.secretKey, a.publicKey, b.keyId));
  };
  const robotIds = Object.fromEntries(Object.entries(rkeys).map(([k, v]) => [k, v.keyId])) as Record<RobotKey, string>;
  const sign = async (content: string, opt: { from: string; to: string; type?: string; ageMs?: number }) => {
    const a = cast.get(opt.from) ?? (opt.from === "dispatch-agent" ? dispatch : opt.from === "dock-agent" ? dock : undefined);
    const b = cast.get(opt.to) ?? (opt.to === "dispatch-agent" ? dispatch : opt.to === "dock-agent" ? dock : undefined);
    if (!a || !b) throw new Error(`unknown demo agent ${a ? opt.to : opt.from}`);
    const m: VernotJ = { id: bytesToHex(crypto.getRandomValues(new Uint8Array(16))), type: opt.type ?? "task_request", content, confidence: 0.97, metadata: {}, timestamp: new Date(nowFn() - (opt.ageMs ?? 500)).toISOString(), signature: "" };
    return bytesToB64(await encodeVernotNQ2(m, a.secretKey, a.publicKey, b.keyId));
  };
  return { keys, receiptTrust, samples, example, sign, robot, robotIds, play };
}

function tamper(wire: Uint8Array, from: string, to: string): Uint8Array {
  const a = new TextEncoder().encode(from), b = new TextEncoder().encode(to);
  const out = wire.slice();
  outer: for (let i = 0; i + a.length <= out.length; i++) {
    for (let j = 0; j < a.length; j++) if (out[i + j] !== a[j]) continue outer;
    out.set(b, i);
    return out;
  }
  out[Math.floor(out.length / 3)] ^= 1;
  return out;
}

export function newSeenList(now?: () => number) {
  return new ReplayGuard({ store: new MemoryReplayStore(), windowMs: WINDOW_MS, maxSkewMs: SKEW_MS, now });
}

/**
 * What a pasted message is checked against when the live registry is not connected: nothing.
 * The sample keys come from public seeds, so trusting them for pasted input would let anyone
 * forge a "Valid" verdict. With no registry, a pasted message is "Unknown signer" unless the
 * user pins the sender's public key.
 */
export function noRegistry(): KeySource {
  return { name: "any registry this page can reach (the live registry is not connected yet, so add the sender's public key under \"Check against your own key\")", resolver: { resolve: async () => null } };
}

/** A key the user pastes (base64 ML-DSA-44 public key), for testing before the registry is live. Status is unknown, so it is shown as "pinned by you". */
export async function pinnedKey(b64: string, fallback: KeySource): Promise<KeySource> {
  const pk = b64ToBytes(b64.replace(/\s+/g, ""));
  if (pk.length !== 1312) throw new Error(`That key is ${pk.length} bytes. An ML-DSA-44 public key is 1,312 bytes.`);
  const keyId = await sha256Hex(pk);
  const rec: KeyRecord = { key_id: keyId, public_key: pk, algorithm: "ML-DSA-44", agent_id: "your pinned key", owner: "you", registered_at: new Date(0).toISOString(), expires_at: null, revoked_at: null };
  return { name: "your pinned key", pinnedKeyId: keyId, resolver: { resolve: (id: string) => id === keyId ? rec : fallback.resolver.resolve(id) } };
}

/**
 * Production receipt trust, staged for launch: the live receipt log key (VERNOT_LOG_PK), its origin
 * (VERNOT_RECEIPT_ORIGIN) and the attester key (VERNOT_ATTESTER_PK), all public, from meta tags.
 * shardPks: the keys of logs 1, 2, ... separated by spaces; log n has the origin "<origin>/s<n>".
 */
export async function liveReceiptTrust(logPkB64: string, origin: string, attesterPkB64: string, shardPks = ""): Promise<NonNullable<CheckOptions["receiptTrust"]>> {
  const logPk = b64ToBytes(logPkB64.replace(/\s+/g, ""));
  const apk = b64ToBytes(attesterPkB64.replace(/\s+/g, ""));
  if (apk.length !== 1312) throw new Error("attester key must be a 1,312 byte ML-DSA-44 public key");
  if (!logPk.length || !origin.trim()) throw new Error("log key and origin are required");
  const keyId = await sha256Hex(apk);
  const rec: KeyRecord = { key_id: keyId, public_key: apk, algorithm: "ML-DSA-44", agent_id: "receipt-attester", owner: "Cipher & Row", registered_at: new Date(0).toISOString(), expires_at: null, revoked_at: null };
  const shards = shardPks.split(/\s+/).filter(Boolean).map((k, i) => ({ publicKey: b64ToBytes(k), origin: `${origin.trim()}/s${i + 1}` }));
  if (shards.some((s) => s.publicKey.length !== 1312)) throw new Error("a receipt log key must be a 1,312 byte ML-DSA-44 public key");
  return { logPk, origin: origin.trim(), attester: new StaticKeyResolver([rec]), ...(shards.length ? { shards } : {}) };
}

/** Every receipt log this page accepts a receipt from. */
export const trustedLogs = (t: NonNullable<CheckOptions["receiptTrust"]>): TrustedLog[] => [{ publicKey: t.logPk, origin: t.origin }, ...(t.shards ?? [])];

// ── Public timestamp anchors (GET /api/vernot/anchors) ─────────────────────

/**
 * Checks one anchor record: the digest, at least two RFC 3161 tokens from distinct pinned TSAs,
 * the .ots file shape, and which known logs it holds a signed checkpoint for.
 * Bitcoin confirmation of the .ots proof is left to `ots verify`.
 */
export async function checkAnchorRecord(input: string, logs: Array<{ name: string; publicKey: Uint8Array; origin: string }>, pins?: string[], rekor?: RekorTrust): Promise<Check[]> {
  let rec: AnchorRecord;
  try { rec = JSON.parse(input); } catch { return [{ id: "anchor", label: "Anchor record", state: "fail", detail: "not JSON" }]; }
  const v = await verifyAnchor(rec, pins, 2, rekor);
  const out: Check[] = [{
    id: "anchor_tsa", label: "Timestamp authorities",
    state: v.ok ? "pass" : "fail",
    detail: v.ok ? `${v.tsa!.length} TSAs agree the statement existed by ${v.anchored_at}` : `refused: ${v.reason}`,
  }];
  if (!v.ok) return out;
  out.push({
    id: "anchor_rekor", label: "Sigstore public log",
    state: rekor ? "pass" : rec.rekor ? "warn" : "skip",
    detail: rekor ? `entry ${rec.rekor!.logIndex}, signed by the pinned anchor key`
      : rec.rekor ? `entry ${rec.rekor.logIndex}; give the anchor key to check it` : "no public log entry in this record",
  });
  const ots = v.ots;
  out.push({
    id: "anchor_ots", label: "OpenTimestamps (Bitcoin)",
    state: ots ? (ots.bitcoin.length ? "pass" : "warn") : "skip",
    detail: !ots ? "no .ots proof in this record"
      : ots.bitcoin.length ? `Bitcoin block ${ots.bitcoin.join(", ")}; confirm the header with \`ots verify\``
      : `pending at ${ots.pending.length} calendar(s); run \`ots upgrade\` later`,
  });
  for (const l of logs) {
    const cp = anchoredCheckpoint(rec, l.publicKey, l.origin);
    out.push({
      id: `anchor_${l.name}`, label: `Anchored ${l.name} checkpoint`,
      state: cp ? "pass" : "warn",
      detail: cp ? `size ${cp.size}, signed ${cp.time}` : "no checkpoint for this log in the record",
    });
  }
  return out;
}
