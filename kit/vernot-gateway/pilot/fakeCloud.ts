// SPDX-License-Identifier: Apache-2.0
/**
 * A local stand in for VERNOT Cloud, for the pilot checks (pilot.mjs). No network, no account.
 *
 * It runs the same code the Cloud runs for the parts the gateway touches:
 * - key registration: the proof of possession check the Cloud makes on what the `register` command
 *   prints (what the dashboard's Gateways page takes), with an in memory key list. Only open code,
 *   so the pilot runs from the open repo too;
 * - POST /v1/stamp: x-api-key, blind or full body, ReceiptLog + LocalAttester, 422 on a refusal,
 *   Idempotency-Key (same key and body: the stored receipt, no new log entry; same key, other
 *   body: 409 idempotency_key_reused).
 * - POST /v1/gateway/doctor: keeps the self check reports `gateway.mjs doctor` sends (API key as bearer).
 * Knobs for the checks: an outage (503 or a dropped connection) and "stamp, then lose the answer".
 * pilot.mjs runs it in its own process (`serveFakeCloud`) and drives it over /_pilot/*, so its
 * signing work does not slow the process that measures latency.
 */
import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { REGISTER_POP_CONTEXT, registrationClaimBytes } from "../../../src/vernot/registrationProof";
import { ReceiptLog, MemoryLogStore } from "../../../src/vernot/receipts/log";
import { LocalAttester, AttestError } from "../../../src/vernot/receipts/attester";
import { verifyReceipt, type Receipt } from "../../../src/vernot/receipts/attestation";
import { generateMLDSA44KeyPair } from "../../../src/vernot/encoderNQ";
import { StaticKeyResolver, type KeyRecord } from "../../../src/vernot/verifier";
import { fromB64url } from "../../../src/vernot/mcpEnvelope";

export interface FakeCloudOptions { apiKey: string; owner: string; port?: number }

