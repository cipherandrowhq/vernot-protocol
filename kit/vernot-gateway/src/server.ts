#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * VERNOT gateway, Node server for the container. See ../README.md.
 *
 *   node gateway.mjs keygen <file>     write a new ML-DSA-44 key file (mode 0600)
 *   node gateway.mjs                   serve, configured from env
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGateway, type GatewayRoute } from "../../../src/vernot/gateway/gateway";
import { memoryReceiptStore, type ReceiptStore, type StampConfig, type StampRecord } from "../../../src/vernot/gateway/stamp";
import { createIdentity, kmsIdentity, type VernotIdentity } from "../../../src/vernot/sdk";
import { awsKmsSigner } from "../../../src/vernot/kms/awsKms";
import { b64url, fromB64url } from "../../../src/vernot/mcpEnvelope";
import type { KeyRecord } from "../../../src/vernot/verifier";

interface PeerFile { key_id: string; public_key: string; algorithm?: string; agent_id?: string; owner?: string; expires_at?: string | null; revoked_at?: string | null }
interface ConfigFile { routes: GatewayRoute[]; peers: PeerFile[]; format?: "binary" | "json" }

const env = process.env;
const die = (m: string): never => { console.error(`vernot-gateway: ${m}`); process.exit(1); };

async function keygen(path: string) {
  const id = await createIdentity();
  writeFileSync(path, JSON.stringify({ alg: id.alg, key_id: id.keyId, public_key: b64url(id.publicKey), secret_key: b64url(id.secretKey) }), { mode: 0o600, flag: "wx" });
  // `peer` is the entry to paste into your partner's config under "peers".
  const peer = { key_id: id.keyId, public_key: b64url(id.publicKey), owner: "" };
  console.log(JSON.stringify({ key_id: id.keyId, public_key: peer.public_key, peer }));
}

async function identity(): Promise<VernotIdentity> {
  if (env.VERNOT_GATEWAY_KMS_KEY_ID) {
    const region = env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? die("AWS_REGION is not set");
    const accessKeyId = env.AWS_ACCESS_KEY_ID ?? die("AWS_ACCESS_KEY_ID is not set");
    const secretAccessKey = env.AWS_SECRET_ACCESS_KEY ?? die("AWS_SECRET_ACCESS_KEY is not set");
    const pinned = env.VERNOT_GATEWAY_PUBLIC_KEY ? fromB64url(env.VERNOT_GATEWAY_PUBLIC_KEY) : undefined;
    const signer = await awsKmsSigner({
      keyId: env.VERNOT_GATEWAY_KMS_KEY_ID, region, publicKey: pinned, endpoint: env.VERNOT_KMS_ENDPOINT,
      credentials: { accessKeyId, secretAccessKey, sessionToken: env.AWS_SESSION_TOKEN },
    });
    return kmsIdentity(signer);
  }
  const file = env.VERNOT_GATEWAY_KEY_FILE ?? die("set VERNOT_GATEWAY_KEY_FILE or VERNOT_GATEWAY_KMS_KEY_ID");
  const k = JSON.parse(readFileSync(file, "utf8")) as { alg: "ML-DSA-44"; key_id: string; public_key: string; secret_key: string };
  if (k.alg !== "ML-DSA-44") die("key file: only ML-DSA-44 keys are supported");
  return { alg: k.alg, keyId: k.key_id, publicKey: fromB64url(k.public_key), secretKey: fromB64url(k.secret_key) };
}

function peers(list: PeerFile[]): KeyRecord[] {
  return list.map((p) => ({
    key_id: p.key_id, public_key: fromB64url(p.public_key), algorithm: (p.algorithm ?? "ML-DSA-44") as KeyRecord["algorithm"],
    agent_id: p.agent_id ?? "", owner: p.owner ?? "", registered_at: "1970-01-01T00:00:00.000Z",
    expires_at: p.expires_at ?? null, revoked_at: p.revoked_at ?? null,
  }));
}

/** The gateway's own limit is 1 MiB; a little headroom so it gives the 413 for bodies just over. */
const MAX_BODY_BYTES = (1 << 20) + 1024;
class BodyTooLarge extends Error {}

