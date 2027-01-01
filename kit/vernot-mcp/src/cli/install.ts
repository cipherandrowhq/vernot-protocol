// SPDX-License-Identifier: Apache-2.0
/**
 * `setup` with no code: names the agent, makes its key here, and opens the browser. The person signs in, compares a
 * check code made from that key and approves once. The setup then finishes as it does with a code (setup.ts).
 * A coding agent sees what a command prints only once it ends. So with no terminal the command ends as soon as there is
 * something to approve, and the same command run again carries on.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { vernotHome } from "./keys.js";
import { NPX, side, detect } from "./wire.js";
import { keyInProject } from "./add.js";
import { CLOUD, ID, add, approvedHere, checkCode, dropApproved, fileFor, isRegistered, keyIdHere, loadKey, placeFor, post, putBack, saveApproved, savedKeyHashes, serverUrl, setup, whyFrom, type Approved, type Change, type Reply, type SetupIo } from "./setup.js";

export interface InstallIo extends SetupIo {
  /** Asks one question; null when there is no terminal to ask in. */
  ask?: ((question: string) => Promise<string>) | null;
  open?: (url: string) => void;
  /** Stay until the approval even with no terminal. */
  wait?: boolean;
}
/** What a run with no terminal leaves for the next one. The device code is a secret, so the file is this person's alone. */
interface Waiting { device_code: string; user_code: string; setup_id: string; url: string; name: string; key_id: string; until: number; cwd: string; change?: Change; staged?: string; before?: string; mode?: string }
/** The part of it that says the agent is already there (change.ts). */
type Of = Pick<Waiting, "change" | "staged" | "before" | "mode">;
const waitingDir = (home: string) => join(home, "agents", "new");
function waitingHere(home: string): Array<Waiting & { file: string }> {
  try {
    return readdirSync(waitingDir(home)).filter((f) => f.endsWith(".waiting")).flatMap((f) => { const file = join(waitingDir(home), f); try { const w = JSON.parse(readFileSync(file, "utf8")) as Waiting; return NAME.test(String(w.name)) && ID.test(String(w.setup_id)) && typeof w.device_code === "string" && typeof w.until === "number" ? [{ ...w, file }] : []; } catch { return []; } });
  } catch { return []; }
}
/** Under the two minutes most coding agents give a command. */
const LOOK_AGAIN_MS = 90_000;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$/;
/** The dashboard's API wants this on every call, signed in or not. */
const HEADERS = { "X-Vernot-Portal": "1" };
const NAME_RULE = "Agent names: up to 64 letters, digits or . _ : @ - and no spaces.";

/** The project's own name, or its folder's. */
export function suggestName(cwd: string): string {
  const read = (f: string) => { try { return readFileSync(join(cwd, f), "utf8"); } catch { return ""; } };
  let name = "";
  try { name = String(JSON.parse(read("package.json")).name ?? ""); } catch { /* not a Node project */ }
  name ||= /^\[(?:project|tool\.poetry)\][^[]*?^name\s*=\s*["']([^"']+)/ms.exec(read("pyproject.toml"))?.[1] ?? basename(cwd);
  return name.replace(/^@/, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "").slice(0, 64).replace(/[^A-Za-z0-9]+$/, "") || "my-agent";
}

export function openBrowser(url: string): void {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]];
  try { spawnSync(cmd as string, args as string[], { stdio: "ignore", timeout: 5000 }); } catch { /* the address is printed too */ }
}

export async function terminal(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return await rl.question(question); } finally { rl.close(); }
}

