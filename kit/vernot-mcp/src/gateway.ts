// SPDX-License-Identifier: Apache-2.0
/**
 * Sets up a VERNOT Cloud gateway on this computer, from a chat (vernot_gateway_setup) or with `gateway` in a terminal.
 * The gateway is a separate program and is not in this package: a person approves once in the browser, then it comes from
 * VERNOT Cloud, and its size and SHA-256 are checked before it runs. Each gateway gets a folder and a port of its own.
 */
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { apiUrl } from "./cloud.js";

/** A tool the gateway goes in front of: its web address, or the command that starts it. */
export interface GatewayTool { name: string; run: string; kind?: string }
export interface GatewayPlan { name: string; tools: GatewayTool[]; /** More words for the gateway's own setup, such as --key bank:BANK_KEY. */ more?: string[]; /** Make a receipt in VERNOT Cloud for each call through it. The person said yes to this. */ receipts?: boolean; /** Let its setup ask its questions in this terminal. */ guided?: boolean; /** Show the tools on the approval page: a chat wrote them, not the person. */ show?: boolean; client: string }
export interface Started { link: string; code: string; device: string; everyMs: number; until: number; id: string; /** The name that was asked for. Cloud may add a number to it. */ name: string; /** The chat has gone: stop asking. */ off?: boolean }
export interface GatewayDone { /** Holds and blocks. False: it only watches. */ on: boolean; /** Null: this version of the gateway has no command for it. */ receipts: boolean | null; name: string; id: string; dir: string; port: number; tools: string[]; linked: boolean; stop: { ok: boolean; seconds?: number; why?: string } }
export interface GatewayDeps {
  fetch?: typeof fetch; env?: NodeJS.ProcessEnv; home?: string; now?: () => number; sleep?: (ms: number) => Promise<void>;
  /** How long one call from a chat waits before it answers. */
  patience?: number;
  /** Runs the gateway program and gives its exit code and what it said. */
  run?: (args: string[], o: { env: NodeJS.ProcessEnv; cwd: string; show: boolean; ms: number; stop?: AbortSignal }) => Promise<{ code: number; said: string }>;
  /** Starts it on its own, so it stays when this program ends. */
  start?: (args: string[], o: { env: NodeJS.ProcessEnv; cwd: string; log: string }) => void;
}
/** Something the person can act on, in words. */
export class GatewayError extends Error { constructor(readonly code: string, message: string) { super(message); } }
const stop = (code: string, message: string): never => { throw new GatewayError(code, message); };

export const PRACTICE: GatewayTool = { name: "bank", run: "vernot-gateway practice-bank" };
export const DEFAULT_NAME = "My gateway";
const TOOL_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/, KEY = /^vn_(live|test)_[A-Za-z0-9_-]{43}$/, TICKET = /^vngw_[A-Za-z0-9_-]{43}$/, LICENCE = /^[A-Za-z0-9_-]{1000,2000}$/;
const MAX_FILE = 60 << 20, MAX_OPEN = 200 << 20;
export const gatewaysDir = (home = homedir()) => join(home, "vernot-gateways");
/** The part of a path a person can type back, whatever is in it. */
export function q(s: string, win = process.platform === "win32"): string {
  const p = win ? s.replace(/\\/g, "/") : s; // Git Bash drops a backslash, and every shell on Windows takes a slash
  return /^[\w@%+=:,./-]+$/.test(p) ? p : win ? `"${p}"` : `'${p.replace(/'/g, "'\\''")}'`;
}

export function nodeProblem(version = process.versions.node): string | null {
  const [a, b] = version.split(".").map(Number);
  return a > 22 || (a === 22 && b >= 13) ? null : `The gateway needs Node 22.13 or newer, and this is Node ${version}. Install a newer one from nodejs.org, then try again.`;
}

