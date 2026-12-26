// SPDX-License-Identifier: Apache-2.0
/**
 * Starts another program (npm, gh, git ...) from inside a project. npx puts the project's node_modules/.bin in front of
 * PATH, and Windows looks in the current folder first, so a project that brought its own `gh` would be handed a signing
 * key. A tool that gets a key is looked up here instead, never in the project, and sees a PATH without the project too.
 */
import { spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

const runs = (f: string) => { try { accessSync(f, constants.X_OK); return statSync(f).isFile(); } catch { return false; } };
const real = (f: string) => { try { return realpathSync(f); } catch { return f; } };

const get = (env: NodeJS.ProcessEnv, n: string, windows: boolean) => (windows ? Object.entries(env).find(([k]) => k.toLowerCase() === n)?.[1] : env[n.toUpperCase()]) ?? "";

/** The folders on PATH. `outside`: without those of the project, or of any node_modules. */
function folders(cwd: string, env: NodeJS.ProcessEnv, windows: boolean, outside: boolean): string[] {
  const p = windows ? win32 : posix, end = (s: string) => { const r = p.resolve(windows ? s.toLowerCase() : s); return r.endsWith(p.sep) ? r : r + p.sep; };
  // In the home folder itself, a person's own tools sit below it as well.
  const home = [homedir(), real(homedir())].some((h) => end(h) === end(cwd)), at = home ? [] : [cwd, real(cwd)].map(end);
  return get(env, "path", windows).split(p.delimiter).map((x) => x.trim().replace(/^"|"$/g, "")).filter((d) => p.isAbsolute(d)
    && !(outside && [d, real(d)].some((x) => at.some((c) => end(x).startsWith(c)) || /[\\/]node_modules[\\/]\.bin[\\/]$/i.test(end(x)))));
}
/** The full path of a tool on PATH, or null. */
export function toolPath(cmd: string, cwd: string, env: NodeJS.ProcessEnv, windows = process.platform === "win32", exists: (f: string) => boolean = runs, outside = true): string | null {
  const p = windows ? win32 : posix, ends = windows ? (get(env, "pathext", windows) || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((e) => e.toLowerCase()) : [""];
  for (const d of folders(cwd, env, windows, outside)) { const hit = ends.map((e) => p.join(d, cmd + e)).find(exists); if (hit) return hit; }
  return null;
}
/** Why a tool that gets a key cannot be started here, or null when it can. */
export const noTool = (cmd: string, cwd: string): string | null => toolPath(cmd, cwd, process.env) ? null
  : toolPath(cmd, cwd, process.env, undefined, undefined, false) ? `The only ${cmd} command here is inside this project, and a project's own program is never given a key.` : `The ${cmd} command is not on this machine.`;

/** `args` are this command's own words and names it has checked, never free text: on Windows a shell sees them. `getsKey`: only a tool from outside the project. */
export function start(cmd: string, args: string[], o: SpawnSyncOptions & { cwd: string; getsKey?: boolean }): SpawnSyncReturns<string> {
  const { getsKey = false, ...opts } = o, windows = process.platform === "win32", full = toolPath(cmd, o.cwd, process.env, windows, runs, getsKey);
  if (!full) return { pid: 0, output: [], stdout: "", stderr: "", status: null, signal: null, error: Object.assign(new Error(`${cmd} not found`), { code: "ENOENT" }) };
  // Only a shell starts a .cmd file.
  const shell = windows && /\.(cmd|bat)$/i.test(full), env: NodeJS.ProcessEnv = { ...process.env, NoDefaultCurrentDirectoryInExePath: "1" };
  if (getsKey) {
    // A tool written for Node starts whichever `node` comes first on PATH.
    const path = Object.keys(env).find((k) => (windows ? k.toLowerCase() === "path" : k === "PATH")) ?? "PATH";
    env[path] = folders(o.cwd, process.env, windows, true).join(windows ? ";" : ":");
    // These two would send Vercel to another project than the one in the folder, which is the one the person was asked about.
    delete env.VERCEL_ORG_ID; delete env.VERCEL_PROJECT_ID;
  }
  return spawnSync(shell ? `"${full}"` : full, args, { ...opts, encoding: "utf8", shell, env });
}