/** The browser approval of one new key, for `install` and for change.ts. `again`: the command that carries on or starts over. */
export function approval(api: string | undefined, browser: boolean, o: InstallIo, again: (name: string) => string) {
  const say = o.say ?? console.log, e = o.env ?? process.env, now = o.now ?? Date.now, base = serverUrl(api, e);
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const ask = o.ask !== undefined ? o.ask : process.stdin.isTTY && process.stdout.isTTY ? terminal : null;
  const home = placeFor(base, vernotHome(e)), cwd = o.cwd ?? process.cwd(), portal = (step: string) => `${base}/api/vernot/portal/cli/${step}`;
  if (base !== CLOUD) say(`This is not VERNOT Cloud. The command names another server: ${base}`);

  const DROPPED = `Setup stopped: no answer from ${base === CLOUD ? "VERNOT Cloud" : base}. Check the connection.`;
  /** Asks until the person decides, or for this long. A dropped connection or a busy server is not an answer: keep waiting. */
  const decided = async (w: Omit<Waiting, "until" | "cwd">, ms: number, every: number): Promise<{ code: string } | "declined" | "expired" | "bad" | null> => {
    const until = now() + ms;
    let wait = every, first = true;
    while (now() < until) {
      if (!first) await sleep(wait);
      first = false;
      const r = await post(portal("token"), { device_code: w.device_code }, o, HEADERS).catch(() => null);
      if (typeof r?.body.setup_code === "string") {
        if (!/^vnsetup_[\w-]{20,120}$/.test(r.body.setup_code)) return "bad";
        saveApproved(home, { setup: w.setup_id, code: r.body.setup_code, keys: { [w.name]: w.key_id }, ...(w.change ? { change: w.change, staged: w.staged, before: w.before } : {}) });
        return { code: r.body.setup_code };
      }
      if (r?.body.error === "slow_down") wait = Math.min(wait + 5000, 60_000);
      else if (r?.body.error === "access_denied") return "declined";
      else if (r?.body.error === "expired_token") return "expired";
    }
    return null;
  };
  const DECLINED = "Declined in the browser. No key was registered.", UNREADABLE = "Setup stopped: the server's answer could not be read.";
  /** For a coding agent to pass on, which reads this only when the command has ended. */
  const askPerson = (w: Pick<Waiting, "url" | "user_code" | "setup_id" | "name" | "key_id" | "change" | "mode">) => say(`\nA person has to approve this once. Show them these lines as they are:\n\n  Open ${w.url}\n  Your code:  ${w.user_code}\n  Check code: ${checkCode(w.setup_id, { [w.name]: w.key_id })}\n  Sign in or sign up, and approve if the page shows these same codes.\n\nWhen they say it is approved, run the same command again and it finishes. This one does the same: ${again(w.mode && w.change === "renew" ? `${side(w.mode)}/${w.name}` : w.name)}\nThe codes work for 10 minutes. After that, the same command gives new ones.`);

  /** The rest of a setup a person approved. A run that is cut off can be run again. */
  const finish = async (code: string, name: string): Promise<number> => {
    let done = 1;
    const offer = async () => detect(cwd).length > 0 && /^\s*(y|yes)?\s*$/i.test(String(await ask!("\nInstall the package and add the helper file to this project now? Your own code is not changed. (Y/n) ") ?? "n"));
    try { done = await setup(code, api, { ...o, add: o.add ?? (ask ? offer : false) }); } catch (x) { say(x instanceof TypeError && x.message === "fetch failed" ? DROPPED : `Setup stopped: ${(x as Error).message}`); }
    if (done !== 0) say(`To try again: ${again(name)}`);
    return done;
  };

  /** Asks for the approval of one key. A lost connection gets one more try: an approval nobody saw just runs out. */
  const begin = async (name: string, key_id: string, from?: () => Promise<unknown>): Promise<Reply | null> => {
    const once = async () => post(portal("device"), { client: "VERNOT setup command", os: { darwin: "macOS", win32: "Windows", linux: "Linux" }[process.platform as string] ?? process.platform, agents: { [name]: key_id }, saved_keys: savedKeyHashes(base, o), ...(from ? { from: await from() } : {}) }, o, HEADERS);
    return once().catch(once).catch(() => null);
  };
  /** Shows the person the link and the codes, waits as long as this run may, and finishes. */
  const settle = async (start: Reply, name: string, key_id: string, of: Of = {}): Promise<number> => {
    const { device_code, user_code, setup_id, verification_uri_complete: url, interval, expires_in } = start.body;
    if (typeof device_code !== "string" || !/^[A-Z]{4}-[A-Z]{4}$/.test(String(user_code)) || !ID.test(String(setup_id)) || !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1):)[\w.:/#=?%-]{1,300}$/.test(String(url))) { say(UNREADABLE); return 1; }
    const w = { device_code, user_code: String(user_code), setup_id: String(setup_id), url: String(url), name, key_id, ...of }, lasts = Math.min(Number(expires_in) || 600, 1800) * 1000;
    if (!ask && !o.wait) {
      mkdirSync(waitingDir(home), { recursive: true, mode: 0o700 });
      writeFileSync(join(waitingDir(home), `${w.setup_id}.waiting`), JSON.stringify({ ...w, until: now() + lasts, cwd }), { mode: 0o600 });
      if (browser) (o.open ?? openBrowser)(w.url);
      askPerson(w);
      return 0;
    }
    say(`\n  ${browser ? "Opening" : "Open"} ${url}\n  Your code:  ${user_code}\n  Check code: ${checkCode(setup_id, { [name]: key_id })}\n\nSign in or sign up, and approve if the page shows these same codes.`);
    if (browser) (o.open ?? openBrowser)(url);
    const every = Math.min(Math.max(Number(interval) || 5, 1), 60) * 1000;
    await sleep(every);
    const got = await decided(w, lasts, every);
    if (got === "declined" || got === "bad") { say(got === "bad" ? UNREADABLE : DECLINED); return 1; }
    if (got && got !== "expired") return finish(got.code, name);
    say(`Nobody approved it in time. No key was registered. Run the command again to retry.`);
    return 1;
  };
  /** What an earlier run with no terminal left waiting. A number: this run is over with that exit code. "expired": ask again. Null: nothing was waiting. */
  const waited = async (mine: (w: Waiting) => boolean): Promise<number | { expired: string } | null> => {
    let gone: string | null = null;
    for (const w of o.wait || ask ? [] : waitingHere(home).filter(mine)) {
      const got = now() < w.until ? await decided(w, LOOK_AGAIN_MS, 5000) : "expired";
      if (!got) { say("Not approved yet."); askPerson(w); return 0; }
      rmSync(w.file, { force: true });
      if (got === "declined" || got === "bad") { say(got === "bad" ? UNREADABLE : DECLINED); return 1; }
      if (got !== "expired") return finish(got.code, w.name);
      gone ??= w.name;
    }
    return gone ? { expired: gone } : null;
  };
  /** Approved before, but cut off: carry on while its code works. After that the same key goes to a new approval. */
  const carryOn = async (name: string, mine: (a: Approved) => boolean): Promise<number | null> => {
    for (const a of approvedHere(home).filter((x) => Object.hasOwn(x.keys, name) && mine(x))) {
      const r = await post(`${base}/api/vernot/setup/check`, { code: a.code }, o).catch(() => null);
      if (!r || r.status === 429 || r.status >= 500) { say(`${DROPPED} Then run the same command again.`); return 1; }
      if (r.ok) { say(`Carrying on with ${name}, which was already approved.`); return finish(a.code, name); }
      putBack(home, name, a.keys[name], a); dropApproved(home, a.setup);
    }
    return null;
  };
  return { say, base, home, cwd, ask, now, DROPPED, begin, settle, waited, carryOn };
}

