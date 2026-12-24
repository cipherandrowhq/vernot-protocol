// SPDX-License-Identifier: Apache-2.0
/**
 * The four VERNOT operations behind the MCP tools. Keys live in VERNOT_HOME
 * (default ~/.vernot) and never leave this machine.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
// Namespace imports: the reference code is loaded as CommonJS by tsx.
import * as nqNs from "../../../src/vernot/encoderNQ";
import * as bqeNs from "../../../src/vernot/encoderBQE";
import * as signableNs from "../../../src/vernot/signable";
import * as replayNs from "../../../src/vernot/replayGuard";
import * as batchNs from "../../../src/vernot/batchStream";
import * as verifierNs from "../../../src/vernot/verifier";
import * as idFileNs from "../../../src/vernot/identityFile";
import * as envNs from "../../../src/vernot/mcpEnvelope";
import { fileReplayGuard } from "./replayFile.js";

const cjs = <T>(ns: T): T => ((ns as { default?: T }).default ?? ns);
const nq = cjs(nqNs), bqe = cjs(bqeNs), signable = cjs(signableNs), replay = cjs(replayNs), batch = cjs(batchNs), verifier = cjs(verifierNs), idFile = cjs(idFileNs), env = cjs(envNs);
import type { VernotJ } from "../../../src/vernot/core";

export interface Keys {
  signPublic: Uint8Array;
  signSecret: Uint8Array;
  kemPublic: Uint8Array;
  kemSecret: Uint8Array;
  /** Where the signing key came from (identity.json, or a keys.json made by 0.1.0). */
  signSource: string;
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export function home(): string {
  return process.env.VERNOT_HOME || join(homedir(), ".vernot");
}

/**
 * This machine's ML-DSA-44 signing key: ONE key for the tools, `vernot-mcp key`, `run` and the
 * trail viewer. It lives in identity.json (the SDK's and Python's file). 0.1.0 also made a second
 * signing key in keys.json for the tools; where only that one exists (a tools-only install), it is
 * kept so peers that pinned it still verify. Where both exist, identity.json wins: it is the key
 * `vernot-mcp key` printed, which is what the docs tell people to give their peers.
 */
export async function signingKey(dir = home()): Promise<{ publicKey: Uint8Array; secretKey: Uint8Array; keyId: string; source: string; alg: "ML-DSA-44" }> {
  const idPath = join(dir, "identity.json"), legacy = join(dir, "keys.json");
  if (!existsSync(idPath) && existsSync(legacy)) {
    const j = readJsonIfPresent(legacy);
    if (typeof j.sign_public === "string" && typeof j.sign_secret === "string") {
      const publicKey = unb64(j.sign_public);
      return { publicKey, secretKey: unb64(j.sign_secret), keyId: await keyId(publicKey), source: legacy, alg: "ML-DSA-44" };
    }
  }
  const id = await idFile.loadOrCreateIdentity(idPath);
  if (id.alg !== "ML-DSA-44") throw new Error(`${idPath} holds an ${id.alg} key; the MCP tools sign with ML-DSA-44 only`);
  return { publicKey: id.publicKey, secretKey: id.secretKey, keyId: id.keyId, source: idPath, alg: "ML-DSA-44" };
}

/** This agent's keys, made on first use: the signing key (see signingKey) and the X-Wing encryption key in keys.json. */
/** The parsed file, or {} when it does not exist (one read, no separate exists check). */
function readJsonIfPresent(file: string): Record<string, string> {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return {}; throw e; }
  let j: unknown;
  try { j = JSON.parse(text); } catch { /* the parser's error quotes the file, which holds secret keys */ }
  if (!j || typeof j !== "object") throw new Error(`${file}: not a VERNOT key file`);
  return j as Record<string, string>;
}

