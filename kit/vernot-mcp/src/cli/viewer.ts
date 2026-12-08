// SPDX-License-Identifier: Apache-2.0
/**
 * `vernot-mcp trail`: a local page that shows each trail as calls and results, checks every
 * signature and the chain, exports shareable traces and shows what tampering looks like.
 * Listens on 127.0.0.1 only and answers only requests whose Host is that address, so a web
 * page cannot read trails through DNS rebinding. No CORS headers.
 */
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { trail, env, verifier, signedJ, type TrailRecord, type KeyRecord } from "./ref.js";
import { checkTrace, listTrails, makeTrace, readMeta, readRecords } from "./store.js";
import { keyRecord } from "./keys.js";
import { VIEWER_HTML } from "./viewer-page.js";

export interface ViewerOptions {
  dir: string; port?: number; host?: string;
  /** Key ids the person trusts (this machine's key and pinned peers). A trail signed by any other key is flagged. */
  trustedKeyIds?: string[];
}

const SAFE_NAME = /^[\w.-]+\.jsonl$/;

/** One record changed the way an attacker would: a value edited, or else one signature byte flipped. */
export function tamper(records: TrailRecord[], seq: number): { records: TrailRecord[]; what: string } {
  const rs = JSON.parse(JSON.stringify(records)) as TrailRecord[];
  const rec = rs.find((r) => r.seq === seq);
  if (!rec) throw new Error("no such record");
  if (rec.values && Object.keys(rec.values).length) {
    const k = Object.keys(rec.values)[0];
    rec.values[k] = { tampered: true, was: rec.values[k] };
    return { records: rs, what: `edited the recorded ${k}` };
  }
  const e = rec.envelope as { wire?: string };
  const wire = env.fromB64url(e.wire ?? "");
  wire[wire.length - 1] ^= 0x01;
  e.wire = env.b64url(wire);
  return { records: rs, what: "flipped one bit of the signed message" };
}

export interface RecordView { msgId?: string; name?: string; action?: string; reason?: string; ms?: number; isError?: boolean; content?: string; metadata?: Record<string, unknown> }

/** What the page shows for a record, read from its signed message (archive mode). Unreadable: empty. */
export async function recordView(rec: TrailRecord, peers: KeyRecord[]): Promise<RecordView> {
  try {
    const e = rec.envelope as unknown as { key_id?: string };
    const vo = { mode: "archive" as const, resolver: new verifier.StaticKeyResolver(peers), recipientKeyIds: [e.key_id ?? ""] };
    const r = signedJ.isSignedJ(rec.envelope) ? await signedJ.verifySignedJ(rec.envelope, vo) : await verifier.verifyVernot(env.fromEnvelope(rec.envelope), vo);
    if (!r.verified) return {};
    const meta = r.msg.metadata as Record<string, unknown>;
    const p = (meta.vernot_proxy ?? {}) as { action?: string; reason?: string; ms?: number };
    let body: { name?: unknown; isError?: unknown } = {};
    try { body = JSON.parse(r.msg.content); } catch { /* digest of a large body */ }
    return {
      msgId: r.msg.id, name: typeof body.name === "string" ? body.name : undefined, action: p.action, reason: p.reason, ms: p.ms,
      isError: body.isError === true, content: r.msg.content, metadata: meta,
    };
  } catch { return {}; }
}

export function startViewer(o: ViewerOptions): Promise<{ server: Server; url: string }> {
  const host = o.host ?? "127.0.0.1";
  const server = createServer(async (req, res) => {
    const send = (status: number, body: string, type = "application/json; charset=utf-8", extra: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer", ...extra });
      res.end(body);
    };
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    if (![`${host}:${port}`, `localhost:${port}`].includes(req.headers.host ?? "")) return send(421, '{"error":"wrong host"}');
    if (req.method !== "GET") return send(405, '{"error":"GET only"}');
    const url = new URL(req.url ?? "/", `http://${host}`);
    const parts = url.pathname.split("/").filter(Boolean);
    try {
      if (url.pathname === "/") {
        return send(200, VIEWER_HTML, "text/html; charset=utf-8", {
          "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; frame-ancestors 'none'",
          "x-frame-options": "DENY",
        });
      }
      if (url.pathname === "/api/trails") return send(200, JSON.stringify(listTrails(o.dir)));
      const name = decodeURIComponent(parts[2] ?? "");
      if (parts[0] !== "api" || !SAFE_NAME.test(name)) return send(404, '{"error":"not found"}');
      const file = join(o.dir, name);
      const meta = readMeta(file);
      const records = readRecords(file);
      const peers = meta ? [keyRecord(meta.signer)] : [];
      if (parts[1] === "trail") {
        const report = await trail.verifyTrail(records, peers);
        const shown = await Promise.all(records.map(async (r) => ({ ...r, view: await recordView(r, peers) })));
        // The signer comes from the unsigned .meta.json, so a green check only means something for a known key.
        const signer_pinned = o.trustedKeyIds ? Boolean(meta && o.trustedKeyIds.includes(meta.signer.key_id)) : null;
        return send(200, JSON.stringify({ meta, records: shown, report, signer_pinned }));
      }
      if (parts[1] === "tamper") {
        const t = tamper(records, Number(url.searchParams.get("seq")));
        return send(200, JSON.stringify({ what: t.what, report: await trail.verifyTrail(t.records, peers) }));
      }
      if (parts[1] === "export") {
        const withValues = url.searchParams.get("values") === "1";
        const trace = makeTrace(file, withValues);
        const check = await checkTrace(trace);
        if (!check.ok) return send(409, JSON.stringify({ error: "this trail does not verify, so it was not exported", problems: check.problems }));
        const out = name.replace(/\.jsonl$/, withValues ? ".trace-full.json" : ".trace.json");
        return send(200, JSON.stringify(trace, null, 2), "application/json; charset=utf-8", { "content-disposition": `attachment; filename="${out}"` });
      }
      return send(404, '{"error":"not found"}');
    } catch (e) {
      return send(500, JSON.stringify({ error: (e as Error).message }));
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port ?? 4321, host, () => {
      const a = server.address();
      resolve({ server, url: `http://${host}:${typeof a === "object" && a ? a.port : o.port}/` });
    });
  });
}