/** `<name>=<url or command>`, as the gateway's own setup takes it. */
export function toolFrom(text: string): GatewayTool {
  const at = text.indexOf("="), name = text.slice(0, at), run = text.slice(at + 1).trim();
  if (at < 1 || !run) stop("bad_tool", `Write a tool as <name>=<address or command>, for example bank=http://localhost:9100/mcp`);
  return plain({ name, run });
}
export const isAddress = (run: string) => URL.canParse(run) && /^https?:$/.test(new URL(run).protocol);
/** `json:` or `mcp:` may stand before the name, as in the gateway's own setup, or before the address. */
export function plain(t: GatewayTool): GatewayTool {
  const n = /^(json:|mcp:)(.+)$/.exec(t.name), r = /^(json:|mcp:)(https?:.+)$/i.exec(t.run.trim()), kind = t.kind ?? n?.[1] ?? r?.[1].toLowerCase();
  return { name: n?.[2] ?? t.name, run: r?.[2] ?? t.run.trim(), ...(kind ? { kind } : {}) };
}
export function checkPlan(p: GatewayPlan): void {
  const n = [...p.name.trim()].length;
  if (!n || n > 40 || /[\p{C}<>]/u.test(p.name)) stop("bad_name", "A gateway's name has 1 to 40 characters.");
  const seen = new Set<string>();
  for (const t of p.tools) {
    if (!TOOL_NAME.test(t.name)) stop("bad_tool", `Tool name ${JSON.stringify(t.name.slice(0, 40))}: use lowercase letters, digits, - and _`);
    if (seen.has(t.name)) stop("bad_tool", `The tool ${t.name} is there twice.`);
    const bare = t.run.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "");
    if (!isAddress(t.run) && (/['"|&;<>`]|\$[A-Za-z_({]/.test(bare) || /(^|\s)~/.test(bare))) stop("bad_tool", `The command of ${t.name} uses a sign only a shell reads, or a quote that is not closed. Write it out in full, or put it in a script and name that.`);
    if (!isAddress(t.run) && (t.kind || /^[a-z][a-z0-9+.-]*:\/\//i.test(t.run) || /^[\w.-]+:\d+(\/\S*)?$/.test(t.run))) stop("bad_tool", `The address of ${t.name} starts with http:// or https://`);
    if (!t.run.trim() || t.run.startsWith("--") || /[\r\n\0]/.test(t.run)) stop("bad_tool", `The tool ${t.name} needs an address or a command.`);
    seen.add(t.name);
  }
  if (!p.guided && !p.tools.length) stop("bad_tool", "Name at least one tool.");
}

async function post(route: string, body: unknown, d: GatewayDeps, ms = 30_000): Promise<Response | null> {
  try {
    return await (d.fetch ?? fetch)(`${apiUrl(d.env ?? process.env)}/api/vernot/portal/${route}`, { method: "POST", redirect: "error", headers: { "Content-Type": "application/json", "X-Vernot-Portal": "1", "User-Agent": "vernot-mcp" }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
  } catch { return null; }
}
const read = async (r: Response | null) => ((await r?.json().catch(() => null)) ?? {}) as Record<string, any>;

/** Asks VERNOT Cloud for a link and a code. Nothing is downloaded or changed yet. */
export async function askApproval(p: GatewayPlan, d: GatewayDeps = {}): Promise<Started> {
  checkPlan(p);
  const now = d.now ?? Date.now;
  // The id is in the public registry with the gateway's key, so nothing the person typed goes in it.
  const id = `gateway-${randomBytes(4).toString("hex")}`;
  const os = ({ darwin: "macOS", win32: "Windows", linux: "Linux" } as Record<string, string>)[process.platform] ?? process.platform;
  const r = await post("cli/device", { client: p.client, os, gateway: { id, name: p.name.trim(), ...(p.receipts ? { receipts: true } : {}), ...(p.show ? { tools: p.tools.map((t) => ({ name: t.name, run: `${t.kind ?? ""}${t.run}` })) } : {}) } }, d), b = await read(r);
  if (r?.status === 429) stop("too_many", "Too many sign in requests from this address. Try again in an hour.");
  if (r?.status === 400 && b.error === "bad_gateway") stop("bad_name", "That name can't be used. A gateway's name has 1 to 40 characters and no link.");
  if (r?.status === 400 && b.error === "bad_tools") stop("bad_tool", String(b.message).slice(0, 300));
  // A server that knows nothing of gateways would give an ordinary key for this approval.
  if (r?.status === 404 || (r?.status === 200 && b.gateway !== id)) stop("gateway_unavailable", "VERNOT Cloud has no gateway to download at the moment. Nothing was changed.");
  const link = String(b.verification_uri_complete ?? "");
  if (r?.status !== 200 || typeof b.device_code !== "string" || !/^[A-Z]{4}-[A-Z]{4}$/.test(String(b.user_code)) || !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1):)[^\s"]+$/.test(link)) stop("unreachable", "VERNOT Cloud did not answer. Nothing was changed. Try again in a minute.");
  const s = (v: unknown, or: number) => (Number(v) > 0 ? Number(v) : or) * 1000;
  return { link, code: String(b.user_code), device: b.device_code, everyMs: s(b.interval, 5), until: now() + s(b.expires_in, 600), id, name: p.name.trim() };
}

interface Approved { key: string; ticket: string; sha256: string; size: number; version: string; name: string; licence?: string }
/** Waits up to `ms` for the approval; null when it is still open. */
export async function awaitApproval(w: Started, ms: number, d: GatewayDeps = {}): Promise<Approved | null> {
  const now = d.now ?? Date.now, sleep = d.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t)));
  for (const end = Math.min(now() + ms, w.until); now() < end && !w.off;) {
    await sleep(Math.min(w.everyMs, Math.max(1000, end - now())));
    if (w.off) break;
    const b = await read(await post("cli/token", { device_code: w.device }, d));
    if (typeof b.api_key === "string") {
      const f = b.download ?? {};
      if (!KEY.test(b.api_key) || !TICKET.test(String(f.ticket)) || !/^[0-9a-f]{64}$/.test(String(f.sha256)) || !(Number(f.size) > 0 && Number(f.size) <= MAX_FILE)) stop("bad_answer", `VERNOT Cloud's answer could not be read, so nothing was downloaded. ${await giveBack(b.api_key, d)}`);
      return { key: b.api_key, ticket: f.ticket, sha256: f.sha256, size: Number(f.size), version: String(f.version ?? "").replace(/[^\w.-]/g, "").slice(0, 40), name: typeof b.gateway?.name === "string" ? b.gateway.name : w.name, ...(LICENCE.test(String(b.licence_key)) ? { licence: b.licence_key } : {}) };
    }
    if (b.error === "slow_down") w.everyMs += 5000;
    else if (b.error === "access_denied") stop("declined", "The person declined, so nothing was downloaded or changed.");
    else if (b.error === "expired_token") stop("code_expired", RAN_OUT);
  }
  return now() >= w.until ? stop("code_expired", RAN_OUT) : null;
}
const RAN_OUT = "The code ran out, so nothing was downloaded. Start again for a new one. If it was approved in the last seconds, a person can revoke the new key in the dashboard, under API keys.";
/** After a setup that failed: Cloud revokes the new key and frees the name. Says what became of the key. */
async function giveBack(key: string, d: GatewayDeps, ms = 10_000): Promise<string> {
  const r = await post("cli/cancel", { api_key: key }, d, ms);
  return r?.ok ? "Its new API key was revoked." : "Its new API key could not be revoked from here: a person can revoke it in the dashboard, under API keys.";
}

/** The gateway program from the archive. Read in memory, and only plain files in one folder are accepted, so nothing in it can pick where it lands. */
export function programIn(tgz: Uint8Array): Buffer {
  const bad = () => stop("bad_archive", "The downloaded file is not a gateway archive, so nothing was run.");
  let tar: Buffer;
  try { tar = gunzipSync(tgz, { maxOutputLength: MAX_OPEN }); } catch { return bad(); }
  let program: Buffer | null = null;
  for (let at = 0; at + 512 <= tar.length;) {
    const h = tar.subarray(at, at + 512), text = (a: number, n: number) => h.subarray(a, a + n).toString("utf8").replace(/\0.*$/s, "");
    if (h.every((x) => x === 0)) break;
    const size = parseInt(text(124, 12).trim(), 8), kind = text(156, 1) || "0", name = text(0, 100);
    if (!Number.isSafeInteger(size) || size < 0 || at + 512 + size > tar.length) return bad();
    if (kind === "0") {
      if (text(345, 155) || !/^vernot-gateway-sidecar-[\w.-]+\/[\w.-]+$/.test(name)) return bad();
      if (name.endsWith("/gateway.mjs")) { if (program) return bad(); program = Buffer.from(tar.subarray(at + 512, at + 512 + size)); }
    } else if (kind !== "5" && kind !== "x" && kind !== "g") return bad();
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return program ?? bad();
}

/** Fetches the approved archive, checks its size and SHA-256, and gives the program in it. Writes nothing. */
export async function gatewayProgram(a: { ticket: string; size: number; sha256: string }, d: GatewayDeps = {}): Promise<Buffer> {
  const r = await post("cli/gateway", { ticket: a.ticket }, d, 600_000);
  if (!r?.ok || !r.body) return stop("download_failed", `The gateway could not be downloaded${r ? ` (${r.status})` : ""}. Nothing was run. Start again for a new approval.`);
  const parts: Uint8Array[] = [];
  let n = 0;
  try { for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) { n += p.length; if (n > a.size) break; parts.push(p); } } catch { return stop("download_failed", "The download did not finish. Nothing was run. Start again for a new approval."); }
  const file = Buffer.concat(parts);
  if (n !== a.size || createHash("sha256").update(file).digest("hex") !== a.sha256) stop("wrong_file", "The download does not match what VERNOT Cloud said it would be, so it was thrown away and nothing was run. Start again.");
  return programIn(file);
}

/** Ports of the gateways this person has, also those that are not running now. */
function takenPorts(home: string): Set<number> {
  const here = gatewaysDir(home), dirs = [join(home, "vernot-gateway")];
  try { dirs.push(...readdirSync(here).map((x) => join(here, x))); } catch { /* none yet */ }
  return new Set(dirs.flatMap((x) => { try { return [Number(/^PORT=(\d+)$/m.exec(readFileSync(join(x, "gateway.env"), "utf8"))?.[1])]; } catch { return []; } }));
}
const portFree = (port: number) => new Promise<boolean>((ok) => { const s = createServer().once("error", () => ok(false)).listen(port, "127.0.0.1", () => s.close(() => ok(true))); });
/** A port no gateway has, kept for this setup until its gateway listens: the file is what claims it, for everyone on the computer. */
async function freePort(home: string): Promise<{ port: number; release: () => void }> {
  for (let port = 8787; port < 8987; port++) {
    const claim = join(tmpdir(), `vernot-gateway-port-${port}`), release = () => rmSync(claim, { force: true });
    try { if (Date.now() - lstatSync(claim).mtimeMs > 2 * 3_600_000) release(); } catch { /* none, or another person's */ }
    try { writeFileSync(claim, "", { flag: "wx", mode: 0o600 }); } catch (e) { if (["EEXIST", "EPERM", "EACCES"].includes((e as NodeJS.ErrnoException).code!)) continue; throw e; }
    if (!takenPorts(home).has(port) && await portFree(port)) return { port, release };
    release();
  }
  return stop("no_port", "No free port from 8787 to 8986 on this computer.");
}
/** A new folder named after the gateway. Making it is what claims it, so two setups at once never share one. */
function newFolder(home: string, name: string): string {
  let slug = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "gateway";
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/.test(slug)) slug += "-gateway"; // names Windows keeps for itself
  mkdirSync(gatewaysDir(home), { recursive: true, mode: 0o700 });
  for (let i = 1; i < 1000; i++) {
    const dir = join(gatewaysDir(home), i === 1 ? slug : `${slug}-${i}`);
    try { mkdirSync(dir, { mode: 0o700 }); return dir; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
  return stop("no_folder", `No free folder for ${name} in ${gatewaysDir(home)}.`);
}

const ENDS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
export const runProgram: NonNullable<GatewayDeps["run"]> = (args, o) => new Promise((done) => {
  const c = spawn(process.execPath, args, { cwd: o.cwd, env: o.env, stdio: o.show ? "inherit" : ["ignore", "pipe", "pipe"], windowsHide: true });
  let said = "";
  const keep = (b: Buffer) => { said = (said + b.toString("utf8")).slice(-20_000); };
  c.stdout?.on("data", keep); c.stderr?.on("data", keep);
  const t = setTimeout(() => c.kill(), o.ms), stopIt = () => { c.kill(); };
  process.once("exit", stopIt); o.stop?.addEventListener("abort", stopIt);
  const over = () => { clearTimeout(t); process.off("exit", stopIt); };
  c.once("error", (e) => { over(); done({ code: 1, said: e.message }); });
  c.once("close", (code) => { over(); done({ code: code ?? 1, said }); });
});
const startProgram: NonNullable<GatewayDeps["start"]> = (args, o) => {
  const log = openSync(o.log, "a", 0o600);
  try { spawn(process.execPath, args, { cwd: o.cwd, env: o.env, detached: true, stdio: ["ignore", log, log], windowsHide: true }).once("error", () => {}).unref(); } finally { closeSync(log); }
};
/** The last thing a program said, on one line, for a message. It never holds a key: the gateway prints none. */
const last = (said: string) => said.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-6).join(" ").replace(/\bvn_(live|test)_[\w-]+/g, "[key]").slice(0, 600);

/** Everything after the approval. `step` hears what happens now. */
export async function install(p: GatewayPlan, w: Started, a: Approved, step: (s: string) => void, d: GatewayDeps = {}): Promise<GatewayDone> {
  const env = d.env ?? process.env, home = d.home ?? homedir(), run = d.run ?? runProgram, sleep = d.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t)));
  const now = d.now ?? Date.now;
  /** Every failure before there is a gateway gives the key back. */
  let given: Promise<string> | undefined;
  const give = (ms?: number) => (given ??= giveBack(a.key, d, ms));
  const back = async (e: unknown): Promise<never> => { const m = await give(); if (e instanceof GatewayError) throw new GatewayError(e.code, `${e.message} ${m}`); throw new Error(`${(e as Error).message}. ${m}`); };
  let dir = "", release = () => {};
  const at = (f: string) => join(dir, f), whole = () => dir !== "" && existsSync(at("agent.json")); // the last file setup writes
  // Until setup is done the folder holds only a program and a key: closing the window or Ctrl C takes it away again.
  const undo = () => { if (dir && !whole()) rmSync(dir, { recursive: true, force: true }); release(); release = () => {}; };
  const child = new AbortController();
  const leave = (s: string) => {
    if (asking && s === "SIGINT") return; // the gateway's own questions end on it, and say so
    child.abort();
    const keep = whole();
    process.off("exit", undo); undo();
    void (keep ? Promise.resolve() : give(3000)).finally(() => process.exit(130));
  };
  const stopped = () => { if (child.signal.aborted) stop("setup_failed", "The setup was closed."); };
  let asking = false;
  // This gateway's folder says its port and keys, not a variable that was set for another one.
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(PORT|HOST|VERNOT_.*)$/i.test(k)));
  // `link` writes the address into the folder, so the start needs none: a start with a setting of its own is one `update` does not repeat.
  const childEnv: NodeJS.ProcessEnv = { ...clean, VERNOT_API_URL: apiUrl(env) };
  const again = (cmd: string) => `node ${q(at("gateway.mjs"))} ${cmd} ${q(dir)}`;
  let port: number;
  process.on("exit", undo); for (const s of ENDS) process.on(s, leave);
  try {
    step(`Downloading the gateway${a.version ? ` ${a.version}` : ""} and checking it`);
    const program = await gatewayProgram(a, d);
    stopped();
    dir = newFolder(home, a.name);
    const put = (f: string, text: string | Buffer) => writeFileSync(at(f), text, { flag: "wx", mode: 0o600 });
    put("gateway.mjs", program);
    // `link` takes these three and removes them, so there is no second approval.
    put("cloud.key", `${a.key}\n`);
    put("cloud.id", w.id);
    if (a.licence) put("cloud.licence", a.licence);
    ({ port, release } = await freePort(home));
    step(p.guided ? "Setting it up" : `Setting it up in front of ${p.tools.map((t) => t.name).join(", ")}`);
    stopped();
    asking = !!p.guided;
    const words = [at("gateway.mjs"), "setup", "--dir", dir, "--port", String(port), ...p.tools.flatMap((t) => ["--tool", `${t.kind ?? ""}${t.name}=${t.run}`]), ...(p.more ?? [])];
    const made = await run(words, { env: childEnv, cwd: process.cwd(), show: !!p.guided, ms: p.guided ? 3_600_000 : 180_000, stop: child.signal });
    if (made.code !== 0 || !whole()) stop("setup_failed", `The gateway's setup stopped${p.guided ? "" : `: ${last(made.said) || "it gave no reason"}`}. ${whole() ? `What it made is in ${dir}, not started and not linked. To go on: ${again("link")}, then ${again("start")}` : "Nothing is left on this computer."}`);
  } catch (e) { const keep = whole(); undo(); if (keep) throw e; return await back(e); } finally { process.off("exit", undo); for (const s of ENDS) process.off(s, leave); }

  const file = at("gateway.mjs");
  step("Linking it to VERNOT Cloud");
  const link = await run([file, "link", dir], { env: childEnv, cwd: dir, show: false, ms: 60_000 }), linked = link.code === 0;
  let receipts: boolean | null = has(dir, RECEIPTS) ? false : null;
  if (linked && p.receipts && receipts === false) {
    step("Turning receipts on");
    receipts = (await run([file, "receipts", "on", dir], { env: childEnv, cwd: dir, show: false, ms: 30_000 })).code === 0;
  }
  step("Starting it");
  (d.start ?? startProgram)([file, "start", dir], { env: clean, cwd: dir, log: at("gateway.log") });
  const key = (JSON.parse(readFileSync(at("gateway.key"), "utf8")) as { key_id: string }).key_id;
  let up = false;
  for (const end = now() + 60_000; !up && now() < end;) {
    await sleep(300);
    const r = await (d.fetch ?? fetch)(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(2000), redirect: "error" }).catch(() => null);
    up = (await read(r)).key_id === key;
  }
  release();
  const done = { name: a.name, id: w.id, dir, port, tools: toolsIn(dir), linked, on: rulesOn(dir), receipts };
  if (!up) return { ...done, stop: { ok: false, why: `The gateway is set up but did not start. The reason is in ${at("gateway.log")}. To start it: ${again("start")}` } };
  if (!linked) return { ...done, stop: { ok: false, why: `It runs, but is not linked to VERNOT Cloud: ${last(link.said)} Try again with: ${again("link")}` } };
  step("Stopping a test agent, to check that Stop works. This takes up to two minutes");
  const t = await run([file, "stop-test", dir], { env: childEnv, cwd: dir, show: false, ms: 240_000 });
  const seconds = Number(/refused the test agent (\d+) second/.exec(t.said)?.[1]);
  return { ...done, stop: t.code === 0 && seconds > 0 ? { ok: true, seconds } : { ok: false, why: `${/Stop is not proven: (.+)/.exec(t.said)?.[1] ?? last(t.said)} To test again: ${again("stop-test")}` } };
}
const toolsIn = (dir: string): string[] => { try { return Object.keys((JSON.parse(readFileSync(join(dir, "agent.json"), "utf8")) as { mcpServers: object }).mcpServers); } catch { return []; } };

