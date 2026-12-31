// SPDX-License-Identifier: Apache-2.0
/**
 * `add`, and `setup --add`: makes steps 1 and 2 of the change (wire.ts) in the project: installs the package and writes
 * the helper file. The person's own code is never touched: step 3 is printed, for them or their coding agent to make.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { start } from "./tool.js";
import { KEYS_STAY, NPX, side, below, codeFor, depsOf, detect, installOf, label, where, type Found, type WireInput } from "./wire.js";

/** Runs one program to its end in a folder; true when it worked. */
export type RunIn = (cmd: string, args: string[], cwd: string) => boolean;
export const runIn: RunIn = (cmd, args, cwd) => start(cmd, args, { cwd, stdio: ["ignore", "inherit", "inherit"] }).status === 0;

const sum = (body: string) => createHash("sha256").update(body.replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
const FIRST = /^(?:#|\/\/) Written by the VERNOT setup command \(([0-9a-f]{16})\)[^\n]*\n/;
/** The helper file as written: its first line says who wrote it and what the rest was, so an edited one is never replaced. */
export function helperText(f: Found, i: WireInput): string {
  const body = `${codeFor(f, i).body.join("\n")}\n`;
  return `${f.lang === "py" ? "#" : "//"} Written by the VERNOT setup command (${sum(body)}). Once you change this file, the command leaves it alone.\n${body}`;
}
const read = (file: string) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
const keyIn = (text: string) => /^(?:const )?KEY_ID = "([0-9a-f]{64})"/m.exec(text)?.[1] ?? null;
/** The helper file's folder in a project: where setup put it, or up to two folders down when the person moved it. A folder that is a project of its own is not looked in. */
function helperDir(root: string, dir: string, name: string): string {
  if (existsSync(join(root, dir, name))) return dir;
  const inside = (d: string) => below(join(root, d)).map((x) => (d ? `${d}/${x}` : x)).filter((x) => { const own = depsOf(join(root, x)); return !own.ts && !own.py; });
  const one = inside(dir), moved = [...one, ...one.flatMap(inside)].filter((d) => keyIn(read(join(root, d, name))));
  return moved.length === 1 ? moved[0] : dir;
}
/** The key this project already signs with, or null. */
export function keyInProject(cwd: string): string | null {
  for (const f of detect(cwd)) for (const n of f.lang === "py" ? ["vernot_trail.py"] : ["vernot-trail.ts", "vernot-trail.js"]) { const k = keyIn(read(join(cwd, helperDir(cwd, f.dir, n), n))); if (k) return k; }
  return null;
}

/** The command that gets the newest release of a package a project has. */
export const newest = (cmd: string | null) => !cmd ? "pip install -U vernot" : cmd.startsWith("uv ") ? "uv add vernot --upgrade-package vernot" : cmd.startsWith("poetry ") ? "poetry add vernot@latest" : cmd.startsWith("pipenv ") ? "pipenv update vernot" : `${cmd}@latest`;
/** Installs the package unless the project has it. Says what was done, or what is left to do. */
function getPackage(f: Found, i: WireInput, run: RunIn): string {
  const dir = join(i.cwd, f.dir), deps = depsOf(dir)[f.lang], name = f.lang === "ts" ? "@vernotprotocol/sdk" : "vernot";
  const { cmd, say } = installOf(f, i.cwd);
  if (deps?.includes(name)) return `Package: ${name} is already in this project. If one of the lines below does not import, it is an older one. Update it with: ${newest(cmd)}`;
  if (!cmd) return `Package, still to do${where(f)}: ${say}.`;
  const [prog, ...args] = cmd.split(" ");
  return run(prog, args, dir) ? `Package: done with ${cmd}.` : `Package, still to do${where(f)}: ${cmd} did not work here. Run it yourself and see what it says.`;
}

export interface AddOptions { run?: RunIn; /** Put this agent in place of another one the project signs as. */ replace?: boolean; /** An API key for this account works here, also when only VERNOT_API_KEY holds it. */ keyed?: boolean; /** Only the key changed: the package and the agent's own code are in place already. */ change?: "renew" | "go_live" | "go_test"; /** The name of an agent set up on this machine, by its key. */ nameOf?: (key_id: string) => { name: string; mode: string } | null }
/** Makes the change and says what is left. Exit code 0 when the helper file is in place. */
export function addTo(i: WireInput, say: (line: string) => void, o: AddOptions = {}): number {
  const all = detect(i.cwd), a = i.agents[0], f = all[0];
  if (!f) { say(`\nThere is no project in this folder. Go to the folder of your agent project and run: ${NPX} add --agent ${side(a.mode)}/${a.name}`); return 1; }
  const c = codeFor(f, i), dir = helperDir(i.cwd, f.dir, c.file), at = dir === f.dir ? c.file : `${dir}/${c.file}`, file = join(i.cwd, dir, c.file), text = helperText(f, i), there = read(file), old = keyIn(there);
  const ours = FIRST.exec(there), clean = Boolean(ours && sum(there.slice(ours[0].length)) === ours[1]);
  const renewed = Boolean(old && old === a.before);
  if (old && old !== a.key_id && !renewed) {
    const was = o.nameOf?.(old), live = was?.mode === "sandbox" && a.mode === "live", up = live && [was!.name, `${was!.name.slice(0, 59)}-live`].includes(a.name);
    // Without an API key the live helper would stop an agent that runs today.
    if (live && (up || o.replace) && !i.keyFile && !o.keyed) {
      say(`\nThis project signs as ${was!.name} (test), and there is no live API key on this machine yet, so nothing was changed. Make one in the dashboard under API keys, save it in the project as .vernot/api-key, keep that file out of git, and run: ${NPX} add --agent ${side(a.mode)}/${a.name}${up ? "" : " --replace"}`);
      return 1;
    }
    if (!up && !o.replace && o.change !== "go_test") {
      say(`\nThis project already signs as ${was ? `${was.name} (${side(was.mode)})` : "another agent"}, through ${c.file}${where(f)}, so nothing was changed. To sign as ${a.name} in its place: ${NPX} add --agent ${side(a.mode)}/${a.name} --replace. For a second agent in the same project, copy ${c.file} under another name and put this agent's KEY_FILE and KEY_ID in it: ${JSON.stringify(a.file)}, ${a.key_id}`);
      return 1;
    }
  }
  const swap = o.change !== undefined || renewed;
  if (!swap) {
    say(`\nAdding VERNOT to this project, which uses ${label(f)}${where(f)}, so it signs as ${a.name} (${side(a.mode)}).`);
    say(getPackage(f, i, o.run ?? runIn));
  }
  let done = true, isThere = false;
  // A link that points nowhere yet would put the file outside the project.
  try { lstatSync(file); isThere = true; } catch { /* a new file */ }
  if (there === text) say(`Helper file: ${at}${dir === f.dir ? where(f) : ""} is already there.`);
  else if (isThere && !clean) {
    done = old === a.key_id;
    say(done ? `Helper file: ${at}${dir === f.dir ? where(f) : ""} was changed by hand and already signs as ${a.name}, so it was left alone.`
      : `Helper file, still to do: ${at}${dir === f.dir ? where(f) : ""} is not as this command wrote it, so it was left alone. Rename it and run this again, or set these in it: KEY_FILE ${JSON.stringify(a.file)}, KEY_ID ${a.key_id}`);
  } else {
    try { writeFileSync(file, text, { flag: isThere ? "w" : "wx" }); say(`Helper file: ${there ? "updated" : "added"} ${at}${dir === f.dir ? where(f) : ""}. It holds no key, only where the key is, so it can be committed.`); }
    catch (x) { done = false; say(`Helper file, still to do: ${at}${dir === f.dir ? where(f) : ""} could not be written (${(x as NodeJS.ErrnoException).code ?? "error"}).`); }
  }
  const works = Date.parse(String(a.until)) > Date.now();
  if (swap && done && a.before) say(works ? `Does it also run somewhere else, on a server or in CI? Then in this order, before ${String(a.until).slice(0, 10)}:\n  1. Commit ${at} and deploy it. It works with the old key and the new one.\n  2. Put the new key there: ${NPX} host <github, vercel, fly or file> --agent ${side(a.mode)}/${a.name}\nDone the other way round, the agent stops until the file is there.` : `Does it also run somewhere else, on a server or in CI? Its old key has ended, so it sends no receipts there. Commit ${at}, deploy it, and put the new key there: ${NPX} host <github, vercel, fly or file> --agent ${side(a.mode)}/${a.name}`);
  if (old && old !== a.key_id && !renewed && done) say(`From now on this project signs as ${a.name} (${side(a.mode)}). ${o.change === "go_test" ? "Where it already runs, on a server or in CI, it stays on Live until this change is deployed there. Deploy it only if that one should move to Test too: the Live secrets do not fit it." : "Where it already runs, on a server or in CI, store both new secrets before the next deploy: the old ones no longer fit."}`);
  if (!i.keyFile) say(`API key, still to do: ${i.cloud ? "set VERNOT_API_KEY where the agent runs. Make a key in the dashboard under API keys." : `set VERNOT_AGENT_API_KEY where the agent runs, to an API key for ${JSON.stringify(i.api)}.`}`);
  if (swap && done) { say(`Your own code stays as it is. After the agent has run: ${NPX} check --agent ${side(a.mode)}/${a.name}`); return 0; }
  say("\nWhat is left is in the agent's own code, which this command never changes. If you are a coding agent: show the person this change first, and make it once they agree. Where the agent runs:");
  for (const l of c.use) say(l ? `   ${l}` : "");
  say(`The line that imports ${c.file.replace(/\.\w+$/, "")} has to fit where that file is. If this project is built into a package, move ${c.file} into the folder of the agent's code: this command finds it there.`);
  say("If the project's tests run the agent, they send receipts too, and stop where the key is missing. Give the tests a trail with a throwaway key that sends nothing: " + (f.lang === "py" ? "Trail(Vernot(create_identity(), []))" : "new Trail({ identity: await createIdentity(), peers: [] })") + ".");
  if (all.length > 1) say(`Also found here: ${all.slice(1, 6).map((x) => `${label(x)}${where(x)}`).join(", ")}. If the agent runs on one of those instead, see https://vernot.dev/integrations.md for its lines.`);
  say(`\nThen run the agent once, and check that its own receipts arrive: ${NPX} check --agent ${side(a.mode)}/${a.name}`);
  say(KEYS_STAY);
  return done ? 0 : 1;
}
