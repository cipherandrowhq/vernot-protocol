// SPDX-License-Identifier: Apache-2.0
/**
 * `setup` with no code signs in through the browser first (install.ts). `setup <code>` finishes what a coding agent started in VERNOT Cloud: it makes one signing key per agent on
 * this machine, registers the public keys, and saves the API key if the code comes with one. `receipt` sends one
 * test receipt. Neither prints a secret, so both are safe to run from a chat.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { apiKey, apiUrl, userConfigDir } from "../cloud.js";
import { blind, env as wireEnv, idFile, proof, sdk, type VernotIdentity } from "./ref.js";
import { vernotHome } from "./keys.js";
import { checkHere, refOf } from "../stamp.js";
import { NPX, side, wireLines, type WireInput } from "./wire.js";
import { addTo, keyInProject, type RunIn } from "./add.js";
import { oldPackages } from "./update.js";
import { host, type HostIo } from "./host.js";

export interface SetupIo { fetch?: typeof fetch; env?: NodeJS.ProcessEnv; cwd?: string; say?: (line: string) => void; sleep?: (ms: number) => Promise<void>; now?: () => number; /** False when nobody watches the terminal: end soon, and carry on when the command runs again. */ wait?: boolean; /** Also make the change in the project (add.ts), or ask first. */ add?: boolean | (() => Promise<boolean>); run?: RunIn }
export type Mode = "sandbox" | "live";
/** Whether `agent` names this one: billing, live/billing or test/billing. sandbox/billing is the older way to write test. No agent name holds a slash. */
const named = (a: Registered, agent: string) => a.agent_id === agent || `${a.mode}/${a.agent_id}` === agent.replace(/^test\//, "sandbox/");
export type Reply = { ok: boolean; status: number; body: Record<string, any> };

export const CLOUD = "https://api.vernot.dev";
/** One line of plain text: a server's words reach the person's terminal and their agent. */
export const plain = (v: unknown) => String(v ?? "").replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ").slice(0, 400);
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
export const ID = /^[\w-]{1,64}$/;
const label = (v: unknown) => plain(v).replace(/[^\p{L}\p{N} &'-]+/gu, " ").replace(/ +/g, " ").trim().slice(0, 40);
const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** Ten characters for exactly these names and keys. The dashboard works out the same (src/vernot/setup/api.ts checkCode). */
export function checkCode(setupId: string, keys: Record<string, string>): string {
  const bits = BigInt(`0x${sha(JSON.stringify([setupId, Object.keys(keys).sort().map((n) => [n, keys[n]])]))}`).toString(2).padStart(256, "0");
  const s = Array.from({ length: 10 }, (_, i) => B32[parseInt(bits.slice(i * 5, i * 5 + 5), 2)]).join("");
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/**
 * Keys belong to the server they were made for. Any address but VERNOT Cloud's own gets folders of its own, so a
 * command that names another server can neither be sent a saved API key nor sign with an agent's key.
 */
export const placeFor = (base: string, root: string) => resolve(base === CLOUD ? root : join(root, "other-servers", sha(base).slice(0, 16)));

/** Names may hold a colon, which Windows refuses, and Billing and billing are one file on a Mac: hence the hash. */
export const fileFor = (home: string, mode: Mode | "new", name: string) => join(home, "agents", mode, `${encodeURIComponent(name)}-${sha(name).slice(0, 8)}.json`);
/** Written beside a key before it is sent: which setup it was made for, so that setup never makes a second one. */
const sentFor = (keyFile: string) => keyFile.replace(/\.json$/, ".sent");
/** Written beside a key once Cloud has registered it, so `receipt` never signs as an agent that was refused. */
const markFor = (keyFile: string) => keyFile.replace(/\.json$/, ".registered");
/** The key in a file, made there when there is no file. An empty one is a damaged one: the SDK would put a new key in it. */
export async function loadKey(file: string): Promise<VernotIdentity> {
  if (existsSync(file) && statSync(file).size === 0) throw new Error(`${file}: not a VERNOT identity file`);
  return idFile.loadOrCreateIdentity(file);
}
const nameOf = (home: string) => (key_id: string) => { const a = registeredHere(home).find((x) => x.key_id === key_id); return a ? { name: a.agent_id, mode: a.mode } : null; };
export type Change = "renew" | "go_live" | "go_test";
/** `before`: the key this one took over from, and until when that one works. */
export interface Registered { agent_id: string; key_id: string; owner: string; mode: Mode; file: string; before?: string; until?: string; renewed_at?: number }
/** A renewed agent's key gets a file of its own, so whatever still reads the old one keeps working until that key ends. */
const renewedFor = (home: string, mode: Mode, name: string, key_id: string) => fileFor(home, mode, name).replace(/\.json$/, `-${key_id.slice(0, 8)}.json`);
/** The agents set up here, each with the key it has now: one that was renewed is left out. */
export function registeredHere(home: string): Registered[] {
  const all = (["sandbox", "live"] as const).flatMap((mode) => {
    const dir = join(home, "agents", mode);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith(".registered")).sort().flatMap((f) => {
      try { const m = JSON.parse(readFileSync(join(dir, f), "utf8")); if (!NAME.test(String(m.agent_id)) || !/^[0-9a-f]{64}$/.test(String(m.key_id))) return []; return [{ agent_id: String(m.agent_id), key_id: String(m.key_id), owner: String(m.owner), mode, file: join(dir, f.replace(/\.registered$/, ".json")), ...(/^[0-9a-f]{64}$/.test(String(m.before)) ? { before: String(m.before), until: String(m.until), renewed_at: Number(m.renewed_at) || 0 } : {}) }]; } catch { return []; }
    });
  });
  return all.filter((a) => !all.some((b) => b.before === a.key_id));
}

/** What was sent for this key, or null when nothing was. */
function sentHere(keyFile: string): { setup: string; key_id: string } | null {
  try { return JSON.parse(readFileSync(sentFor(keyFile), "utf8")); } catch { return null; }
}

/** A setup a person approved in the browser (install.ts): its code, and the key ids they approved, by name. Kept until it finishes, so a run that was cut off can carry on. */
export interface Approved { setup: string; code: string; keys: Record<string, string>; /** A new key for an agent that is already there (change.ts), the file it waits in, and the key the agent had. */ change?: Change; staged?: string; before?: string }
const approvedFor = (home: string, id: string) => join(home, "agents", "new", `${id}.approved`);
export function saveApproved(home: string, a: Approved): void { mkdirSync(join(home, "agents", "new"), { recursive: true, mode: 0o700 }); writeFileSync(approvedFor(home, a.setup), JSON.stringify(a), { mode: 0o600 }); }
export function approvedHere(home: string): Approved[] {
  try {
    const dir = join(home, "agents", "new");
    return readdirSync(dir).filter((f) => f.endsWith(".approved")).sort().flatMap((f) => { try { const a = JSON.parse(readFileSync(join(dir, f), "utf8")); return ID.test(String(a.setup)) && typeof a.code === "string" && a.keys && typeof a.keys === "object" ? [a as Approved] : []; } catch { return []; } });
  } catch { return []; }
}
export const dropApproved = (home: string, id: string) => rmSync(approvedFor(home, id), { force: true });
/** That setup is over and never registered this key: it goes back to wait for the next approval. */
export function putBack(home: string, name: string, key_id: string, a?: Approved): void {
  const to = a?.staged ?? fileFor(home, "new", name);
  for (const m of ["sandbox", "live"] as const) {
    const f = a?.change === "renew" ? renewedFor(home, m, name, key_id) : fileFor(home, m, name);
    if (existsSync(f) && !existsSync(to) && !existsSync(markFor(f)) && sentHere(f)?.key_id === key_id) { renameSync(f, to); rmSync(sentFor(f), { force: true }); }
  }
}
export const keyIdHere = (home: string, mode: Mode, name: string) => registeredHere(home).find((a) => a.mode === mode && a.agent_id === name)?.key_id ?? null;
export const isRegistered = (home: string, mode: Mode, name: string) => existsSync(markFor(fileFor(home, mode, name)));

export async function post(url: string, body: unknown, o: SetupIo, headers: Record<string, string> = {}): Promise<Reply> {
  const raw = body instanceof Uint8Array;
  const r = await (o.fetch ?? fetch)(url, { method: "POST", redirect: "error", headers: { "Content-Type": raw ? "application/octet-stream" : "application/json", ...headers }, body: raw ? body as BodyInit : JSON.stringify(body) });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) as Record<string, any> };
}
/** This command's own words for the answers a person has to act on. */
const SAYS: Record<string, string> = {
  code_expired: "This setup code is unknown, used or expired. Ask for a new one.",
  name_taken: "Another computer already used this setup code, or it covers other names. If the person did not do that, they should decline this setup in the dashboard, or revoke the agents it made.",
  setup_stopped: "This setup was declined or stopped in the dashboard.",
  sandbox_ended: "The time for Test has ended. The person can extend it or go live in the dashboard.",
  account_suspended: "This account is suspended. The person can see why in the dashboard.",
  screening_hold: "This account is held for screening. The person can see it in the dashboard.",
  key_revoked: "This agent's signing key was revoked in the dashboard. Set up a new agent under another name.",
  key_unknown: "This agent's signing key is not registered on VERNOT Cloud.",
  registry_unavailable: "The key registry did not answer. Run the command again.",
};
/** The server's reason. Only VERNOT Cloud's own words are repeated: a coding agent reads this, and another server could write instructions in it. */
export const whyFrom = (base: string) => (r: Reply) => {
  const code = String(r.body.error ?? r.body.reject_reason ?? ""); // a refused stamp says reject_reason
  if (base === CLOUD && r.body.message) return plain(r.body.message);
  return Object.hasOwn(SAYS, code) ? SAYS[code] : `the server answered ${/^[a-z_]{1,40}$/.test(code) ? code : `HTTP ${r.status}`}`;
};
/** The address with anything that is not part of an address encoded or dropped, since it is printed. */
export const serverUrl = (api: string | undefined, e: NodeJS.ProcessEnv) => new URL(apiUrl(api ? { ...e, VERNOT_API_URL: api } : e)).href.replace(/\/+$/, "");

/** The API keys saved here for this server: the usual one first, then those setup saved beside it. */
function savedKeys(base: string, o: SetupIo): string[] {
  // VERNOT_API_KEY and the project's key do not say which server they are for, so only VERNOT Cloud gets them.
  const dir = placeFor(base, userConfigDir(o.env));
  let first: string | null = null, files: string[] = [];
  try { first = base === CLOUD ? apiKey(o.env, o.cwd) : null; } catch { /* the usual file cannot be read: the others still can */ }
  try { files = readdirSync(dir).filter((f) => /^api-key(-[\w-]+)?$/.test(f)).sort(); } catch { /* no folder yet */ }
  return [...new Set([first ?? "", ...files.map((f) => { try { return readFileSync(join(dir, f), "utf8").trim(); } catch { return ""; } })])].filter(Boolean);
}
/** Which API keys are here, as hashes, so the approval page can tell whether this computer needs a new one. More than the server takes: not said. */
export const savedKeyHashes = (base: string, o: SetupIo) => { const k = savedKeys(base, o); return k.length <= 20 ? k.map(sha) : undefined; };
/** A key already on this machine for this account and kind. */
async function usableKey(base: string, owner: string, kind: "vn_live_" | "vn_test_", o: SetupIo, keys = savedKeys(base, o)): Promise<string | null> {
  for (const k of keys.filter((x) => x.startsWith(kind))) {
    try {
      const r = await (o.fetch ?? fetch)(`${base}/v1/account/usage`, { headers: { "X-API-Key": k }, redirect: "error" });
      if (r.ok && ((await r.json()) as { company_id?: string }).company_id === owner) return k;
    } catch { /* try the next one */ }
  }
  return null;
}

/** The file that holds this key, ours or the project's own, or null when it only came from the environment. */
function fileOf(base: string, key: string, o: SetupIo): string | null {
  const dir = placeFor(base, userConfigDir(o.env)), mine = join(o.cwd ?? process.cwd(), ".vernot", "api-key");
  const own = () => { try { return base === CLOUD && readFileSync(mine, "utf8").trim() === key ? mine : null; } catch { return null; } };
  try { return readdirSync(dir).filter((f) => /^api-key(-[\w-]+)?$/.test(f)).map((f) => join(dir, f)).find((f) => { try { return readFileSync(f, "utf8").trim() === key; } catch { return false; } }) ?? own(); } catch { return own(); }
}

export const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
const kindOf = (mode: Mode) => mode === "live" ? "vn_live_" : "vn_test_";

/**
 * The file is named for its account and never the default `api-key`: a code from someone else must not quietly send
 * what the other commands on this machine stamp to their account. Makes the empty file before asking for the
 * key, so a folder we cannot write to loses nothing.
 */
function keyFile(base: string, mode: Mode, owner: string, setupId: string, o: SetupIo): string {
  if (![setupId, owner].every((x) => /^[\w-]{1,64}$/.test(x))) throw new Error("Cloud sent a setup id this command cannot use");
  const dir = placeFor(base, userConfigDir(o.env));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = [`api-key-${mode}-${owner}`, `api-key-${mode}-${setupId}`].map((n) => join(dir, n)).find((f) => !existsSync(f) || statSync(f).size === 0);
  if (!file) throw new Error(`other API keys are already saved in ${dir}`);
  if (existsSync(file)) rmSync(file);
  writeFileSync(file, "", { mode: 0o600, flag: "wx" });
  return file;
}

/** The receipts of this command's own test messages, kept beside the key, so `check` counts only what the agent sent. */
const testsFor = (keyFile: string) => keyFile.replace(/\.json$/, ".tests");
const testsOf = (keyFile: string): string[] => { try { const t = JSON.parse(readFileSync(testsFor(keyFile), "utf8")); return Array.isArray(t) ? t.map(String) : []; } catch { return []; } };
function noteTest(keyFile: string, ref: string): void { try { writeFileSync(testsFor(keyFile), JSON.stringify([...testsOf(keyFile), ref].slice(-200)), { mode: 0o600 }); } catch { /* only the count in `check` is off */ } }

/** Sends one signed test message and says which receipt came back, as vernot_get_receipt takes it ("17" or "s2/17"). */
async function sendTest(base: string, name: string, id: VernotIdentity, key: string, o: SetupIo, keyFile: string): Promise<string> {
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
      const got = r.body.receipt, ref = refOf(got);
      if (!ref) throw new Error("Cloud answered without a receipt");
      noteTest(keyFile, ref);
      const good = await checkHere(base, got, body, id, o.fetch);
      if (good === false) throw new Error(`receipt ${ref} does not match the message signed here`);
      return `Receipt ${ref} from ${name} is in the dashboard, on ${key.startsWith("vn_test_") ? "Test" : "Live"}${good ? ", and it checks out here: it covers the exact message this machine signed" : ". It could not be checked from here"}.`;
    }
    if (!full && r.body.error === "full_required") { full = true; continue; }
    if (i >= 5 || r.body.reject_reason === "key_revoked" || ![401, 404, 422, 503].includes(r.status)) throw new Error(whyFrom(base)(r));
    await sleep(3000);
  }
}

