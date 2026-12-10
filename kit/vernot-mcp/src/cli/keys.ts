// SPDX-License-Identifier: Apache-2.0
/** Where the signing key comes from: a local file made on first use, or AWS KMS. */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { sdk, idFile, env, kms, type VernotIdentity, type KeyRecord } from "./ref.js";
import { signingKey } from "../vernot.js";

export interface KeyOptions {
  /** "aws:<key id, ARN or alias>" to sign in AWS KMS. Unset: the local key file. */
  kms?: string;
  identityPath?: string;
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export function vernotHome(e: NodeJS.ProcessEnv = process.env): string {
  return e.VERNOT_HOME || join(homedir(), ".vernot");
}

/** The signing identity and a short note of where it lives. A half-set KMS config fails, never falls back. */
export async function signingIdentity(o: KeyOptions = {}): Promise<{ id: VernotIdentity; source: string }> {
  const e = o.env ?? process.env;
  if (o.kms) {
    const m = /^aws(?:-kms)?:(?:\/\/)?(.+)$/.exec(o.kms);
    if (!m) throw new Error(`--kms ${o.kms}: use aws:<key id, ARN or alias>, for example aws:alias/my-agent`);
    const region = e.AWS_REGION ?? e.AWS_DEFAULT_REGION;
    if (!region) throw new Error("--kms: set AWS_REGION");
    if (!e.AWS_ACCESS_KEY_ID || !e.AWS_SECRET_ACCESS_KEY) throw new Error("--kms: set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY");
    const pinned = e.VERNOT_KMS_PUBLIC_KEY ? env.fromB64url(e.VERNOT_KMS_PUBLIC_KEY) : undefined;
    const s = await kms.awsKmsSigner({
      keyId: m[1], region, publicKey: pinned, endpoint: e.VERNOT_KMS_ENDPOINT, fetch: o.fetch,
      credentials: { accessKeyId: e.AWS_ACCESS_KEY_ID, secretAccessKey: e.AWS_SECRET_ACCESS_KEY, sessionToken: e.AWS_SESSION_TOKEN },
    });
    return { id: await sdk.kmsIdentity(s), source: `AWS KMS ${m[1]}` };
  }
  if (o.identityPath) return { id: await idFile.loadOrCreateIdentity(o.identityPath), source: o.identityPath };
  // The same key the MCP tools sign with (see signingKey in ../vernot.ts).
  const k = await signingKey(vernotHome(e));
  return { id: { alg: k.alg, keyId: k.keyId, publicKey: k.publicKey, secretKey: k.secretKey }, source: k.source };
}

export interface PublicKeyJson { key_id: string; algorithm: string; public_key: string }

export const publicKeyJson = (id: VernotIdentity): PublicKeyJson =>
  ({ key_id: id.keyId, algorithm: id.alg, public_key: env.b64url(id.publicKey) });

/** A key record from a public key the caller already decided to trust. */
export function keyRecord(k: { key_id: string; public_key: string; algorithm?: string }): KeyRecord {
  return {
    key_id: k.key_id, public_key: env.fromB64url(k.public_key), algorithm: (k.algorithm ?? "ML-DSA-44") as KeyRecord["algorithm"],
    agent_id: "", owner: "", registered_at: "1970-01-01T00:00:00.000Z", expires_at: null, revoked_at: null,
  };
}

/** Trusted peers: a JSON list of { key_id, public_key (base64url), algorithm? }, as `vernot-mcp key` prints. */
export function readPeers(path?: string): KeyRecord[] {
  if (!path) return [];
  const list = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (!Array.isArray(list)) throw new Error(`${path}: expected a JSON list of peers`);
  return list.map((p, i) => {
    if (!p || typeof p.key_id !== "string" || typeof p.public_key !== "string") throw new Error(`${path}: peer ${i} needs key_id and public_key`);
    return keyRecord(p);
  });
}
