// SPDX-License-Identifier: Apache-2.0
/**
 * `host`: puts an agent's two secrets where the agent runs. They go straight from their files into the host's own command
 * line tool, through its standard input: never printed, and never in an argument, which other programs can read. This is
 * the one command that sends a signing key off this machine, so it asks in a terminal and stores nothing without one, which
 * is where a coding agent usually runs it.
 */
import { closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { noTool, start } from "./tool.js";
import { NPX, side } from "./wire.js";

export type Send = (cmd: string, args: string[], input: string, cwd: string) => { status: number | null; missing: boolean; out: string };
/** On Windows a shell starts a .cmd file, and says so in words when what it needs is not there. */
export const notThere = (e: Error | undefined, err: string) => (e as NodeJS.ErrnoException | undefined)?.code === "ENOENT" || /is not recognized as an internal or external command/.test(err);
const send: Send = (cmd, args, input, cwd) => {
  const r = start(cmd, args, { cwd, input, timeout: 120_000, getsKey: true });
  return { status: r.status, missing: notThere(r.error, `${r.stderr ?? ""}`), out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
const KEY = "VERNOT_AGENT_KEY", API = "VERNOT_AGENT_API_KEY";
interface Host { name: string; tool: string; get: string; /** The words for the tool, what it reads, and the secrets that stores. */ steps(key: string, api: string, at: string): Array<[string[], string, string]>; /** Where it goes: as the person reads it, and as the tool takes it. */ where(cwd: string): Place | null; undo(secret: string, at: string): string; after: string }
export interface Place { say: string; at: string }
const read = (f: string) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const plain = (s: string) => s.replace(/[^\w.:/@-]+/g, "").slice(0, 200);
const HOSTS: Record<string, Host> = {
  github: {
    name: "GitHub Actions", tool: "gh", get: "https://cli.github.com, then: gh auth login",
    // Named, with its server, because gh also listens to GH_REPO and GH_HOST.
    steps: (key, api, at) => [[["secret", "set", KEY, "--repo", at], key, KEY], [["secret", "set", API, "--repo", at], api, API]],
    undo: (s, at) => `gh secret delete ${s} --repo ${at}`,
    where: (cwd) => { const r = start("gh", ["repo", "view", "--json", "url", "--jq", ".url"], { cwd, timeout: 30_000, getsKey: true }), at = /^https:\/\/([\w.-]+\/[\w.-]+\/[\w.-]+)$/.exec((r.stdout ?? "").trim())?.[1]; return r.status === 0 && at ? { say: `the repository ${at.replace(/^github\.com\//, "")}`, at } : null; },
    after: `A workflow reads a secret only when it names it. Under env: in the step that runs the agent, add:\n  ${KEY}: \${{ secrets.${KEY} }}\n  ${API}: \${{ secrets.${API} }}`,
  },
  vercel: {
    name: "Vercel", tool: "vercel", get: "npm install -g vercel, then: vercel login, and vercel link in this folder",
    steps: (key, api) => ([[KEY, key], [API, api]] as const).map(([n, v]) => [["env", "add", n, "production", "--sensitive", "--force"], v, n]),
    undo: (s) => `vercel env rm ${s} production`,
    where: (cwd) => { try { const p = JSON.parse(read(join(cwd, ".vercel", "project.json"))); return { say: `production of the project ${plain(String(p.projectName ?? p.projectId))}`, at: "" }; } catch { return null; } },
    after: "They are there from the next production deployment on.",
  },
  fly: {
    name: "Fly.io", tool: "fly", get: "https://fly.io/docs/flyctl/install, then: fly auth login, in the folder with fly.toml",
    steps: (key, api, at) => [[["secrets", "import", "--stage", "--app", at], `${KEY}=${key}\n${API}=${api}\n`, `${KEY} and ${API}`]],
    undo: () => "",
    where: (cwd) => { const app = /^app\s*=\s*["']([\w-]+)["']/m.exec(read(join(cwd, "fly.toml")))?.[1]; return app ? { say: `the app ${app}`, at: app } : null; },
    after: "They are there from the next deploy on: fly deploy",
  },
};
export const HOST_NAMES = [...Object.keys(HOSTS), "file"];
const FILE = "vernot.env";

export interface HostInput { name: string; mode: string; keyFile: string; apiKey: string; /** Where the API key was found, said in the question. */ apiFrom?: string; cwd: string }
export interface HostIo { say: (line: string) => void; ask: ((question: string) => Promise<string>) | null; send?: Send; whereIs?: (cwd: string) => Place | string | null }

/** The key file on one line, as every host keeps it. */
function oneLine(file: string): string {
  try { const { vernot_identity, alg, seed, key_id } = JSON.parse(readFileSync(file, "utf8")); if (typeof seed === "string") return JSON.stringify({ vernot_identity, alg, seed, ...(key_id ? { key_id } : {}) }); } catch { /* said below, without the file's text */ }
  throw new Error(`${JSON.stringify(file)} is not a VERNOT key file`);
}

export async function host(to: string, i: HostInput, io: HostIo): Promise<number> {
  const { say } = io, who = `${i.name} (${side(i.mode)})`, again = `${NPX} host ${to} --agent ${side(i.mode)}/${i.name}`;
  const yes = async (q: string) => /^\s*y(es)?\s*$/i.test(await io.ask!(q));
  if (!io.ask) { say(`This stores ${who}'s signing key somewhere else than this machine, so a person does it. Ask them to run this in their own terminal, in this folder: ${again}`); return 1; }
  const key = oneLine(i.keyFile);
  if (to === "file") {
    const file = join(i.cwd, FILE), git = (...a: string[]) => start("git", a, { cwd: i.cwd, stdio: "ignore" }).status;
    if (existsSync(file)) { say(`${FILE} is already here. Delete it first to write a new one.`); return 1; }
    if (git("rev-parse", "--is-inside-work-tree") === 0 && git("check-ignore", "-q", FILE) !== 0) { say(`Git would pick up ${FILE}, and with it the keys. Add a line ${FILE} to .gitignore, then run this again.`); return 1; }
    if (existsSync(join(i.cwd, "Dockerfile")) && !/^\s*(\*\*\/|\/)?(vernot|\*)\.env\s*$/m.test(read(join(i.cwd, ".dockerignore")))) { say(`A Docker build here could copy ${FILE} into the image, and with it the keys. Add a line ${FILE} to .dockerignore, then run this again.`); return 1; }
    if (!(await yes(`Write the signing key of ${who} and the API key from ${i.apiFrom ?? "this machine"} to ${FILE} in this folder? Whoever reads that file can sign as this agent. (y/N) `))) { say("Nothing was written."); return 1; }
    const fd = openSync(file, "wx", 0o600);
    try { writeFileSync(fd, `${KEY}=${key}\n${API}=${i.apiKey}\n`); } catch (x) { rmSync(file, { force: true }); throw x; } finally { closeSync(fd); }
    say(`Written: ${FILE}. For Docker: docker run --env-file ${FILE} ... Delete it when the secrets are where the agent runs.`);
    return 0;
  }
  const h = Object.hasOwn(HOSTS, to) ? HOSTS[to] : null;
  if (!h) { say(`Hosts this command knows: ${HOST_NAMES.join(", ")}. For another one, store the contents of the key file as the secret ${KEY} and an API key as ${API}.`); return 2; }
  const none = io.send ? null : noTool(h.tool, i.cwd);
  if (none) { say(`${none} Needed first: ${h.get}. Then run this again.`); return 1; }
  const at = (io.whereIs ?? h.where)(i.cwd), place = typeof at === "string" ? { say: at, at } : at;
  if (!place) { say(`This folder is not connected to ${h.name} yet. Needed first: ${h.get}. Then run this again.`); return 1; }
  if (!(await yes(`Store the signing key of ${who} and the API key from ${i.apiFrom ?? "this machine"} as secrets on ${h.name}, for ${place.say}? They take the place of any agent keys already stored there. People who can change what runs there can use them. (y/N) `))) { say("Nothing was stored."); return 1; }
  const stored: string[] = [];
  const left = () => { if (stored.length) say(`Already stored there: ${stored.join(", ")}. Run this again to finish, or take it off with: ${stored.map((s) => h.undo(s, place.at)).join(" and ")}`); };
  for (const [args, input, secret] of h.steps(key, i.apiKey, place.at)) {
    const r = (io.send ?? send)(h.tool, args, input, i.cwd);
    if (r.missing) { say(`The ${h.tool} command is not on this machine. Needed first: ${h.get}. Then run this again.`); left(); return 1; }
    if (r.status !== 0) {
      // The tool's own words, unless they repeat a secret.
      const seed = JSON.parse(key).seed as string, told = [seed, i.apiKey, key].some((s) => r.out.includes(s)) ? "(its answer is not shown, because it repeats a key)" : r.out.replace(/[^\P{C}\n]+/gu, " ").trim().slice(-400);
      say(`${h.tool} ${args.join(" ")} did not work: ${told}`);
      left();
      return 1;
    }
    stored.push(secret);
  }
  say(`Stored on ${h.name}, for ${place.say}: ${KEY} and ${API}. ${h.after}`);
  say(`After the agent has run there, check that its receipts arrive: ${NPX} check --agent ${side(i.mode)}/${i.name}`);
  return 0;
}
