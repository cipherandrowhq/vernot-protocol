// SPDX-License-Identifier: Apache-2.0
/**
 * `setup <code>` finishes what a coding agent started in VERNOT Cloud: it makes one signing key per agent on
 * this machine, registers the public keys, and saves the API key if the code comes with one. `receipt` sends one
 * test receipt. Neither prints a secret, so both are safe to run from a chat.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { apiKey, apiUrl, userConfigDir } from "../cloud.js";
import { blind, env as wireEnv, idFile, offline, proof, sdk, type VernotIdentity } from "./ref.js";
import { vernotHome } from "./keys.js";

export interface SetupIo { fetch?: typeof fetch; env?: NodeJS.ProcessEnv; cwd?: string; say?: (line: string) => void; sleep?: (ms: number) => Promise<void>; now?: () => number }
type Mode = "sandbox" | "live";
type Reply = { ok: boolean; status: number; body: Record<string, any> };

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** Names may hold a colon, which Windows refuses, and Billing and billing are one file on a Mac: hence the hash. */
const fileFor = (home: string, mode: Mode, name: string) => join(home, "agents", mode, `${encodeURIComponent(name)}-${sha(name).slice(0, 8)}.json`);
/** Written beside a key once Cloud has registered it, so `receipt` never signs as an agent that was refused. */
const markFor = (keyFile: string) => keyFile.replace(/\.json$/, ".registered");
interface Registered { agent_id: string; owner: string; mode: Mode; file: string }
function registeredHere(home: string): Registered[] {
  return (["sandbox", "live"] as const).flatMap((mode) => {
    const dir = join(home, "agents", mode);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith(".registered")).sort().flatMap((f) => {
      try { const m = JSON.parse(readFileSync(join(dir, f), "utf8")); return [{ agent_id: String(m.agent_id), owner: String(m.owner), mode, file: join(dir, f.replace(/\.registered$/, ".json")) }]; } catch { return []; }
    });
  });
}

async function post(url: string, body: unknown, o: SetupIo, headers: Record<string, string> = {}): Promise<Reply> {
  const raw = body instanceof Uint8Array;
  const r = await (o.fetch ?? fetch)(url, { method: "POST", redirect: "error", headers: { "Content-Type": raw ? "application/octet-stream" : "application/json", ...headers }, body: raw ? body as BodyInit : JSON.stringify(body) });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) as Record<string, any> };
}
const why = (r: Reply) => String(r.body.message ?? r.body.error ?? `HTTP ${r.status}`);

/** Every API key saved here: the usual one first, then those setup saved beside it. */
function savedKeys(o: SetupIo): string[] {
  const dir = userConfigDir(o.env), first = apiKey(o.env, o.cwd);
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => /^api-key(-[\w-]+)?$/.test(f)).sort(); } catch { /* no folder yet */ }
  return [...new Set([first ?? "", ...files.map((f) => { try { return readFileSync(join(dir, f), "utf8").trim(); } catch { return ""; } })])].filter(Boolean);
}
/** A key already on this machine for this account and mode. */
async function usableKey(base: string, owner: string, mode: Mode, o: SetupIo): Promise<string | null> {
  for (const k of savedKeys(o).filter((x) => x.startsWith(mode === "live" ? "vn_live_" : "vn_test_"))) {
    try {
      const r = await (o.fetch ?? fetch)(`${base}/v1/account/usage`, { headers: { "X-API-Key": k }, redirect: "error" });
      if (r.ok && ((await r.json()) as { company_id?: string }).company_id === owner) return k;
    } catch { /* try the next one */ }
  }
  return null;
}