export async function install(given: string | undefined, api: string | undefined, browser: boolean, o: InstallIo = {}): Promise<number> {
  const again = (name: string) => `${NPX} setup${o.add ? " --add" : ""} --name ${name}${serverUrl(api, o.env ?? process.env) === CLOUD ? "" : ` --api ${serverUrl(api, o.env ?? process.env)}`}`;
  const { say, base, home, cwd, ask, DROPPED, begin, settle, waited, carryOn } = approval(api, browser, o, again), why = whyFrom(base);

  // Started by an earlier run with no terminal, in this folder or under this name.
  const was = await waited((x) => !x.change && (given ? x.name === given : x.cwd === cwd));
  if (typeof was === "number") return was;
  if (was) given ??= was.expired; // a new approval, for the same agent

  let name = given, start: Reply | null, file: string, key_id: string;
  for (let tries = 0; ; tries++) {
    if (!name) {
      const own = suggestName(cwd);
      if (ask) name = (await ask(tries ? "Another name: " : `Name this agent (${own}): `)).trim() || (tries ? "" : own);
      else if (o.add) name = own;
      else { say(`Name the agent: ${NPX} setup --name <name>. Use a new name for each agent.`); return 2; }
    }
    if (NAME.test(name)) { const r = await carryOn(name, (x) => !x.change); if (r !== null) return r; }
    const mode = NAME.test(name) ? (["sandbox", "live"] as const).find((m) => existsSync(fileFor(home, m, name!))) : undefined;
    if (NAME.test(name) && !mode) {
      // Kept apart until Cloud says whether the account is a sandbox. A key left by an attempt nobody approved is used again.
      file = fileFor(home, "new", name);
      try { const id = await loadKey(file); if (id.alg !== "ML-DSA-44") throw new Error(`${file}: not an ML-DSA-44 key`); key_id = id.keyId; } catch (x) { say(`Setup stopped: ${(x as Error).message}`); return 1; }
      start = await begin(name, key_id);
      if (!start) { say(`${DROPPED} Then run the same command again.`); return 1; }
      if (start.ok) break;
      if (start.body.error !== "names_taken") { say(`Setup stopped: ${why(start)}`); return 1; }
      say(`Another agent already uses the name ${name}.${base === CLOUD ? " Is that your own agent, now on this computer? Then don't set it up again: in the dashboard, open Agents, press New key beside it, and put the VERNOT_KEY line in .env here." : ""} For a different agent, try adding your company, for example yourcompany.${name}`);
      if (!ask) say(`Ask the person for a name, then run: ${again("<name>")}`);
    } else if (!mode) say(NAME_RULE);
    else if (!isRegistered(home, mode, name)) say(`A setup of ${name} did not finish on this machine. Run the command your coding agent gave you again, or use another name.`);
    // Run again in a project that already signs as this agent, or for an agent named on purpose: only the change is left.
    else if (o.add && (given || keyInProject(cwd) === keyIdHere(home, mode, name))) return add(`${mode}/${name}`, api, false, o);
    else say(`An agent called ${name} is already set up on this machine. If this project is that agent: ${NPX} add --agent ${side(mode)}/${name}. To test it: ${NPX} receipt --agent ${side(mode)}/${name}. ${mode === "sandbox" ? `To take it live, under the same name: ${NPX} live --agent ${name}. The test agent can stay, and the helper file changes over to the live one` : `For another agent, use another name: ${NPX} setup${o.add ? " --add" : ""} --name <name>`}`);
    if (given || !ask || tries >= 4) return 1;
    name = undefined;
  }

  return settle(start, name, key_id!);
}