export async function loadKeys(dir = home()): Promise<Keys> {
  const s = await signingKey(dir);
  const file = join(dir, "keys.json");
  let j: Record<string, string> = readJsonIfPresent(file);
  if (typeof j.kem_public !== "string" || typeof j.kem_secret !== "string") {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const k = ml_kem768_x25519.keygen(randomBytes(32));
    j = { ...j, kem_public: b64(k.publicKey), kem_secret: b64(k.secretKey) };
    writeFileSync(file, JSON.stringify(j), { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  return { signPublic: s.publicKey, signSecret: s.secretKey, kemPublic: unb64(j.kem_public), kemSecret: unb64(j.kem_secret), signSource: s.source };
}

export async function keyId(pk: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", pk)));
}

export async function publicKeys(keys: Keys) {
  return {
    signing_key_id: await keyId(keys.signPublic),
    signing_public_key_b64: b64(keys.signPublic),
    encryption_public_key_b64: b64(keys.kemPublic),
  };
}

export type Draft = Partial<VernotJ> & { type: string; content: string };

/** Fill the fields an agent should not have to think about. */
export function complete(d: Draft): VernotJ {
  return {
    id: d.id ?? `msg_${randomBytes(16).toString("hex")}`,
    type: d.type,
    content: d.content,
    confidence: d.confidence ?? null,
    metadata: d.metadata ?? {},
    timestamp: d.timestamp ?? new Date().toISOString(),
    signature: d.signature ?? "",
  };
}

export function check(d: Draft): { ok: true; message: VernotJ } | { ok: false; error: string } {
  const message = complete(d);
  try {
    signable.assertSignable(message);
    return { ok: true, message };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function sign(d: Draft, recipientKeyId: string, keys: Keys) {
  const message = complete(d);
  const wire = await nq.encodeVernotNQ2(message, keys.signSecret, keys.signPublic, recipientKeyId);
  return { format: "VERNOT-NQ v2", to: recipientKeyId, envelope: env.toEnvelope(wire), wire_b64: b64(wire), message, ...(await publicKeys(keys)) };
}

export async function encrypt(d: Draft, recipientPublicKeyB64: string, keys: Keys) {
  const message = complete(d);
  const wire = await bqe.encodeVernotBQE(message, keys.signSecret, keys.signPublic, unb64(recipientPublicKeyB64));
  return { format: "VERNOT-BQE", envelope: env.toEnvelope(wire), wire_b64: b64(wire), message_id: message.id, ...(await publicKeys(keys)) };
}

// Kept on disk in VERNOT_HOME, so a restarted server still refuses a replay.
let guardInstance: InstanceType<typeof replay.ReplayGuard> | undefined;
const replayGuard = () => (guardInstance ??= fileReplayGuard(join(home(), "replay-tools.log")));

/** base64 or base64url, as both encodings are in circulation for public keys. */
export const unb64any = (s: string) => new Uint8Array(Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"));

export interface Peer { key_id: string; public_key: Uint8Array; name?: string }

/**
 * Pinned senders: VERNOT_HOME/peers.json, a JSON list of { key_id, public_key (base64 or base64url),
 * name? }, written by `vernot-mcp peer add`. This machine's own key is always trusted.
 */
export async function pinnedPeers(keys: Keys, dir = home()): Promise<Peer[]> {
  const own: Peer = { key_id: await keyId(keys.signPublic), public_key: keys.signPublic, name: "this machine" };
  const file = join(dir, "peers.json");
  if (!existsSync(file)) return [own];
  const list = JSON.parse(readFileSync(file, "utf8")) as Array<{ key_id?: unknown; public_key?: unknown; name?: unknown }>;
  if (!Array.isArray(list)) throw new Error(`${file}: expected a JSON list`);
  const out: Peer[] = [own];
  for (const p of list) {
    if (typeof p?.key_id !== "string" || typeof p.public_key !== "string") throw new Error(`${file}: each peer needs key_id and public_key`);
    const pk = unb64any(p.public_key);
    // A pin whose key does not hash to its key_id is refused, never silently trusted.
    if ((await keyId(pk)) !== p.key_id) throw new Error(`${file}: peer ${p.key_id} public_key does not match its key_id`);
    out.push({ key_id: p.key_id, public_key: pk, ...(typeof p.name === "string" ? { name: p.name } : {}) });
  }
  return out;
}

/**
 * Picks the sender's key from the pinned peers only. The key a caller passes is used to choose
 * among them, never trusted on its own: a model can be talked into passing an attacker's key.
 */
export async function pinnedSender(keys: Keys, sender: { key_id?: string; public_key_b64?: string }, wire?: Uint8Array): Promise<Peer | { error: "key_unknown" | "key_mismatch" }> {
  const peers = await pinnedPeers(keys);
  let id = sender.key_id;
  if (!id && sender.public_key_b64) id = await keyId(unb64any(sender.public_key_b64));
  // Not given: read it from the wire (spec 6.3 key_id). It still has to be a pinned peer.
  if (!id && wire) id = wireKeyId(wire);
  if (!id) return { error: "key_unknown" };
  const p = peers.find((x) => x.key_id === id);
  if (!p) return { error: "key_unknown" };
  if (sender.public_key_b64 && Buffer.compare(Buffer.from(unb64any(sender.public_key_b64)), Buffer.from(p.public_key)) !== 0) return { error: "key_mismatch" };
  return p;
}

/** The signer's key_id as the wire states it (NQ, NQ2, BQE), or undefined. Not a check: the signature is. */
export function wireKeyId(wire: Uint8Array): string | undefined {
  try { return env.toEnvelope(wire).key_id; } catch { return undefined; }
}

/**
 * The wire from what a caller passed: a spec 6.3 envelope (object or JSON text, as the SDK and
 * withVernot send it), or the wire bytes in base64 or base64url.
 */
export function wireFrom(input: { wire_b64?: string; envelope?: unknown }): Uint8Array {
  if (input.envelope !== undefined && input.envelope !== null && input.envelope !== "") {
    let e = input.envelope;
    if (typeof e === "string") { try { e = JSON.parse(e); } catch { throw new Error("invalid_message: envelope is not JSON"); } }
    return env.fromEnvelope(e);
  }
  if (typeof input.wire_b64 !== "string" || !input.wire_b64) throw new Error("invalid_message: give wire_b64 or envelope");
  const t = input.wire_b64.trim();
  if (t.startsWith("{")) return wireFrom({ envelope: t }); // an envelope pasted into wire_b64
  return unb64any(t);
}

export async function verify(wireIn: string | Uint8Array, senderPublicKeyB64: string, keys: Keys, opts: { allowBatch?: boolean } = {}) {
  const guard = replayGuard();
  const wire = typeof wireIn === "string" ? unb64any(wireIn) : wireIn;
  const pk = unb64any(senderPublicKeyB64);
  if (wire[0] === batch.NB) {
    // Batch-signed log message (spec 8.6): off unless the caller opts in.
    const me = await keyId(keys.signPublic);
    const rec = {
      key_id: await keyId(pk), public_key: pk, algorithm: "ML-DSA-44" as const, agent_id: "", owner: "",
      registered_at: "1970-01-01T00:00:00Z", expires_at: null, revoked_at: null, formats: ["NQ", "NQ2", "NB"],
    };
    const r = await batch.verifyBatchMessage(wire, {
      mode: "live", resolver: new verifier.StaticKeyResolver([rec]), recipientKeyIds: [me], replayGuard: guard, allowBatch: !!opts.allowBatch,
    });
    return r.verified
      ? { verified: true, format: "VERNOT-NB", sender_key_id: r.keyId, batch_id: r.batchId, index: r.index, size: r.size, message: r.msg }
      : { verified: false, format: "VERNOT-NB", sender_key_id: r.keyId, reject_reason: r.rejectReason };
  }
  if (wire[0] === 0x11) {
    const me = await keyId(keys.signPublic);
    const r = await nq.decodeVernotNQ2(wire, pk, { replayGuard: guard, recipientKeyIds: [me] });
    return r.verified
      ? { verified: true, format: "VERNOT-NQ v2", sender_key_id: r.keyId, message: r.msg }
      : { verified: false, format: "VERNOT-NQ v2", sender_key_id: r.keyId, reject_reason: r.rejectReason };
  }
  // Legacy forms have no recipient binding (spec 8.2, 9.4): refused, as the reference verifier does by default.
  if (wire[0] === 0x0f) return { verified: false, format: "VERNOT-NQ", reject_reason: "legacy_version" };
  if (wire[0] === 0x08 && (wire[4] === 0x01 || wire[4] === 0x02)) return { verified: false, format: "VERNOT-BQE", reject_reason: "legacy_suite" };
  if (wire[0] === 0x08) {
    const r = await bqe.decodeVernotBQE(wire, pk, keys.kemSecret, { replayGuard: guard });
    return r.verified
      ? { verified: true, format: "VERNOT-BQE", sender_key_id: r.keyId, message: r.msg }
      : { verified: false, format: "VERNOT-BQE", sender_key_id: r.keyId, reject_reason: r.rejectReason };
  }
  return { verified: false, reject_reason: "unknown_version" };
}