/** Makes the empty file the API key goes in, before asking for the key, so a folder we cannot write to loses nothing. */
function keyFile(mode: Mode, setupId: string, o: SetupIo): string {
  const dir = userConfigDir(o.env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = ["api-key", `api-key-${mode}`, `api-key-${setupId}`].map((n) => join(dir, n)).find((f) => !existsSync(f) || statSync(f).size === 0);
  if (!file) throw new Error(`other API keys are already saved in ${dir}`);
  if (existsSync(file)) rmSync(file);
  writeFileSync(file, "", { mode: 0o600, flag: "wx" });
  return file;
}

/** Checks the receipt here, against the bytes this machine sent and Cloud's published keys. Null when it could not be tried. */
async function checkHere(base: string, receipt: unknown, sent: Uint8Array, id: VernotIdentity, o: SetupIo): Promise<boolean | null> {
  let trust: Awaited<ReturnType<typeof offline.loadTrust>>;
  try {
    const r = await (o.fetch ?? fetch)(`${base}/api/vernot/trust-keys`, { redirect: "error" });
    if (!r.ok) return null;
    trust = await offline.loadTrust({ ...(await r.json() as object), signers: [{ public_key: Buffer.from(id.publicKey).toString("base64") }] });
  } catch { return null; }
  return (await offline.verifyOne(receipt as never, sent, trust)).status === "ok";
}

/** Sends one signed test message and says which receipt came back, as vernot_get_receipt takes it ("17" or "s2/17"). */
async function sendTest(base: string, name: string, id: VernotIdentity, key: string, o: SetupIo): Promise<string> {
  const v = sdk.vernot({ identity: id, peers: [] });
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  // A new key can take a few seconds to reach every Cloud location.
  let full = false;
  for (let i = 0; ; i++) {
    const signed = await v.sign(sdk.newMessage("agent_output", `Test receipt from ${name}`), sdk.NQ2_BROADCAST);
    // Only a hash leaves this machine, which is what accounts accept by default.
    const wire = wireEnv.fromEnvelope(signed);
    const body = full ? wire : blind.blindStampRequest(wire, id.publicKey);
    const r = await post(`${base}/v1/stamp`, body, o, { "X-API-Key": key });
    if (r.ok) {
      const got = r.body.receipt, index = got?.attestation?.log_index;
      if (!Number.isSafeInteger(index)) throw new Error("Cloud answered without a receipt");
      const ref = `${/\/(s\d+)$/.exec(String(got.checkpoint?.origin ?? ""))?.[1].concat("/") ?? ""}${index}`;
      const good = await checkHere(base, got, body, id, o);
      if (good === false) throw new Error(`receipt ${ref} does not match the message signed here`);
      return `Test receipt ${ref} from ${name} is in the dashboard${good ? ", and it checks out here: it covers the exact message this machine signed" : ". It could not be checked from here"}.`;
    }
    if (!full && r.body.error === "full_required") { full = true; continue; }
    if (i >= 5 || ![401, 404, 422, 503].includes(r.status)) throw new Error(why(r));
    await sleep(3000);
  }
}

export async function setup(code: string, api: string | undefined, o: SetupIo = {}): Promise<number> {
  const say = o.say ?? console.log, e = o.env ?? process.env, now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const base = apiUrl(api ? { ...e, VERNOT_API_URL: api } : e), at = (step: string) => `${base}/api/vernot/setup/${step}`;
  let c = await post(at("check"), { code }, o);
  // Whose account this is, before any key exists: a code someone else sent you would set up agents on theirs.
  if (c.ok) say(`Setting up ${(c.body.agents as string[]).length} ${c.body.mode} agent(s) on the VERNOT Cloud account ${c.body.account ? `"${c.body.account}", ` : ""}started by ${c.body.started_by}`);
  if (c.ok && c.body.status === "waiting_for_approval") {
    say("Waiting for a person to approve these live agents in the VERNOT Cloud dashboard...");
    const until = now() + 30 * 60_000;
    // A dropped connection or a busy server is not an answer: keep waiting.
    while (c.ok && c.body.status === "waiting_for_approval" && now() < until) { await sleep(5000); const n = await post(at("check"), { code }, o).catch(() => null); if (n && n.status !== 429 && n.status < 500) c = n; }
    if (c.ok && c.body.status === "waiting_for_approval") { say("Nobody has approved it yet. Run the same command again after they do."); return 1; }
  }
  if (!c.ok) { say(`Setup stopped: ${why(c)}`); return 1; }
  const names = c.body.agents as string[], mode: Mode = c.body.mode === "live" ? "live" : "sandbox", owner = String(c.body.owner), home = vernotHome(e);

  const made: { name: string; id: VernotIdentity }[] = [];
  const keys: unknown[] = [];
  for (const name of names) {
    const id = await idFile.loadOrCreateIdentity(fileFor(home, mode, name));
    if (id.alg !== "ML-DSA-44") { say(`Setup stopped: ${fileFor(home, mode, name)} holds a ${id.alg} key. Register it from the dashboard instead.`); return 1; }
    const pop = await proof.proveRegistration({ public_key: id.publicKey, algorithm: "ML-DSA-44", agent_id: name, owner, secretKey: id.secretKey, issued_at: new Date(now()).toISOString() });
    made.push({ name, id });
    keys.push({ agent_id: name, public_key_b64: Buffer.from(id.publicKey).toString("base64"), pop: { issued_at: pop.issued_at, signature_b64: Buffer.from(pop.signature).toString("base64") } });
  }
  const r = await post(at("keys"), { code, keys }, o);
  const done = (r.body.registered ?? []) as string[], failed = (r.body.failed ?? []) as { agent_id: string; message: string }[];
  if (!r.ok && !failed.length) { say(`Setup stopped: ${why(r)}`); return 1; }
  for (const n of done) {
    writeFileSync(markFor(fileFor(home, mode, n)), JSON.stringify({ agent_id: n, owner }), { mode: 0o600 });
    say(`Registered ${n} (${mode})`);
  }
  for (const f of failed) say(`Not registered: ${f.agent_id}. ${f.message}`);
  if (done.length) say(`Signing keys are in ${join(home, "agents", mode)} and never left this machine.`);

  let key = await usableKey(base, owner, mode, o);
  if (!key && c.body.api_key_ready && done.length) {
    let file = "";
    try {
      file = keyFile(mode, String(c.body.setup_id), o);
      const k = await post(at("api-key"), { code }, o);
      if (!k.ok || typeof k.body.api_key !== "string") throw new Error(why(k));
      writeFileSync(file, `${k.body.api_key}\n`);
      key = k.body.api_key;
      say(`API key saved in ${file}`);
      // Until this arrives, running the command again replaces the key.
      await post(at("api-key-saved"), { code, key_hash: sha(key) }, o).catch(() => null);
    } catch (x) {
      if (file && !key) rmSync(file, { force: true });
      say(`No API key was saved: ${(x as Error).message}. Run the same command again to retry.`);
      return 1;
    }
  }
  if (key && mode === "sandbox" && done.length) {
    const first = made.find((m) => m.name === done[0])!;
    try { say(await sendTest(base, first.name, first.id, key, o)); }
    catch (x) { say(`The test receipt did not go through: ${(x as Error).message}. Try: npx -y @vernotprotocol/mcp receipt`); }
  } else if (!key && mode === "live" && done.length) say("To send receipts, make a live API key in the dashboard under API keys.");
  if (done.length) say("Your project's own code does not sign yet. Next: https://vernot.dev/agent-setup.html");
  return failed.length ? 1 : 0;
}

/** Sends one test receipt from an agent set up on this machine, with the API key saved here. */
export async function receipt(agent: string | undefined, api: string | undefined, o: SetupIo = {}): Promise<number> {
  const say = o.say ?? console.log, e = o.env ?? process.env, base = apiUrl(api ? { ...e, VERNOT_API_URL: api } : e);
  const have = registeredHere(vernotHome(e)).filter((a) => !agent || a.agent_id === agent);
  if (!have.length) { say(agent ? `No agent called ${agent} was set up on this machine.` : "No agents were set up on this machine yet."); return 1; }
  const tried = new Map<string, string | null>();
  for (const a of have) {
    const who = `${a.mode} ${a.owner}`;
    if (!tried.has(who)) tried.set(who, await usableKey(base, a.owner, a.mode, o));
    const key = tried.get(who);
    if (!key) continue;
    try { say(await sendTest(base, a.agent_id, await idFile.loadOrCreateIdentity(a.file), key, o)); return 0; }
    catch (x) { say(`The test receipt did not go through: ${(x as Error).message}`); return 1; }
  }
  say("No API key on this machine works for that account. Make one in the dashboard under API keys and set VERNOT_API_KEY.");
  return 1;
}
