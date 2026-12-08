#!/usr/bin/env -S npx tsx
// Minimal ACVP client for the NIST demo server (free, needs NIST-issued creds).
// Registers ML-DSA-44 and ML-KEM-768, fetches vector sets, answers them with
// responders.ts, submits, and prints the server's verdicts.
//
//   ACVP_CERT=client.pem ACVP_KEY=client.key ACVP_TOTP_SEED=<base64 seed> \
//     npx tsx harness/acvp-client/client.ts            # live run
//   npx tsx harness/acvp-client/client.ts --dry-run    # check setup, no network
//
// ACVP_SERVER defaults to https://demo.acvts.nist.gov. Results go to
// harness/acvp-client/out/ (gitignored).
import { request } from "node:https";
import { createHmac } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { respond, supported, type VectorSet } from "./responders";

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = process.env.ACVP_SERVER ?? "https://demo.acvts.nist.gov";
const API = "/acvp/v1";
const VERSION = { acvVersion: "1.0" };
const dryRun = process.argv.includes("--dry-run");

/** RFC 6238 TOTP as ACVP uses it: HMAC-SHA256, 8 digits, 30 s step. */
export function totp(seedB64: string, nowMs = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(nowMs / 1000 / 30)));
  const h = createHmac("sha256", Buffer.from(seedB64, "base64")).update(counter).digest();
  const o = h[h.length - 1] & 0x0f;
  const code = (h.readUInt32BE(o) & 0x7fffffff) % 1e8;
  return code.toString().padStart(8, "0");
}

function call(method: string, path: string, body?: unknown, token?: string): Promise<any> {
  const url = new URL(path, SERVER);
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method,
      cert: readFileSync(process.env.ACVP_CERT!),
      key: readFileSync(process.env.ACVP_KEY!),
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(data ? { "content-length": Buffer.byteLength(data) } : {}),
      },
    }, (res) => {
      let buf = "";
      res.on("data", (c) => (buf += c));
      res.on("end", () => {
        if ((res.statusCode ?? 500) >= 400) return reject(new Error(`${method} ${path}: HTTP ${res.statusCode} ${buf.slice(0, 500)}`));
        try { const j = JSON.parse(buf); resolve(Array.isArray(j) ? j[1] : j); } catch { resolve(buf); }
      });
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const registration = JSON.parse(readFileSync(join(here, "registration.json"), "utf8"));
  const missing = ["ACVP_CERT", "ACVP_KEY", "ACVP_TOTP_SEED"].filter((k) => !process.env[k]);
  if (dryRun) {
    console.log(`server: ${SERVER}${API}`);
    console.log(`registration: ${registration.map((a: any) => `${a.algorithm}/${a.mode}`).join(", ")}`);
    for (const a of registration) if (!supported(a)) console.log(`  no responder for ${a.algorithm}/${a.mode}`);
    console.log(missing.length ? `missing env: ${missing.join(", ")}` : "credentials: set");
    for (const k of ["ACVP_CERT", "ACVP_KEY"]) if (process.env[k] && !existsSync(process.env[k]!)) console.log(`  ${k} file not found`);
    if (process.env.ACVP_TOTP_SEED) console.log(`totp now: ${totp(process.env.ACVP_TOTP_SEED).replace(/\d{4}$/, "****")}`);
    return;
  }
  if (missing.length) throw new Error(`missing env: ${missing.join(", ")} (see harness/acvp-client/README.md)`);

  const seed = process.env.ACVP_TOTP_SEED!;
  let { accessToken } = await call("POST", `${API}/login`, [VERSION, { password: totp(seed) }]);
  const session = await call("POST", `${API}/testSessions`, [VERSION, { isSample: true, algorithms: registration }], accessToken);
  accessToken = session.accessToken ?? accessToken;
  console.log(`test session ${session.url}: ${session.vectorSetUrls.length} vector sets`);

  const outDir = join(here, "out", String(session.url).split("/").pop()!);
  mkdirSync(outDir, { recursive: true });

  for (const vsUrl of session.vectorSetUrls as string[]) {
    let vs: any;
    for (;;) {
      vs = await call("GET", vsUrl, undefined, accessToken);
      if (!vs.retry) break;
      await sleep(Math.max(1, vs.retry) * 1000);
    }
    const id = vsUrl.split("/").pop();
    writeFileSync(join(outDir, `${id}.prompt.json`), JSON.stringify(vs, null, 2));
    const answer = respond(vs as VectorSet);
    writeFileSync(join(outDir, `${id}.response.json`), JSON.stringify(answer, null, 2));
    await call("POST", `${vsUrl}/results`, [VERSION, answer], accessToken);
    console.log(`submitted ${vs.algorithm}/${vs.mode} (${id})`);
  }

  for (let i = 0; i < 60; i++) {
    const r = await call("GET", `${session.url}/results`, undefined, accessToken);
    writeFileSync(join(outDir, "results.json"), JSON.stringify(r, null, 2));
    const pending = (r.results ?? []).filter((x: any) => ["incomplete", "unreceived"].includes(x.status));
    if (!pending.length) {
      for (const x of r.results ?? []) console.log(`${x.vectorSetUrl}: ${x.status}`);
      console.log(r.passed ? "PASSED" : "NOT PASSED (see out/ for details)");
      process.exit(r.passed ? 0 : 1);
    }
    await sleep(10_000);
  }
  throw new Error("timed out waiting for results");
}

main().catch((e) => { console.error(e.message); process.exit(2); });