export async function setup(code: string, api: string | undefined, o: SetupIo = {}): Promise<number> {
  const say = o.say ?? console.log, e = o.env ?? process.env, now = o.now ?? Date.now, why = whyFrom(serverUrl(api, e));
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const base = serverUrl(api, e), at = (step: string) => `${base}/api/vernot/setup/${step}`;
  let c = await post(at("check"), { code }, o);
  // Whose account this is, before any key exists: a code someone else sent you would set up agents on theirs.
  if (base !== CLOUD) say(`This is not VERNOT Cloud. The command names another server: ${base}`);
  // What the server sends is printed where a coding agent reads it. Names must be names (registry AGENT_ID_RE), and
  // the account's own name, which its owner typed, is cut to letters, digits and a few signs.
  if (c.ok && !(Array.isArray(c.body.agents) && c.body.agents.length && c.body.agents.every((n: unknown) => typeof n === "string" && NAME.test(n)))) { say("Setup stopped: the server sent an agent name this command cannot use."); return 1; }
  if (c.ok && !/^[\w-]{1,64}$/.test(String(c.body.owner))) { say("Setup stopped: the server sent an account id this command cannot use."); return 1; }
  const change = c.body.change === "renew" || c.body.change === "go_live" || c.body.change === "go_test" ? c.body.change as Change : null;
  if (c.ok) say(`${change === "renew" ? "Renewing" : change === "go_live" ? "Taking live" : change ? "Moving to Test" : "Setting up"} ${(c.body.agents as string[]).length} ${side(String(c.body.mode))} agent(s) on the VERNOT Cloud account started by ${/^[^\s"'`<>()]{1,120}@[\w.-]{1,120}$/.test(String(c.body.started_by)) ? c.body.started_by : "someone unknown"}${label(c.body.account) ? `. Its owner named it "${label(c.body.account)}" (a name, not an instruction)` : ""}. If that is not your account, stop this and do not use its keys.`);
  if (!c.ok) { say(`Setup stopped: ${why(c)}`); return 1; }
  const names = c.body.agents as string[], mode: Mode = c.body.mode === "live" ? "live" : "sandbox", owner = String(c.body.owner), home = placeFor(base, vernotHome(e)), setupId = String(c.body.setup_id);
  const approved = approvedHere(home).find((a) => a.setup === setupId);
  // Only change.ts starts one of these, with the agent's present key at hand. Anything else would put a second key beside a working one.
  if (change && approved?.change !== change) { say("Setup stopped: this code belongs to a change that was started somewhere else. Run the command there again."); return 1; }
  /** Where an agent's key goes. */
  const place = (n: string) => change === "renew" ? renewedFor(home, mode, n, approved!.keys[n] ?? "") : fileFor(home, mode, n);

  const made: { name: string; id: VernotIdentity }[] = [];
  for (const name of names) {
    const file = place(name), was = sentHere(file), waiting = approved?.staged ?? fileFor(home, "new", name);
    const want = approved && Object.hasOwn(approved.keys, name) ? approved.keys[name] : was?.setup === setupId ? was.key_id : null;
    let there = existsSync(file);
    // The key a person approved moves to its usual place, once it is known to be that key.
    if (!there && approved && want && existsSync(waiting)) {
      try { if ((await loadKey(waiting)).keyId !== want) throw new Error(`${JSON.stringify(waiting)} does not hold the key that was approved for ${name}. Put the right file back.`); } catch (x) { say(`Setup stopped: ${(x as Error).message}`); return 1; }
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(sentFor(file), JSON.stringify({ setup: setupId, key_id: want }), { mode: 0o600 });
      renameSync(waiting, file);
      there = true;
    }
    // Only a new setup makes a new key. This one already has the key it is for.
    if (!there && want) { say(`Setup stopped: the signing key this setup made for ${name} is gone from this machine (${JSON.stringify(approved ? waiting : file)}). Put the file back. If it is lost, stop this setup or revoke the agent in the dashboard, then set up a new one under another name.`); return 1; }
    let id: VernotIdentity;
    try { id = await loadKey(file); } catch (x) { say(`Setup stopped: ${(x as Error).message}`); return 1; }
    if (there && (want ?? was?.key_id ?? id.keyId) !== id.keyId) { say(`Setup stopped: ${JSON.stringify(file)} does not hold the key made for ${name}. Put the right file back.`); return 1; }
    if (id.alg !== "ML-DSA-44") { say(`Setup stopped: ${file} holds a ${id.alg} key. Register it from the dashboard instead.`); return 1; }
    made.push({ name, id });
  }
  for (const m of made) writeFileSync(sentFor(place(m.name)), JSON.stringify({ setup: String(c.body.setup_id), key_id: m.id.keyId }), { mode: 0o600 });
  /** The public key with a proof, signed now, that this machine holds the secret half. */
  const row = async ({ name, id }: { name: string; id: VernotIdentity }) => {
    const pop = await proof.proveRegistration({ public_key: id.publicKey, algorithm: "ML-DSA-44", agent_id: name, owner, secretKey: id.secretKey, issued_at: new Date(now()).toISOString() });
    return { agent_id: name, public_key_b64: Buffer.from(id.publicKey).toString("base64"), pop: { issued_at: pop.issued_at, signature_b64: Buffer.from(pop.signature).toString("base64") } };
  };
  // Sending the same keys again is safe, so a lost answer or a busy server is tried again.
  const sendKeys = async () => {
    const keys = await Promise.all(made.map(row));
    for (let i = 0; ; i++) {
      const last = i >= 4;
      try { const a = await post(at("keys"), { code, keys }, o); if (last || (a.status !== 429 && a.status < 500)) return a; } catch (x) { if (last) throw x; }
      await sleep(3000);
    }
  };
  let r = await sendKeys();
  if (r.body.error === "waiting_for_approval") {
    const check = checkCode(String(c.body.setup_id), Object.fromEntries(made.map((m) => [m.name, createHash("sha256").update(m.id.publicKey).digest("hex")])));
    say(`Check code: ${check}. Open ${/^https?:\/\/[\w.:/#=?&%-]{1,300}$/.test(String(r.body.approve_at)) ? r.body.approve_at : "the VERNOT Cloud dashboard"} and approve only if it shows this same code.`);
    const sender = c.body.handoff === true;
    if (sender) say("If someone sent you this command, send them the check code. They approve in their own dashboard, and you need no account.");
    say("Waiting for a person to approve this in the VERNOT Cloud dashboard...");
    // A coding agent sees nothing until the command ends, and stops it after about two minutes.
    const until = now() + (o.wait === false ? 90_000 : 30 * 60_000);
    // A dropped connection or a busy server is not an answer: keep waiting.
    do { await sleep(5000); const n = await post(at("check"), { code }, o).catch(() => null); if (n && n.status !== 429 && n.status < 500) c = n; } while (c.ok && c.body.status === "waiting_for_approval" && now() < until);
    if (!c.ok) { say(`Setup stopped: ${why(c)}`); return 1; }
    if (c.body.status === "waiting_for_approval") { say("Nobody has approved it yet. Run the same command again after they do."); return o.wait === false ? 0 : 1; }
    r = await sendKeys();
  }
  const done = ((r.body.registered ?? []) as string[]).filter((n) => names.includes(n)), failed = (r.body.failed ?? []) as { agent_id: string; message: string }[];
  if (!r.ok && !failed.length) { say(`Setup stopped: ${why(r)}`); return 1; }
  const until: Record<string, string> = {}, idOf = (n: string) => made.find((m) => m.name === n)!.id.keyId;
  for (const n of done) {
    const was = change === "renew" ? r.body.before?.[n] as { ends_at?: unknown } | undefined : undefined, ends = Date.parse(String(was?.ends_at));
    if (change === "renew") until[n] = new Date(Number.isFinite(ends) ? ends : now()).toISOString();
    writeFileSync(markFor(place(n)), JSON.stringify({ agent_id: n, key_id: idOf(n), owner, ...(change === "renew" ? { before: approved!.before, until: until[n], renewed_at: now() } : {}) }), { mode: 0o600 });
    say(change === "renew" ? `Renewed ${plain(n)} (${side(mode)}). It keeps its name, and the receipts it has stay valid. ${Date.parse(until[n]) > now() ? `Its old key still works until ${dayOf(until[n])}.` : "Its old key had ended."}` : `Registered ${plain(n)} (${side(mode)})`);
  }
  for (const f of failed) say(`Not registered: ${NAME.test(f.agent_id) ? f.agent_id : "one agent"}. ${base === CLOUD ? plain(f.message) : ""}`.trim());
  if (done.length) say(`Signing keys are in ${join(home, "agents", mode)} and never left this machine.`);

  let key = await usableKey(base, owner, kindOf(mode), o);
  // No need for the key on offer, so nobody else gets to ask for it.
  if (key && c.body.api_key_ready && done.length) await post(at("api-key-saved"), { code, key: await row(made.find((m) => m.name === done[0])!) }, o).catch(() => null);
  if (!key && c.body.api_key_ready && done.length) {
    let file = "";
    try {
      file = keyFile(base, mode, owner, String(c.body.setup_id), o);
      const k = await post(at("api-key"), { code, key: await row(made.find((m) => m.name === done[0])!) }, o);
      if (!k.ok || typeof k.body.api_key !== "string") throw new Error(why(k));
      // Another run may have saved its own key meanwhile: this one then goes beside it.
      if (!existsSync(file) || statSync(file).size > 0) file = keyFile(base, mode, owner, `${String(c.body.setup_id)}-${sha(k.body.api_key).slice(0, 8)}`, o);
      writeFileSync(file, `${k.body.api_key}\n`, { mode: 0o600 });
      key = k.body.api_key;
      say(`API key saved in ${file}.`);
      // Until this arrives, running the command again replaces the key.
      await post(at("api-key-saved"), { code, key_hash: sha(key) }, o).catch(() => null);
    } catch (x) {
      if (file && !key && existsSync(file) && statSync(file).size === 0) rmSync(file, { force: true });
      say(`No API key was saved: ${(x as Error).message.replace(/\.$/, "")}. Run the same command again to retry.`);
      return 1;
    }
  }
  if (key && mode === "sandbox" && done.length) {
    const first = made.find((m) => m.name === done[0])!;
    try { say(await sendTest(base, first.name, first.id, key, o, place(first.name))); }
    catch (x) { say(`The test receipt did not go through: ${(x as Error).message}. Try: ${NPX} receipt`); }
  } else if (!key && done.length) say(`This setup came with no API key to collect. To send receipts, make a ${mode === "live" ? "live" : "test"} one in the dashboard under API keys.`);
  if (approved && done.length === names.length) dropApproved(home, setupId);
  if (!done.length) return 1;
  const wire: WireInput = { cwd: o.cwd ?? process.cwd(), api: base, cloud: base === CLOUD, owner, keyFile: key ? fileOf(base, key, o) : null, agents: done.map((n) => ({ name: n, key_id: idOf(n), mode, file: place(n), ...(until[n] && approved?.before ? { before: approved.before, until: until[n] } : {}) })) };
  // The agent is set up by now: a step left to do in the project is said, and is no failure of the setup.
  if (typeof o.add === "function" ? await o.add() : o.add) addTo(wire, say, { run: o.run, keyed: Boolean(key), nameOf: nameOf(home), ...(change ? { change } : {}) });
  else if (change) say(`This folder's project does not sign as ${done[0]}. In the folder of the agent's project, run: ${NPX} add --agent ${side(mode)}/${done[0]}`);
  else for (const l of wireLines(wire)) say(l);
  return failed.length ? 1 : 0;
}