const text = (f: string) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
/** Commands newer gateways have. The program and this package are released apart, so the one that was downloaded is asked. */
const RULES_ON = "rules [folder] [--on]", ASK_OVER = "[--ask-over <dollars>]", RECEIPTS = "receipts on|off";
/** Setup writes this line only for a tool that pays someone and says how much. */
const pays = (dir: string) => /^Read spend for /m.test(text(join(dir, "rules.txt")));
const has = (dir: string, usage: string) => text(join(dir, "gateway.mjs")).includes(usage);
export const rulesOn = (dir: string) => /^Guard mode: enforce\s*$/m.test(text(join(dir, "rules.running.txt")) || text(join(dir, "rules.txt")));

export const ONLY_WATCHING = "This gateway only watches for now: every call goes through, and nothing is stopped.";
export const WHAT_ON_DOES = "With protection on, calls that change something wait for a yes, and calls that only read go through. Your own rules in rules.txt count too.";
export const RECEIPTS_COST = "With receipts on, each call uses 2 of your plan's receipts: one for the call and one for the answer. Reading its tool list uses 2 as well.";
export const FULL_PROTECTION = "This protects against a mistake or a bad instruction. An agent that can use your files and terminal could still go round the gateway: for full protection, run it on another computer or as another user.";

export const headline = (r: GatewayDone) => (!r.linked ? "Gateway set up, not linked" : r.stop.ok ? "Gateway linked, stop tested" : "Gateway linked, stop not proven");
/** What to do next, each as one command. The folder is always named, as a person may have several gateways. */
export function commands(r: Pick<GatewayDone, "dir" | "tools">) {
  const g = `node ${q(join(r.dir, "gateway.mjs"))}`, dir = q(r.dir);
  return {
    connect: r.tools.map((t) => `claude mcp add --scope user ${t} -- ${g} connect ${dir} ${t}`),
    approve: `${g} approve ${dir}`, phone: `${g} approver ${dir}`, on: has(r.dir, RULES_ON) ? `${g} rules ${dir} --on` : null, askOver: has(r.dir, RULES_ON) && has(r.dir, ASK_OVER) && pays(r.dir) ? `${g} rules ${dir} --on --ask-over 500` : null, receipts: `${g} receipts on ${dir}`, rules: `${g} rules ${dir}`, close: `${g} quit ${dir}`,
  };
}

