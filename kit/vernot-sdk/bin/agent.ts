// SPDX-License-Identifier: Apache-2.0
/**
 * The agents that `npx @vernotprotocol/mcp setup` registered on this computer, so `vernot stamp` can sign as one of them.
 * Same folders as kit/vernot-mcp/src/cli/setup.ts. Python: vernot/_setup_agents.py.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadOrCreateIdentity } from "../../../src/vernot/identityFile";
import type { VernotIdentity } from "../../../src/vernot/sdk";
import { savedKeyMayGo, userConfigDir } from "./link";

type Env = Record<string, string | undefined>;
const CLOUD = "https://api.vernot.dev";
export interface SetupAgent { name: string; keyId: string; owner: string; live: boolean; file: string }

export const homeDir = (env: Env) => env.VERNOT_HOME || join(homedir(), ".vernot");
const baseOf = (env: Env) => new URL(env.VERNOT_API_URL || CLOUD).href.replace(/\/+$/, "");
/** Keys belong to the server they were made for: any other address has folders of its own. */
const placeFor = (env: Env, root: string) => { const b = baseOf(env); return b === CLOUD ? root : join(root, "other-servers", createHash("sha256").update(b).digest("hex").slice(0, 16)); };
export const label = (a: SetupAgent) => `${a.live ? "live" : "test"}/${a.name}`;

/** Every agent set up here for this server, each with the key it has now. */
export function setupAgents(env: Env): SetupAgent[] {
  let root: string;
  try { root = placeFor(env, homeDir(env)); } catch { return []; }
  const all = ["sandbox", "live"].flatMap((mode) => {
    const dir = join(root, "agents", mode);
    let names: string[] = [];
    try { names = readdirSync(dir).filter((f) => f.endsWith(".registered")).sort(); } catch { /* none on this side */ }
    return names.flatMap((f) => {
      try {
        const m = JSON.parse(readFileSync(join(dir, f), "utf8")) as Record<string, unknown>;
        if (!/^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/.test(String(m.agent_id)) || !/^[0-9a-f]{64}$/.test(String(m.key_id))) return [];
        return [{ name: String(m.agent_id), keyId: String(m.key_id), owner: String(m.owner), live: mode === "live", file: join(dir, f.replace(/\.registered$/, ".json")), before: m.before }];
      } catch { return []; }
    });
  });
  return all.filter((a) => !all.some((b) => b.before === a.keyId)).map(({ before: _, ...a }) => a);
}

/** The one agent meant: by name, or the only one there is. Otherwise the reason, which is never a guess. */
export function pickAgent(agents: SetupAgent[], name: string | undefined, key: string | undefined): SetupAgent | string {
  const named = name === undefined ? agents : agents.filter((a) => a.name === name || label(a) === name.replace(/^sandbox\//, "test/"));
  if (!named.length) return `no agent called ${name} was set up on this computer.${agents.length ? ` Set up here: ${list(agents)}` : " To set one up: npx @vernotprotocol/mcp setup"}`;
  // An API key given in the environment belongs to one side, and so does every agent.
  const side = key?.startsWith("vn_test_") ? false : key?.startsWith("vn_live_") ? true : null;
  const fit = side === null ? named : named.filter((a) => a.live === side);
  if (!fit.length) return `VERNOT_API_KEY is a ${side ? "Live" : "Test"} key, and ${named.length === 1 ? `${label(named[0])} is` : "these agents are"} on ${side ? "Test" : "Live"}. Use a key of the same side`;
  return fit.length === 1 ? fit[0] : `more than one agent is set up here, so nothing was sent. Add --agent and one of these: ${list(fit)}`;
}
const list = (l: SetupAgent[]) => l.slice(0, 20).map(label).join(", ");

/** The agent's own key. A missing file is never made anew: nobody registered that key. */
export async function agentIdentity(a: SetupAgent): Promise<VernotIdentity> {
  if (!existsSync(a.file) || statSync(a.file).size === 0) throw new Error(`the key file of ${label(a)} is gone (${a.file}). Put it back, or set up a new agent`);
  const id = await loadOrCreateIdentity(a.file);
  if (id.keyId !== a.keyId) throw new Error(`${a.file} does not hold the key registered for ${label(a)}`);
  return id;
}

/** A saved API key of the agent's own account and side. The server says whose a key is, so a stamp never lands on another account. */
export async function agentApiKey(a: SetupAgent, env: Env, cwd: string, get: typeof fetch): Promise<{ key: string; file: string } | null> {
  const base = baseOf(env), dir = placeFor(env, userConfigDir(env)), kind = a.live ? "vn_live_" : "vn_test_";
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => /^api-key(-[\w-]+)?$/.test(f)).sort((x, y) => Number(y.endsWith(`-${a.owner}`)) - Number(x.endsWith(`-${a.owner}`))).map((f) => join(dir, f)); } catch { /* no folder yet */ }
  if (savedKeyMayGo(env) && base === CLOUD) files.push(join(cwd, ".vernot", "api-key"));
  for (const file of files) {
    let key = "";
    try { key = readFileSync(file, "utf8").trim(); } catch { continue; }
    if (!key.startsWith(kind) || !/^[\w-]+$/.test(key)) continue;
    const r = await get(`${base}/v1/account/usage`, { headers: { "X-API-Key": key }, redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (r.ok && ((await r.json().catch(() => null)) as { company_id?: unknown } | null)?.company_id === a.owner) return { key, file };
  }
  return null;
}
