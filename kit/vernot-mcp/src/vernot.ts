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
import { fileReplayGuard } from "./replayFile.js";

const cjs = <T>(ns: T): T => ((ns as { default?: T }).default ?? ns);
const nq = cjs(nqNs), bqe = cjs(bqeNs), signable = cjs(signableNs), replay = cjs(replayNs), batch = cjs(batchNs), verifier = cjs(verifierNs);
import type { VernotJ } from "../../../src/vernot/core";

export interface Keys {
  signPublic: Uint8Array;
  signSecret: Uint8Array;
  kemPublic: Uint8Array;
  kemSecret: Uint8Array;
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export function home(): string {
  return process.env.VERNOT_HOME ?? join(homedir(), ".vernot");
}

/** Load this agent's keys, creating them on first use. */
export function loadKeys(dir = home()): Keys {
  const file = join(dir, "keys.json");
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const s = ml_dsa44.keygen(randomBytes(32));
    const k = ml_kem768_x25519.keygen(randomBytes(32));
    writeFileSync(file, JSON.stringify({
      sign_public: b64(s.publicKey), sign_secret: b64(s.secretKey),
      kem_public: b64(k.publicKey), kem_secret: b64(k.secretKey),
    }), { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  const j = JSON.parse(readFileSync(file, "utf8"));
  return { signPublic: unb64(j.sign_public), signSecret: unb64(j.sign_secret), kemPublic: unb64(j.kem_public), kemSecret: unb64(j.kem_secret) };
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
  return { format: "VERNOT-NQ v2", to: recipientKeyId, wire_b64: b64(wire), message, ...(await publicKeys(keys)) };
}

export async function encrypt(d: Draft, recipientPublicKeyB64: string, keys: Keys) {
  const message = complete(d);
  const wire = await bqe.encodeVernotBQE(message, keys.signSecret, keys.signPublic, unb64(recipientPublicKeyB64));
  return { format: "VERNOT-BQE", wire_b64: b64(wire), message_id: message.id, ...(await publicKeys(keys)) };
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
export async function pinnedSender(keys: Keys, sender: { key_id?: string; public_key_b64?: string }): Promise<Peer | { error: "unknown_sender" | "sender_required" }> {
  const peers = await pinnedPeers(keys);
  let id = sender.key_id;
  if (!id && sender.public_key_b64) id = await keyId(unb64any(sender.public_key_b64));
  if (!id) return { error: "sender_required" };
  const p = peers.find((x) => x.key_id === id);
  if (!p) return { error: "unknown_sender" };
  if (sender.public_key_b64 && Buffer.compare(Buffer.from(unb64any(sender.public_key_b64)), Buffer.from(p.public_key)) !== 0) return { error: "unknown_sender" };
  return p;
}

export async function verify(wireB64: string, senderPublicKeyB64: string, keys: Keys, opts: { allowBatch?: boolean } = {}) {
  const guard = replayGuard();
  const wire = unb64(wireB64);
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
  if (wire[0] === 0x0f) {
    const r = await nq.decodeVernotNQ(wire, pk, { replayGuard: guard });
    return r.verified
      ? { verified: true, format: "VERNOT-NQ", sender_key_id: r.keyId, message: r.msg }
      : { verified: false, format: "VERNOT-NQ", sender_key_id: r.keyId, reject_reason: r.rejectReason };
  }
  if (wire[0] === 0x08) {
    const r = await bqe.decodeVernotBQE(wire, pk, keys.kemSecret, { replayGuard: guard });
    return r.verified
      ? { verified: true, format: "VERNOT-BQE", sender_key_id: r.keyId, message: r.msg }
      : { verified: false, format: "VERNOT-BQE", sender_key_id: r.keyId, reject_reason: r.rejectReason };
  }
  return { verified: false, reject_reason: "unknown_version" };
}