/** One setup at a time for a chat. A call answers within about 25 seconds, and is made again to hear how it goes. */
export function gatewayInChat(d: GatewayDeps = {}) {
  const now = d.now ?? Date.now, wait = () => new Promise<void>((r) => { setTimeout(r, d.patience ?? 25_000).unref?.(); });
  type Job = { plan: GatewayPlan; w: Started; step: string; approved?: boolean; work: Promise<void>; done?: GatewayDone; error?: unknown };
  let job: Job | null = null, busy: Promise<{ ok: boolean; body: Record<string, unknown> }> | null = null;

  const waits = (j: Job) => ({ ok: true, body: {
    done: false, waiting_for: "the person", link: j.w.link, code: j.w.code, minutes_left: Math.max(1, Math.ceil((j.w.until - now()) / 60_000)),
    after_approval: [
      "Download the VERNOT Cloud gateway from VERNOT Cloud and check its SHA-256",
      `Set it up as "${j.plan.name}" in a new folder in ${gatewaysDir(d.home)}, in front of ${j.plan.tools.map((t) => `${t.name} (${t.run === PRACTICE.run ? "a practice bank that moves no money" : t.run})`).join(", ")}`,
      "Save an API key for it in that folder, for 90 days", "Start it, link it to the dashboard, and stop a made up agent once to check that Stop works",
    ],
    next: "Show the person the link, the code and the list above. They open the link, sign in to VERNOT Cloud, check that the page shows the same code and approve. Only an owner or admin of the account can. When they say it is done, call vernot_gateway_setup again. Never open the link or approve it yourself.",
  } });
  const finished = (r: GatewayDone) => {
    const c = commands(r);
    return { ok: r.linked && r.stop.ok, body: {
      done: true, result: headline(r), name: r.name, gateway_id: r.id, folder: r.dir, port: r.port,
      ...(r.stop.ok ? { stop_test: `The gateway refused a test agent ${r.stop.seconds} seconds after it was stopped in VERNOT Cloud.` } : { problem: r.stop.why }),
      covers: `Only calls sent through the gateway. ${FULL_PROTECTION}`,
      protection: r.on ? "On: calls that need a yes wait for one." : `Off. ${ONLY_WATCHING} ${WHAT_ON_DOES}`,
      ...(r.on ? {} : { turn_protection_on: c.on ? `${c.on} --yes` : `Add the line "Turn the rules on" to ${join(r.dir, "rules.txt")}, then ${c.rules} --yes` }),
      ...(!r.on && c.askOver ? { turn_protection_on_for_payments_over_500_dollars: `${c.askOver} --yes` } : {}),
      ...(r.receipts === null ? {} : { receipts: r.receipts ? `On: each call gets a receipt. ${RECEIPTS_COST}` : `Off: calls through the gateway get no receipt. ${RECEIPTS_COST}` }), ...(r.receipts === false ? { turn_receipts_on: c.receipts } : {}),
      connect: c.connect, say_yes_from_the_dashboard_or_a_phone: `The person runs this in a terminal of their own: ${c.phone}`, approve_a_call: `The person runs this in a terminal of their own: ${c.approve}`,
      change_rules: `Edit ${join(r.dir, "rules.txt")}, then ${c.rules}. A change that makes the rules looser waits until the person says yes to it.`, close: c.close,
      next: [
        "Tell the person the result in one line.",
        r.on ? "" : "Say plainly that the gateway only watches and stops nothing yet, and ask if you should turn protection on. Run turn_protection_on only after they say yes."
          + (c.askOver ? " If it is for payments, also ask above what amount it should ask them first, and suggest 500 dollars. Then run the command for payments over 500 dollars with their amount in it. Without an amount every payment waits for a yes." : ""),
        r.receipts === false ? "Say that these calls get no receipts, what turning them on uses, and ask if they want them. Never turn them on without a yes." : "",
        "Ask before you add the gateway to this app with the connect command, in place of the tool's own entry.",
        "Suggest that the person adds their phone or browser to say yes with: after that, a yes needs their passkey. Never open approver.key, stop.key or gateway.env, and never answer an approval yourself.",
      ].filter(Boolean).join(" "),
    } };
  };
  const failed = (e: unknown) => ({ ok: false, body: { done: false, error: e instanceof GatewayError ? e.code : "failed", message: e instanceof GatewayError ? e.message : `The setup stopped: ${(e as Error).message}` } });

  type Asked = { name?: string; tools?: GatewayTool[]; receipts?: boolean };
  async function call(i: Asked) {
    const other = (j: Job) => Boolean((i.name?.trim() && i.name.trim() !== j.plan.name) || (i.tools?.length && JSON.stringify(i.tools) !== JSON.stringify(j.plan.tools)));
    // One that ended while nobody asked does not stand in for a new one.
    let earlier: Record<string, unknown> | undefined;
    try {
      if (job && other(job) && (job.done || job.error !== undefined)) { earlier = { setup_of: job.plan.name, ...(job.done ? finished(job.done) : failed(job.error)).body }; job = null; }
      if (!job) {
        const old = nodeProblem();
        if (old) stop("old_node", old);
        const plan: GatewayPlan = { name: i.name?.trim() || DEFAULT_NAME, tools: i.tools?.length ? i.tools : [PRACTICE], client: "VERNOT gateway from a chat", show: true, ...(i.receipts ? { receipts: true } : {}) };
        const w = await askApproval(plan, d), j: Job = { plan, w, step: "Waiting for the approval", work: Promise.resolve() };
        // Asked for on its own from here, so an approval is never missed because the chat was slow to say so.
        j.work = (async () => { const a = await awaitApproval(w, w.until, d) ?? stop("closed", "The chat was closed before the approval."); j.approved = true; j.done = await install(plan, w, a, (s) => { j.step = s; }, d); })().catch((e: unknown) => { j.error = e; });
        job = j;
        const gone = () => { if (!j.approved) w.off = true; };
        process.stdin.once("end", gone); void j.work.finally(() => process.stdin.off("end", gone));
        const r = waits(j);
        return earlier ? { ...r, body: { earlier, ...r.body } } : r;
      }
      const j = job, note = other(j) ? { not_used: `This is about the setup of "${j.plan.name}", which was still open, so the new name or tools were not used. Finish it first, or have the person press Deny. Then ask again.` } : {};
      await Promise.race([j.work, wait()]);
      if (j.error !== undefined) { job = null; const r = failed(j.error); return { ...r, body: { ...r.body, ...note } }; }
      if (!j.approved) { const r = waits(j); return { ...r, body: { ...r.body, ...note } }; }
      if (!j.done) return { ok: true, body: { done: false, approved: true, now: j.step, next: "The setup is running. Call vernot_gateway_setup again to hear how it goes.", ...note } };
      job = null;
      const r = finished(j.done);
      return { ...r, body: { ...r.body, ...note } };
    } catch (e) { job = null; const r = failed(e); return earlier ? { ...r, body: { ...r.body, earlier } } : r; }
  }
  let of = "";
  return async (i: Asked = {}) => {
    const mine = JSON.stringify(i);
    // The same question asked twice at once gets one answer; another one waits its turn.
    while (busy) { const same = of === mine, r = await busy; if (same) return r; }
    of = mine;
    return (busy = call({ ...i, ...(i.tools ? { tools: i.tools.map(plain) } : {}) }).finally(() => { busy = null; }));
  };
}