/** Sends one test receipt from an agent set up on this machine, with the API key saved here. */
export async function receipt(agent: string | undefined, api: string | undefined, o: SetupIo = {}): Promise<number> {
  const say = o.say ?? console.log, e = o.env ?? process.env, base = serverUrl(api, e);
  const all = registeredHere(placeFor(base, vernotHome(e))).filter((a) => !agent || named(a, agent));
  // Loading a missing key file would make a new key that nobody registered, and another agent's key must not stand in for it.
  let have = all.filter((a) => existsSync(a.file));
  const gone = all.filter((a) => !have.includes(a));
  for (const a of gone.slice(0, 5)) say(`The signing key for ${side(a.mode)}/${a.agent_id} is gone from this machine (${JSON.stringify(a.file)}). Put the file back, or revoke that agent in the dashboard and set up a new one under another name.`);
  if (gone.length && (agent || !have.length)) { if (have.length) say(`To use the other one: ${NPX} receipt --agent ${have[0].mode}/${have[0].agent_id}`); return 1; }
  if (!have.length) {
    const bare = agent && NAME.test(agent) && (["sandbox", "live"] as const).some((m) => existsSync(fileFor(placeFor(base, vernotHome(e)), m, agent)));
    say(bare ? `There is a key for ${agent} on this machine, but no record that it was registered. Run its setup command again.` : agent ? `No agent called ${plain(agent)} was set up on this machine.` : "No agents were set up on this machine yet."); return 1;
  }
  // One name on both sides: a receipt on the wrong side is never taken back, so only this project or the person decides.
  if (agent && have.length > 1) {
    const mine = keyInProject(o.cwd ?? process.cwd()), here = have.filter((a) => a.key_id === mine || a.before === mine);
    if (here.length !== 1) { say(`${plain(agent)} is on both Live and Test, and this folder's project does not sign as either, so nothing was sent. Name the one you mean: ${NPX} receipt --agent <one of these>: ${have.slice(0, 20).map((b) => `${side(b.mode)}/${b.agent_id}`).join(", ")}`); return 1; }
    have = here;
  } else if (!agent) { const mine = keyInProject(o.cwd ?? process.cwd()); have = [...have].sort((a, b) => Number(b.key_id === mine) - Number(a.key_id === mine)); }
  const tried = new Map<string, string | null>();
  for (const a of have) {
    const who = `${a.mode} ${a.owner}`;
    if (!tried.has(who)) tried.set(who, await usableKey(base, a.owner, kindOf(a.mode), o) ?? (a.mode === "sandbox" ? await usableKey(base, a.owner, "vn_live_", o) : null)); // the sandbox may have gone live
    const key = tried.get(who);
    if (!key) continue;
    try {
      const id = await loadKey(a.file);
      if (id.keyId !== a.key_id) { say(`Stopped: ${JSON.stringify(a.file)} does not hold the key registered for ${a.agent_id}. Put the right file back, or revoke that agent in the dashboard and set up a new one under another name.`); return 1; }
      say(await sendTest(base, a.agent_id, id, key, o, a.file));
      const same = (b: Registered) => b.mode === a.mode && b.owner === a.owner;
      // Agents of several accounts, or sandbox and live ones: only the person knows which this project is.
      if (!all.every(same)) say(`This machine has agents from more than one account or mode. In your agent project, name the one it is to see the change that makes it sign: ${NPX} receipt --agent <one of these>: ${have.slice(0, 20).map((b) => `${side(b.mode)}/${b.agent_id}`).join(", ")}`);
      else for (const l of wireLines({ cwd: o.cwd ?? process.cwd(), api: base, cloud: base === CLOUD, owner: a.owner, keyFile: fileOf(base, key, o), agents: [a, ...have.filter((b) => same(b) && b !== a)].map((b) => ({ name: b.agent_id, key_id: b.key_id, mode: key.startsWith("vn_live_") ? "live" : b.mode, file: b.file, ...prior(b) })) })) say(l);
      return 0;
    } catch (x) { say(`The test receipt did not go through: ${(x as Error).message}`); return 1; }
  }
  say(base === CLOUD ? "No API key on this machine works for that account. Make one in the dashboard under API keys and set VERNOT_API_KEY." : `No API key was saved here for ${base}. Run the setup command for that server again.`);
  return 1;
}