async function toRequest(req: IncomingMessage, base: string): Promise<Request> {
  // Stop reading past the limit instead of buffering whatever a caller sends.
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new BodyTooLarge();
    chunks.push(c as Buffer);
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks);
  return new Request(new URL(req.url ?? "/", base), { method: req.method, headers, body });
}

async function send(res: ServerResponse, r: Response) {
  res.statusCode = r.status;
  r.headers.forEach((v, k) => res.setHeader(k, v));
  res.end(Buffer.from(await r.arrayBuffer()));
}

/** Receipts as one JSON file each, named by the wire's SHA-256, so they survive a restart. */
function fileReceiptStore(dir: string): ReceiptStore {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return {
    put: (r) => writeFileSync(join(dir, `${r.message_sha256}.json`), JSON.stringify(r)),
    get: (sha) => {
      if (!/^[0-9a-f]{64}$/.test(sha)) return undefined;
      try { return JSON.parse(readFileSync(join(dir, `${sha}.json`), "utf8")) as StampRecord; } catch { return undefined; }
    },
  };
}

function stampConfig(): StampConfig | undefined {
  if (!env.VERNOT_GATEWAY_STAMP_URL) return undefined;
  const mode = env.VERNOT_GATEWAY_STAMP_MODE ?? "best_effort";
  if (mode !== "best_effort" && mode !== "required") die("VERNOT_GATEWAY_STAMP_MODE must be best_effort or required");
  return {
    url: env.VERNOT_GATEWAY_STAMP_URL,
    apiKey: env.VERNOT_GATEWAY_STAMP_KEY ?? die("VERNOT_GATEWAY_STAMP_KEY is not set"),
    mode: mode as StampConfig["mode"],
    blind: env.VERNOT_GATEWAY_STAMP_BLIND === "1" || env.VERNOT_GATEWAY_STAMP_BLIND === "true",
    store: env.VERNOT_GATEWAY_RECEIPT_DIR ? fileReceiptStore(env.VERNOT_GATEWAY_RECEIPT_DIR) : memoryReceiptStore(),
    onResult: (r) => process.stdout.write(JSON.stringify({ vernot_stamp: { message_sha256: r.message_sha256, status: r.status, reason: r.reason, log_index: r.receipt?.attestation.log_index } }) + "\n"),
  };
}

async function main() {
  if (process.argv[2] === "keygen") return keygen(process.argv[3] ?? die("usage: keygen <file>"));
  const cfgPath = env.VERNOT_GATEWAY_CONFIG ?? die("VERNOT_GATEWAY_CONFIG is not set");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as ConfigFile;
  const id = await identity();
  const handler = createGateway({
    identity: id, peers: peers(cfg.peers ?? []), routes: cfg.routes ?? [], format: cfg.format,
    localToken: env.VERNOT_GATEWAY_TOKEN,
    stamp: stampConfig(),
    audit: (e) => process.stdout.write(JSON.stringify({ vernot_audit: e }) + "\n"),
  });
  const port = Number(env.PORT ?? 8787), host = env.HOST ?? "0.0.0.0";
  const server = createServer((req, res) => {
    toRequest(req, `http://${req.headers.host ?? "localhost"}`).then(handler).then((r) => send(res, r)).catch((e) => {
      const big = e instanceof BodyTooLarge;
      res.statusCode = big ? 413 : 500; res.setHeader("content-type", "application/json"); res.setHeader("connection", "close");
      res.end(big ? '{"error":"body_too_large"}' : '{"error":"internal"}');
    });
  }).listen(port, host, () => {
    console.log(JSON.stringify({ vernot_gateway: "listening", host, port, key_id: id.keyId, routes: (cfg.routes ?? []).length, local_token: Boolean(env.VERNOT_GATEWAY_TOKEN), stamping: env.VERNOT_GATEWAY_STAMP_URL ? (env.VERNOT_GATEWAY_STAMP_MODE ?? "best_effort") : "off", blind: /^(1|true)$/.test(env.VERNOT_GATEWAY_STAMP_BLIND ?? "") }));
  });
  // Finish stamps in flight before exiting.
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => { server.close(); void handler.drain().finally(() => process.exit(0)); });
  }
}

main().catch((e) => die((e as Error).message));
