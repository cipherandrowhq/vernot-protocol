// SPDX-License-Identifier: Apache-2.0
/**
 * `update`: gets the newest VERNOT packages for the project in this folder, with the tool that project uses. `check`
 * says when they are out of date. The newest version comes from npm and PyPI, which are told nothing but the name.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { newest, runIn, type RunIn } from "./add.js";
import { depsOf, foldersIn, installOf, where, type Found } from "./wire.js";

export interface UpdateIo { cwd?: string; fetch?: typeof fetch; run?: RunIn; say?: (line: string) => void; env?: NodeJS.ProcessEnv }
const COMMAND = "npx -y @vernotprotocol/mcp@latest update";
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const older = (a: string, b: string) => { const x = a.split(".").map(Number), y = b.split(".").map(Number), i = x.findIndex((n, j) => n !== y[j]); return i >= 0 && x[i] < y[i]; };

async function newestOf(name: string, f: typeof fetch): Promise<string | null> {
  const npm = name.startsWith("@");
  try {
    const r = await f(npm ? `https://registry.npmjs.org/${name}/latest` : `https://pypi.org/pypi/${name}/json`, { signal: AbortSignal.timeout(4000) });
    const b = (await r.json()) as { version?: unknown; info?: { version?: unknown } }, v = String(npm ? b.version : b.info?.version);
    return r.ok && VERSION.test(v) ? v : null;
  } catch { return null; }
}
/** The version that is installed: what the agent runs, whatever range the project asks for. */
function installed(name: string, lang: Found["lang"], cwd: string, dir: string, env: NodeJS.ProcessEnv): string | null {
  const from = join(cwd, dir), ok = (v: unknown) => (typeof v === "string" && VERSION.test(v) ? v : null);
  if (lang === "ts") {
    // As Node looks for it: from the folder up. A workspace keeps it above.
    for (let at = from; ; at = dirname(at)) {
      try { return ok((JSON.parse(readFileSync(join(at, "node_modules", name, "package.json"), "utf8")) as { version?: unknown }).version); } catch { /* one up */ }
      if (dirname(at) === at) return null;
    }
  }
  for (const venv of [...[from, cwd].flatMap((d) => [join(d, ".venv"), join(d, "venv")]), ...(env.VIRTUAL_ENV ? [env.VIRTUAL_ENV] : [])]) {
    let libs: string[] = [join(venv, "Lib", "site-packages")];
    try { libs = [...libs, ...readdirSync(join(venv, "lib")).map((p) => join(venv, "lib", p, "site-packages"))]; } catch { /* Windows, or no such folder */ }
    for (const l of libs) try { const m = readdirSync(l).map((x) => /^vernot-(.+)\.dist-info$/.exec(x)?.[1]).find(Boolean); if (m) return ok(m); } catch { /* none here */ }
  }
  return null;
}

interface Has { f: Found; name: string; now: string | null }
function packages(cwd: string, env: NodeJS.ProcessEnv): Has[] {
  return foldersIn(cwd).flatMap((dir) => {
    const deps = depsOf(join(cwd, dir));
    return (["ts", "py"] as const).flatMap((lang) => [...new Set(deps[lang] ?? [])].filter((n) => (lang === "ts" ? /^@vernotprotocol\/[a-z0-9-]+$/ : /^vernot$/).test(n))
      .map((name) => ({ f: { lang, kit: null, dir }, name, now: installed(name, lang, cwd, dir, env) })));
  }).slice(0, 40);
}
const newestAll = async (all: Has[], f: typeof fetch) => new Map(await Promise.all([...new Set(all.map((x) => x.name))].map(async (n) => [n, await newestOf(n, f)] as const)));

/** A line for each VERNOT package here that is out of date. Says nothing when npm or PyPI does not answer. */
export async function oldPackages(cwd: string, f: typeof fetch = fetch, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const all = packages(cwd, env).filter((x) => x.now), top = await newestAll(all, f);
  return all.flatMap((x) => { const v = top.get(x.name); return v && older(x.now!, v) ? [`${x.name}${where(x.f)} is ${x.now}, and ${v} is out. To update it: ${COMMAND}`] : []; });
}

/** Exit code 0 when nothing here is out of date any more. */
export async function update(o: UpdateIo = {}): Promise<number> {
  const cwd = o.cwd ?? process.cwd(), env = o.env ?? process.env, say = o.say ?? console.log, run = o.run ?? runIn, all = packages(cwd, env);
  if (!all.length) { say(`No VERNOT package in this folder's project. Go to the folder of your agent project and run: ${COMMAND}\nFor a gateway: node gateway.mjs update, in its folder.`); return 1; }
  const top = await newestAll(all, o.fetch ?? fetch);
  let bad = false, moved = false;
  for (const x of all) {
    const v = top.get(x.name) ?? null, at = where(x.f);
    if (!v) { bad = true; say(`${x.name}${at}: could not see which version is the newest. Check the connection and run this again.`); continue; }
    if (x.now && !older(x.now, v)) { say(`${x.name}${at} is ${x.now}, the newest.`); continue; }
    const { cmd } = installOf(x.f, cwd), get = newest(cmd ? (x.f.lang === "ts" ? cmd.replace(/\S+$/, x.name) : cmd) : null);
    // Only the person knows which Python it is.
    if (!cmd) { bad = true; say(`${x.name}${at}${x.now ? ` is ${x.now}, and` : ":"} ${v} is out. Run this in your agent's own environment: ${get}${pinned(join(cwd, x.f.dir))}`); continue; }
    say(`Updating ${x.name}${at}${x.now ? ` from ${x.now}` : ""} to ${v}: ${get}`);
    const [prog, ...args] = get.split(" "), ran = run(prog, args, join(cwd, x.f.dir)), now = installed(x.name, x.f.lang, cwd, x.f.dir, env);
    if (!ran || (now && older(now, v))) { bad = true; say(`${x.name}${at} is not updated${now ? `: it is still ${now}` : ""}. ${ran ? "The project may ask for an older version. Change that in its settings, then run this again." : "Run the command above yourself and see what it says."}`); continue; }
    moved = true; say(now ? `${x.name}${at} is ${now} now.` : `${x.name}${at}: ${get.split(" ")[0]} reports no problem, but which version it uses can't be seen from here. See that it is ${v}.`);
  }
  if (moved) say("Your own code stays as it is. Test it, commit the change, and deploy the agent again where it runs.");
  return bad ? 1 : 0;
}
const pinned = (dir: string) => { try { return existsSync(join(dir, "requirements.txt")) && /^[ \t]*vernot\b.*[=~<]/im.test(readFileSync(join(dir, "requirements.txt"), "utf8")) ? "\nThen change its version in requirements.txt too." : ""; } catch { return ""; } };