/** For the helper file: the key before the last renewal. */
const prior = (a: Registered) => (a.before && a.until ? { before: a.before, until: a.until } : {});
/** One agent set up on this machine, its key and an API key that works: the one named, else the one this project signs as, else the only one. */
export async function oneHere(agent: string | undefined, base: string, home: string, command: string, o: SetupIo): Promise<{ a: Registered; key: string | null } | null> {
  const say = o.say ?? console.log, all = registeredHere(home), inProject = agent ? null : keyInProject(o.cwd ?? process.cwd());
  const fit = agent ? all.filter((a) => named(a, agent)) : all.filter((a) => inProject !== null && (a.key_id === inProject || a.before === inProject));
  const have = fit.length || agent ? fit : all;
  if (!have.length) { say(agent ? `No agent called ${plain(agent)} was set up on this machine.` : `No agents were set up on this machine yet. To set up this project's agent: ${NPX} setup --add`); return null; }
  if (have.length > 1) { say(`Which agent? Run: ${NPX} ${command} --agent <one of these>: ${have.slice(0, 20).map((b) => `${side(b.mode)}/${b.agent_id}`).join(", ")}`); return null; }
  const a = have[0];
  if (!existsSync(a.file)) { say(`The signing key for ${side(a.mode)}/${a.agent_id} is gone from this machine (${JSON.stringify(a.file)}). Put the file back, or revoke that agent in the dashboard and set up a new one under another name.`); return null; }
  return { a, key: await usableKey(base, a.owner, kindOf(a.mode), o) ?? (a.mode === "sandbox" ? await usableKey(base, a.owner, "vn_live_", o) : null) };
}

