// SPDX-License-Identifier: Apache-2.0
/**
 * Browser sign in and key registration by API, so a coding agent can set up a gateway with one
 * human step (approve in the browser).
 *
 *   login [--out <file>] [--force]          print a link and a code, wait for approval, save the API key
 *   register --remote <key file> <name> <api key file>
 *                                           register the gateway key on that account, with proof of possession
 *
 * The API key comes from the dashboard's command line sign in (portal cli/device and cli/token): a
 * 90 day key with the keys scope, a vn_test_ key on a sandbox. It is written to a file (mode 0600)
 * and never printed. Both return { ok }; the caller sets the exit code.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { registerAgentKey } from "../../../src/vernot/cloudRegister";
import { fromB64url } from "../../../src/vernot/mcpEnvelope";

export interface LoginDeps {
  fetch?: typeof fetch;
  /** Normal output (stdout). */
  log?: (line: string) => void;
  /** Errors (stderr). */
  err?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Default: VERNOT_API_URL or https://api.vernot.dev */
  apiUrl?: string;
}

export type LoginResult =
  | { ok: true; file: string; team: string; reused?: boolean }
  | { ok: false; error: "unreachable" | "denied" | "expired" | "usage" | "write_failed"; message: string };

export type RegisterRemoteResult =
  | { ok: true; status: "registered" | "already_registered"; keyId: string; agentId: string }
  | { ok: false; error: "name_taken" | "registered_other_name" | "scope" | "api_key" | "proof" | "limit" | "usage" | "failed"; message: string; keyId?: string };

/** Registry agent names: a letter or digit, then letters, digits and . _ : @ - (src/vernot/registry.ts AGENT_ID_RE). */
const AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;

const out = (d: LoginDeps) => ({
  f: d.fetch ?? fetch,
  log: d.log ?? ((l: string) => process.stdout.write(l + "\n")),
  err: d.err ?? ((l: string) => process.stderr.write(l + "\n")),
  sleep: d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))),
  now: d.now ?? Date.now,
  api: (d.apiUrl ?? process.env.VERNOT_API_URL ?? "https://api.vernot.dev").replace(/\/+$/, ""),
});

type LoginFail = Extract<LoginResult, { ok: false }>;
type RegisterFail = Extract<RegisterRemoteResult, { ok: false }>;
const failed = <T extends { message: string }>(err: (l: string) => void, r: T): T => { err(`vernot-gateway: ${r.message}`); return r; };
const loginFail = (err: (l: string) => void, r: LoginFail): LoginFail => failed(err, r);
const fail = (err: (l: string) => void, r: RegisterFail): RegisterFail => failed(err, r);

