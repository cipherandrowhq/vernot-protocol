// SPDX-License-Identifier: Apache-2.0
/**
 * `node gateway.mjs doctor` and GET /v1/doctor: the gateway self check on Node (files, DNS, TCP,
 * TLS). The checks themselves are in src/vernot/gateway/doctor.ts.
 *
 *   node gateway.mjs doctor [--json] [--url http://localhost:8787] [--no-stamp] [--no-share]
 *
 * Exit 0 when no check failed, 1 otherwise.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { connect as tcpConnect, isIP } from "node:net";
import { connect as tlsConnect } from "node:tls";
import {
  classifyNetError, formatDoctor, runDoctor, shareDoctorReport,
  type DoctorDeps, type DoctorReport, type ProbeResult,
} from "../../../src/vernot/gateway/doctor";
import type { GatewayHandler } from "../../../src/vernot/gateway/gateway";
import type { VernotIdentity } from "../../../src/vernot/sdk";

export const DOCTOR_USAGE = "usage: doctor [--json] [--url http://localhost:8787] [--no-stamp] [--no-share]";

export interface DoctorArgs { json: boolean; url?: string; stamp: boolean; share: boolean }

export function parseDoctorArgs(argv: string[]): DoctorArgs | { error: string } {
  const a: DoctorArgs = { json: false, stamp: true, share: true };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === "--json") a.json = true;
    else if (x === "--no-stamp") a.stamp = false;
    else if (x === "--no-share") a.share = false;
    else if (x === "--url" || x.startsWith("--url=")) {
      const v = x === "--url" ? argv[++i] : x.slice(6);
      if (!v) return { error: "--url needs a value" };
      try { const u = new URL(v); if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(); } catch { return { error: `--url ${v} is not an http(s) URL` }; }
      a.url = v;
    } else return { error: `unknown option ${x}` };
  }
  return a;
}

/** DNS, then TCP, then (for https) a TLS handshake that checks the certificate. */
async function probe(u: URL, timeoutMs: number): Promise<ProbeResult> {
  const t0 = Date.now();
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  let address = host;
  if (!isIP(host)) {
    try { address = (await lookup(host)).address; } catch (e) {
      const c = (e as { code?: string }).code;
      return { ok: false, kind: "dns", code: c, message: (e as Error).message };
    }
  }
  return new Promise((resolve) => {
    const tls = u.protocol === "https:";
    const sock = tls ? tlsConnect({ host: address, port, servername: isIP(host) ? undefined : host }) : tcpConnect({ host: address, port });
    let done = false;
    const finish = (r: ProbeResult) => { if (done) return; done = true; clearTimeout(timer); sock.destroy(); resolve(r); };
    const timer = setTimeout(() => finish({ ok: false, kind: "timeout", message: `no answer in ${timeoutMs} ms` }), timeoutMs);
    sock.once(tls ? "secureConnect" : "connect", () => finish({ ok: true, ms: Date.now() - t0, address }));
    sock.once("error", (e) => {
      const n = classifyNetError(e);
      finish({ ok: false, kind: tls && n.kind === "other" ? "tls" : n.kind, code: n.code, message: n.message });
    });
  });
}

/** The real machine: files, network and clock. */
export function nodeDoctorDeps(over: Partial<DoctorDeps> = {}): DoctorDeps {
  return {
    fetch: (input, init) => fetch(input, init),
    readFile: (p) => readFileSync(p, "utf8"),
    stat: (p) => { const s = statSync(p); return { mode: s.mode, mtimeMs: s.mtimeMs }; },
    readdir: (p) => readdirSync(p),
    probe,
    now: () => Date.now(),
    checkFileMode: process.platform !== "win32",
    ...over,
  };
}

/** One line before the summary saying where the report went (a 404 from Cloud stays quiet). */
async function share(report: DoctorReport, env: Record<string, string | undefined>, doFetch: typeof fetch): Promise<string[]> {
  const r = await shareDoctorReport(report, env, doFetch);
  if (r.sent) return ["Report sent to VERNOT Cloud: it shows on the dashboard Gateways page."];
  if (r.reason === "no_api_key" || r.reason === "not_available") return [];
  return [`The report was not sent to VERNOT Cloud (${r.reason}); nothing else is affected.`];
}

/** The doctor command. Returns the exit code. */
export async function doctorMain(
  argv: string[], env: Record<string, string | undefined> = process.env, deps: DoctorDeps = nodeDoctorDeps(),
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const a = parseDoctorArgs(argv);
  if ("error" in a) { process.stderr.write(`vernot-gateway: ${a.error}\n${DOCTOR_USAGE}\n`); return 1; }
  const report = await runDoctor({ env, url: a.url, stamp: a.stamp }, deps);
  const notes = a.share ? await share(report, env, deps.fetch) : [];
  write(a.json ? JSON.stringify(report, null, 2) + "\n" : formatDoctor(report, notes));
  return report.ok ? 0 : 1;
}

/**
 * GET /v1/doctor on the running gateway (local token, as /out). Runs the same checks from inside,
 * against the handler itself. A run already going is shared, so the test stamp never runs twice
 * at once. `?stamp=0` skips the test stamp; `?share=0` keeps the report off VERNOT Cloud.
 */
export function withDoctor(handler: GatewayHandler, opts: { identity: VernotIdentity; routes: number; env?: Record<string, string | undefined>; deps?: Partial<DoctorDeps> }) {
  const env = opts.env ?? process.env;
  const running = new Map<string, Promise<DoctorReport>>();
  const self = (path: string, init?: RequestInit) => handler(new Request(`http://127.0.0.1${path}`, init));
  return async (req: Request): Promise<Response> => {
    const u = new URL(req.url);
    if (u.pathname !== "/v1/doctor") return handler(req);
    if (req.method !== "GET") return Response.json({ error: "method_not_allowed" }, { status: 405, headers: { allow: "GET" } });
    // The sidecar's operator console holds only the operator token, so take it here too.
    const op = env.VERNOT_GATEWAY_OPERATOR_TOKEN ?? "";
    const isOperator = op.length >= 16 && sameSecret(req.headers.get("authorization") ?? "", `Bearer ${op}`);
    const denied = isOperator ? null : handler.authorize(req, "/v1/doctor");
    if (denied) return denied;
    const stamp = u.searchParams.get("stamp") !== "0";
    const doShare = u.searchParams.get("share") !== "0";
    const k = stamp ? "stamp" : "nostamp";
    let p = running.get(k);
    if (!p) {
      const deps = nodeDoctorDeps({
        gateway: self, identity: opts.identity,
        inProcess: { keyId: opts.identity.keyId, routes: opts.routes, replayState: handler.replayState, stamping: handler.stamping },
        ...opts.deps,
      });
      p = (async () => {
        const report = await runDoctor({ env, url: `http://${req.headers.get("host") ?? "localhost"}`, stamp }, deps);
        if (doShare) await shareDoctorReport(report, env, deps.fetch);
        return report;
      })().finally(() => running.delete(k));
      running.set(k, p);
    }
    const report = await p;
    return new Response(JSON.stringify(report), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  };
}

/** Constant time compare of two strings (lengths may leak, contents do not). */
function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