/** Makes the change in the project for an agent that is already set up here. Sends nothing. */
export async function add(agent: string | undefined, api: string | undefined, replace: boolean, o: SetupIo = {}): Promise<number> {
  const say = o.say ?? console.log, e = o.env ?? process.env, base = serverUrl(api, e), home = placeFor(base, vernotHome(e));
  const it = await oneHere(agent, base, home, "add", o);
  if (!it) return 1;
  const { a, key } = it;
  return addTo({ cwd: o.cwd ?? process.cwd(), api: base, cloud: base === CLOUD, owner: a.owner, keyFile: key ? fileOf(base, key, o) : null, agents: [{ name: a.agent_id, key_id: a.key_id, mode: a.mode, file: a.file, ...prior(a) }] }, say, { run: o.run, replace, keyed: Boolean(key), nameOf: nameOf(home) });
}

/** Puts an agent's two secrets on the host it runs on (host.ts). */
export async function hostKeys(to: string, agent: string | undefined, api: string | undefined, o: SetupIo & Omit<HostIo, "say">): Promise<number> {
  const say = o.say ?? console.log, e = o.env ?? process.env, base = serverUrl(api, e);
  const it = await oneHere(agent, base, placeFor(base, vernotHome(e)), `host ${plain(to)}`, o);
  if (!it) return 1;
  const { a, key } = it;
  if ((await loadKey(a.file)).keyId !== a.key_id) { say(`Stopped: ${JSON.stringify(a.file)} does not hold the key registered for ${a.agent_id}. Put the right file back.`); return 1; }
  if (!key) { say(`No API key on this machine works for the account of ${a.agent_id}. Make one in the dashboard under API keys, and store it on the host as VERNOT_AGENT_API_KEY yourself.`); return 1; }
  // The key setup saved for agents goes first: the person's own one may be allowed to do more.
  const dir = placeFor(base, userConfigDir(e)), all = savedKeys(base, o), made = all.filter((k) => /[\\/]api-key-[\w-]+$/.test(fileOf(base, k, o) ?? "") && fileOf(base, k, o)!.startsWith(dir));
  const best = await usableKey(base, a.owner, key.startsWith("vn_test_") ? "vn_test_" : "vn_live_", o, made) ?? key, from = fileOf(base, best, o);
  return host(to, { name: a.agent_id, mode: a.mode, keyFile: a.file, apiKey: best, apiFrom: from ?? "VERNOT_API_KEY", cwd: o.cwd ?? process.cwd() }, { ...o, say });
}