/** Browser sign in. Prints one link and a code, polls until approved, saves the key (mode 0600). */
export async function login(args: string[], deps: LoginDeps = {}): Promise<LoginResult> {
  const o = out(deps);
  let file = "api-key", force = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--out" && args[i + 1]) file = args[++i];
    else if (args[i] === "--force") force = true;
    else return loginFail(o.err, { ok: false, error: "usage", message: "usage: login [--out <file>] [--force]" });
  }
  // Each approval makes a new key and an account holds at most 5, so a rerun keeps the one it has.
  if (!force && existsSync(file) && readFileSync(file, "utf8").trim()) {
    o.log(`Already signed in: the API key is in ${file}. Run login --force to sign in again.`);
    return { ok: true, file, team: "", reused: true };
  }
  const portal = async (route: string, body: unknown) => {
    const r = await o.f(`${o.api}/api/vernot/portal/${route}`, {
      method: "POST", headers: { "content-type": "application/json", "x-vernot-portal": "1" }, body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
  };
  const os = ({ darwin: "macOS", win32: "Windows", linux: "Linux" } as Record<string, string>)[process.platform] ?? process.platform;
  const start = await portal("cli/device", { client: "vernot-gateway", os }).catch(() => null);
  if (!start || start.status !== 200 || typeof start.body.device_code !== "string") {
    const why = start?.status === 429 ? "too many sign in requests from this address; try again in an hour" : `could not reach ${o.api}`;
    return loginFail(o.err, { ok: false, error: "unreachable", message: `sign in failed: ${why}` });
  }
  const { device_code, user_code } = start.body as { device_code: string; user_code: string };
  const url = String(start.body.verification_uri_complete ?? start.body.verification_uri ?? "");
  const interval = Number(start.body.interval) > 0 ? Number(start.body.interval) : 5;
  const expiresIn = Number(start.body.expires_in) > 0 ? Number(start.body.expires_in) : 600;
  o.log("Approve this gateway in your browser:");
  o.log(`  Open: ${url}`);
  o.log(`  Code: ${user_code}`);
  o.log("  Sign in as an owner or admin, check that the page shows this code, then press Approve.");
  o.log(`Waiting for approval (the code expires in ${Math.round(expiresIn / 60)} minutes)...`);

  let wait = interval * 1000;
  for (const end = o.now() + expiresIn * 1000; o.now() < end;) {
    await o.sleep(wait);
    const r = await portal("cli/token", { device_code }).catch(() => null);
    if (!r) continue; // network blip: keep polling until the code expires
    if (typeof r.body.api_key === "string" && r.body.api_key) {
      try {
        writeFileSync(file, r.body.api_key + "\n", { mode: 0o600 });
        chmodSync(file, 0o600);
      } catch (e) {
        return loginFail(o.err, { ok: false, error: "write_failed", message: `approved, but the key could not be saved to ${file}: ${(e as Error).message}. Run login again.` });
      }
      const team = typeof r.body.team === "string" ? r.body.team : "";
      o.log(`Signed in${team ? ` to ${team}` : ""}. API key saved in ${file} (mode 600). It can stamp and register gateway keys, and expires in 90 days.`);
      return { ok: true, file, team };
    }
    if (r.body.error === "slow_down") wait += 5000;
    else if (r.body.error === "access_denied") return loginFail(o.err, { ok: false, error: "denied", message: "sign in was declined on the dashboard. Run login again to get a new code." });
    else if (r.body.error === "expired_token") break;
  }
  return loginFail(o.err, { ok: false, error: "expired", message: "the code expired before it was approved. Run login again to get a new code." });
}

/** Registers the gateway key in `keyFile` as agent `name` on the account of the API key in `apiKeyFile`. */
export async function registerRemote(keyFile: string, name: string, apiKeyFile: string, deps: LoginDeps = {}): Promise<RegisterRemoteResult> {
  const o = out(deps);
  const usage = (message: string) => fail(o.err, { ok: false, error: "usage", message });
  if (!keyFile || !name || !apiKeyFile) return usage("usage: register --remote <key file> <name> <api key file>");
  if (!AGENT_ID_RE.test(name)) return usage(`name "${name}": 1 to 128 letters, digits or . _ : @ - (starting with a letter or digit), for example gateway:acme-7f3a-a`);
  let k: { alg?: string; key_id?: string; public_key?: string; secret_key?: string };
  try { k = JSON.parse(readFileSync(keyFile, "utf8")); } catch { return usage(`cannot read the key file ${keyFile}; make one with: keygen ${keyFile}`); }
  if (k.alg !== "ML-DSA-44" || !k.key_id || !k.public_key || !k.secret_key) return usage(`${keyFile} is not an ML-DSA-44 key file from keygen`);
  let apiKey = "";
  try { apiKey = readFileSync(apiKeyFile, "utf8").trim(); } catch { /* reported below */ }
  if (!apiKey) return usage(`no API key in ${apiKeyFile}; run: login --out ${apiKeyFile}`);

  const identity = { alg: "ML-DSA-44" as const, keyId: k.key_id, publicKey: fromB64url(k.public_key), secretKey: fromB64url(k.secret_key) };
  let r: Awaited<ReturnType<typeof registerAgentKey>>;
  try {
    r = await registerAgentKey({ apiUrl: o.api, apiKey, identity, agentId: name, fetch: o.f });
  } catch {
    return fail(o.err, { ok: false, error: "failed", message: `could not reach ${o.api}; the key was not registered`, keyId: identity.keyId });
  }
  const keyId = identity.keyId;
  if (r.status === "registered") {
    o.log(`Registered ${name} (key_id ${keyId.slice(0, 12)}...). Receipts from this gateway now count on this account.`);
    return { ok: true, status: "registered", keyId, agentId: name };
  }
  if (r.status === "already_registered") {
    // The same public key is already in the registry. Check it is ours and under this name.
    const g = await o.f(`${o.api}/v1/keys/${keyId}`, { headers: { "X-API-Key": apiKey } }).catch(() => null);
    const rec = g?.ok ? ((await g.json().catch(() => ({}))) as { agent_id?: string; owner?: string }) : {};
    if (rec.agent_id === name && rec.owner) {
      o.log(`Already registered: ${name} (key_id ${keyId.slice(0, 12)}...). Nothing to do.`);
      return { ok: true, status: "already_registered", keyId, agentId: name };
    }
    return fail(o.err, { ok: false, error: "registered_other_name", keyId,
      message: rec.agent_id ? `this key is already registered as ${rec.agent_id}${rec.owner ? "" : " on another account"}; use that name, or make a new key with keygen` : "this key is already registered on another account; make a new key with keygen" });
  }
  const e = `${r.error} ${r.next ?? ""}`;
  if (r.httpStatus === 403 && /another owner/i.test(e)) return fail(o.err, { ok: false, error: "name_taken", keyId, message: `Another account already holds ${name}; pick another name` });
  if (r.httpStatus === 403 && /scope/i.test(e)) return fail(o.err, { ok: false, error: "scope", keyId, message: "this API key cannot register gateway keys (it needs the keys scope). Run login --force for a new key." });
  if (r.httpStatus === 401) return fail(o.err, { ok: false, error: "api_key", keyId, message: "the API key was refused (expired or revoked). Run login --force for a new key." });
  if (r.httpStatus === 429) return fail(o.err, { ok: false, error: "limit", keyId, message: `registry limit reached: ${r.error}` });
  if (r.httpStatus === 400 && /proof/i.test(e)) return fail(o.err, { ok: false, error: "proof", keyId, message: `the proof was refused (${r.error}). Check this machine's clock is right, then run register again.` });
  return fail(o.err, { ok: false, error: "failed", keyId, message: `registration failed (HTTP ${r.httpStatus}): ${r.error}` });
}