export interface FakeCloudStats {
  /** Every POST /v1/stamp that reached the service (outage answers included). */
  stampCalls: number;
  /** Log entries per attested digest (attestation.message_sha256). A duplicate shows as a count over 1. */
  perDigest: Map<string, number>;
  /** Answers served from the idempotency store (a retry of something already stamped). */
  idempotentReplays: number;
  /** Request bodies the service saw, to prove blind requests carry no content. */
  bodies: Buffer[];
  refused: string[];
  /** Stamp calls per `vernot-route` label ("" when none was sent). */
  routes: Map<string, number>;
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

class RegistrationError extends Error { constructor(readonly code: "invalid_proof" | "invalid_key" | "exists" | "forbidden") { super(code); } }

/** The account's key list: ML-DSA-44 keys registered with a proof of possession, as the Cloud checks it. */
class PilotKeys {
  private byId = new Map<string, KeyRecord>();
  constructor(private owner: string) {}
  resolve(keyId: string): KeyRecord | null { return this.byId.get(keyId) ?? null; }
  register(r: { agent_id: string; algorithm: string; public_key: Uint8Array; pop?: { issued_at: string; signature: Uint8Array } }): KeyRecord {
    if (r.algorithm !== "ML-DSA-44" || r.public_key.length !== 1312) throw new RegistrationError("invalid_key");
    const key_id = sha(r.public_key);
    const t = Date.parse(r.pop?.issued_at ?? "");
    // Same window as the Cloud: issued in the last 5 minutes, at most 30 s ahead.
    if (!r.pop || !Number.isFinite(t) || t > Date.now() + 30_000 || Date.now() - t > 300_000) throw new RegistrationError("invalid_proof");
    const claim = registrationClaimBytes({ owner: this.owner, agent_id: r.agent_id, key_id, algorithm: "ML-DSA-44", issued_at: r.pop.issued_at });
    let ok = false;
    try { ok = ml_dsa44.verify(r.pop.signature, claim, r.public_key, { context: REGISTER_POP_CONTEXT }); } catch { ok = false; }
    if (!ok) throw new RegistrationError("invalid_proof");
    if (this.byId.has(key_id)) throw new RegistrationError("exists");
    if ([...this.byId.values()].some((k) => k.agent_id === r.agent_id && k.owner !== this.owner)) throw new RegistrationError("forbidden");
    const rec: KeyRecord = { key_id, public_key: r.public_key, algorithm: "ML-DSA-44", agent_id: r.agent_id, owner: this.owner,
      registered_at: new Date().toISOString(), expires_at: null, revoked_at: null };
    this.byId.set(key_id, rec);
    return rec;
  }
}

export async function startFakeCloud(o: FakeCloudOptions) {
  const registry = new PilotKeys(o.owner);
  const attesterKey = await generateMLDSA44KeyPair(), logKey = await generateMLDSA44KeyPair();
  const origin = "pilot.vernot.invalid/receipts/v1";
  const log = new ReceiptLog({
    store: new MemoryLogStore(), origin, logKey,
    attester: new LocalAttester({ keyPair: attesterKey, resolver: registry }), signerResolver: registry,
  });
  const attesterRecord: KeyRecord = {
    key_id: sha(attesterKey.publicKey), public_key: attesterKey.publicKey, algorithm: "ML-DSA-44", agent_id: "attester",
    owner: "vernot", registered_at: "2026-01-01T00:00:00.000Z", expires_at: null, revoked_at: null,
  };
  const stats: FakeCloudStats = { stampCalls: 0, perDigest: new Map(), idempotentReplays: 0, bodies: [], refused: [], routes: new Map() };
  const idem = new Map<string, { body: string; receipt: Receipt }>();
  let outage: false | "503" | "reset" = false;
  let loseAnswers = 0;
  /** Self check reports from `gateway.mjs doctor` (POST /v1/gateway/doctor, API key as bearer). */
  const doctorReports: { key_id: string | null; ok: boolean; failed: string[] }[] = [];

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => void (async () => {
      const body = Buffer.concat(chunks);
      const json = (status: number, v: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
      if (req.method === "POST" && req.url === "/v1/gateway/doctor") {
        if (req.headers.authorization !== `Bearer ${o.apiKey}`) return json(401, { error: "unauthorized" });
        try {
          const r = JSON.parse(body.toString("utf8")) as { vernot_doctor?: number; ok?: boolean; gateway?: { key_id?: string | null }; checks?: { id: string; status: string }[] };
          if (r.vernot_doctor !== 1 || !Array.isArray(r.checks)) return json(400, { error: "invalid_report" });
          doctorReports.push({ key_id: r.gateway?.key_id ?? null, ok: r.ok === true, failed: r.checks.filter((c) => c.status === "fail").map((c) => c.id) });
        } catch { return json(400, { error: "invalid_report" }); }
        return json(201, { stored: true });
      }
      if (req.headers["x-api-key"] !== o.apiKey) return json(401, { error: "unauthorized" });
      if (req.method === "POST" && req.url?.startsWith("/_pilot/")) {
        const m = body.length ? JSON.parse(body.toString("utf8")) as Record<string, unknown> : {};
        if (req.url === "/_pilot/outage") { outage = (m.mode as typeof outage) ?? false; return json(200, {}); }
        if (req.url === "/_pilot/lose") { loseAnswers = Number(m.n) || 0; return json(200, {}); }
        if (req.url === "/_pilot/verify") return json(200, await verify(m.receipt as Receipt, m.wire as string));
        if (req.url === "/_pilot/stats") {
          return json(200, {
            stampCalls: stats.stampCalls, logSize: log.size(), idempotentReplays: stats.idempotentReplays, refused: stats.refused,
            duplicates: [...stats.perDigest].filter(([, n]) => n !== 1).length, digests: stats.perDigest.size,
            bodySizes: [...new Set(stats.bodies.map((x) => x.length))], routes: Object.fromEntries(stats.routes),
            doctor: doctorReports,
            contentSeen: typeof m.marker === "string" ? stats.bodies.some((x) => x.includes(m.marker as string)) : null,
          });
        }
        return json(404, { error: "not_found" });
      }
      if (req.method === "POST" && req.url === "/v1/gateways/keys") {
        // What the dashboard's Gateways page does with the pasted `register` output.
        try {
          const r = JSON.parse(body.toString("utf8")) as { agent_id: string; algorithm: "ML-DSA-44"; public_key_b64: string; pop: { issued_at: string; signature_b64: string } };
          const rec = registry.register({
            public_key: new Uint8Array(Buffer.from(r.public_key_b64, "base64")), algorithm: r.algorithm, agent_id: r.agent_id,
            pop: r.pop && { issued_at: r.pop.issued_at, signature: new Uint8Array(Buffer.from(r.pop.signature_b64, "base64")) },
          });
          return json(201, { key_id: rec.key_id, agent_id: rec.agent_id });
        } catch (e) {
          return json(e instanceof RegistrationError ? 400 : 500, { error: e instanceof RegistrationError ? e.code : "internal" });
        }
      }
      if (req.method !== "POST" || req.url !== "/v1/stamp") return json(404, { error: "not_found" });
      stats.stampCalls++;
      if (outage === "reset") { req.socket.destroy(); return; }
      if (outage === "503") return json(503, { error: "unavailable" });
      stats.bodies.push(body);
      { const r = req.headers["vernot-route"]; const label = typeof r === "string" ? r : ""; stats.routes.set(label, (stats.routes.get(label) ?? 0) + 1); }
      const key = req.headers["idempotency-key"];
      const k = typeof key === "string" ? key : undefined;
      const bodySha = sha(body);
      if (k && idem.has(k)) {
        const prev = idem.get(k)!;
        if (prev.body !== bodySha) return json(409, { error: "idempotency_key_reused" });
        stats.idempotentReplays++;
        return json(200, { stamped: true, receipt: prev.receipt });
      }
      let receipt: Receipt;
      try { receipt = await log.attest(new Uint8Array(body)); } catch (e) {
        if (e instanceof AttestError) { stats.refused.push(e.code); return json(422, { stamped: false, reject_reason: e.code }); }
        return json(500, { error: "internal" });
      }
      const d = receipt.attestation.message_sha256;
      stats.perDigest.set(d, (stats.perDigest.get(d) ?? 0) + 1);
      if (k) idem.set(k, { body: bodySha, receipt });
      // Stamped and logged, but the answer never reaches the gateway: its retry must not log it twice.
      if (loseAnswers > 0) { loseAnswers--; return json(503, { error: "unavailable" }); }
      return json(200, { stamped: true, receipt });
    })().catch(() => { try { res.writeHead(500); res.end(); } catch { /* gone */ } }));
  });
  /** verifyReceipt as any holder of the wire would run it, trusting this log and attester. */
  const verify = (receipt: Receipt, wireB64url: string) => verifyReceipt(receipt, fromB64url(wireB64url), {
    resolver: new StaticKeyResolver([attesterRecord]), logs: [{ publicKey: logKey.publicKey, origin }], signerResolver: registry,
  });
  await new Promise<void>((r) => server.listen(o.port ?? 0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  return {
    url: base,
    stampUrl: `${base}/v1/stamp`,
    stats,
    /** Log entries in total. */
    logSize: () => log.size(),
    setOutage(mode: false | "503" | "reset") { outage = mode; },
    /** The next `n` stamps are logged but answered 503, as if the answer was lost. */
    loseNextAnswers(n: number) { loseAnswers = n; },
    async register(registration: unknown) {
      const r = await fetch(`${base}/v1/gateways/keys`, { method: "POST", headers: { "x-api-key": o.apiKey, "content-type": "application/json" }, body: JSON.stringify(registration) });
      return { status: r.status, body: await r.json() as Record<string, unknown> };
    },
    verify,
    close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}

/** Entry for its own process: prints {"fake_cloud": "<base url>"} once listening. */
export async function serveFakeCloud(apiKey: string, owner: string) {
  const c = await startFakeCloud({ apiKey, owner });
  process.stdout.write(JSON.stringify({ fake_cloud: c.url }) + "\n");
  process.once("SIGTERM", () => { void c.close().finally(() => process.exit(0)); });
}