/** Whether the person's own agent has sent receipts, not counting this command's tests. Exit code 0 when it has. */
export async function check(agent: string | undefined, api: string | undefined, o: SetupIo = {}): Promise<number> {
  const say = o.say ?? console.log, e = o.env ?? process.env, base = serverUrl(api, e), home = placeFor(base, vernotHome(e)), now = o.now ?? Date.now;
  const it = await oneHere(agent, base, home, "check", o);
  if (!it) return 1;
  const { a, key } = it, who = `${a.agent_id} (${side(a.mode)})`;
  if (!key) { say(`No API key on this machine works for the account of ${who}, so its agent cannot send receipts from here. Make one in the dashboard under API keys.`); return 1; }
  const r = await post(`${base}/api/vernot/setup/receipts`, { key_id: a.key_id }, o, { "X-API-Key": key }).catch(() => null);
  if (!r) { say(`Could not check: no answer from ${base === CLOUD ? "VERNOT Cloud" : base}. Check the connection.`); return 1; }
  if (!r.ok || !Array.isArray(r.body.receipts)) { say(`Could not check: ${whyFrom(base)(r)}`); return 1; }
  const ends = Date.parse(String(r.body.key_ends_at)), left = Math.ceil((ends - now()) / 86_400_000);
  if (left <= 30) say(`Its signing key ${left <= 0 ? "has ended" : `ends in ${left} day${left === 1 ? "" : "s"}`}. Renew it, under the same name: ${NPX} renew --agent ${side(a.mode)}/${a.agent_id}`);
  for (const l of await oldPackages(o.cwd ?? process.cwd(), o.fetch)) say(l);
  const tests = new Set(testsOf(a.file)), rows = (r.body.receipts as { ref?: unknown; at?: unknown }[]).filter((x) => /^(s\d+\/)?\d+$/.test(String(x.ref)) && Number.isFinite(Date.parse(String(x.at)))), own = rows.filter((x) => !tests.has(String(x.ref)));
  if (own.length) {
    const min = Math.max(0, Math.round((now() - Date.parse(String(own[0].at))) / 60_000)), ago = min < 1 ? "less than a minute ago" : min < 120 ? `${min} minute${min === 1 ? "" : "s"} ago` : min < 2880 ? `${Math.round(min / 60)} hours ago` : `${Math.round(min / 1440)} days ago`;
    say(`Yes, ${who} is sending. Its newest receipt is ${own[0].ref}, from ${ago}.`);
    return 0;
  }
  // Renewed, but the place it runs in still has the old key.
  if (a.before && Date.parse(String(a.until)) > now()) {
    const old = await post(`${base}/api/vernot/setup/receipts`, { key_id: a.before }, o, { "X-API-Key": key }).catch(() => null);
    if (old?.ok && Array.isArray(old.body.receipts) && old.body.receipts.some((x: { at?: unknown }) => Date.parse(String(x.at)) > (a.renewed_at ?? 0))) {
      say(`${who} still signs with the key it had before the renewal, which ends on ${dayOf(a.until!)}. Where it runs, put the new key in place before then: ${NPX} host <github, vercel, fly or file> --agent ${side(a.mode)}/${a.agent_id}`);
      return 1;
    }
  }
  say(`${who} has not sent a receipt of its own${r.body.all_of_them ? " yet" : " among the newest 200 of its account"}${rows.length ? ", only a test from this command" : ""}.`);
  say(keyInProject(o.cwd ?? process.cwd()) === a.key_id ? "The helper file is in this project. Check that the agent's own code calls it, run the agent once, and read what it prints: a receipt that was not sent says why." : `This project does not have the helper file for it. In the folder of the agent's project: ${NPX} add --agent ${side(a.mode)}/${a.agent_id}`);
  return 1;
}
