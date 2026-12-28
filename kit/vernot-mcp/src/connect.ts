// SPDX-License-Identifier: Apache-2.0
/**
 * Connects this computer to VERNOT Cloud from inside a chat: the same browser sign in as `npx create-vernot-app --cloud`.
 * The first call returns a link and a code. The person signs in, compares the code and approves. A later call picks up the
 * API key and saves it in the user's config folder (mode 0600). The key and the device code are never returned.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { accountUsage, apiUrl, savedKeyMayGo, userConfigDir, type CloudDeps, type CloudResult } from "./cloud.js";

export interface ConnectDeps extends CloudDeps { now?: () => number; sleep?: (ms: number) => Promise<void> }
interface Waiting { device: string; code: string; link: string; until: number; everyMs: number; pollAt: number }

/** How long one call waits for the approval. Well under the 60 seconds after which clients give up on a tool. */
const WAIT_MS = 20_000;
const KEY = /^vn_(live|test)_[A-Za-z0-9_-]{43}$/;
const CODE = /^[A-Z]{4}-[A-Z]{4}$/;
const no = (status: number, error: string, message: string): CloudResult => ({ ok: false, status, body: { error, message } });

/** Writes beside the file and renames, so a stopped write never leaves half a key and a link is replaced, not followed. */
function save(dir: string, text: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.api-key-${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    if (text) renameSync(tmp, join(dir, "api-key"));
  } finally { rmSync(tmp, { force: true }); }
}

/** One sign in at a time. `onConnected` runs once this computer has a key that works. */
export function connector(onConnected: () => void, d: ConnectDeps = {}) {
  const env = d.env ?? process.env, now = d.now ?? Date.now, sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let waiting: Waiting | null = null, running: Promise<CloudResult> | null = null;

  const portal = async (route: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> } | null> => {
    try {
      const r = await (d.fetch ?? fetch)(`${apiUrl(env)}/api/vernot/portal/${route}`, { method: "POST", redirect: "error", headers: { "Content-Type": "application/json", "X-Vernot-Portal": "1", "User-Agent": "vernot-mcp" }, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
    } catch { return null; }
  };
  const connected = (extra: Record<string, unknown>): CloudResult => {
    onConnected();
    return { ok: true, status: 200, body: { connected: true, ...extra, next: "The VERNOT Cloud tools are on: vernot_list_agents, vernot_held_calls, vernot_limits, vernot_stop_agent and more. If you do not see them, ask the person to restart this app or reconnect the VERNOT server." } };
  };
  const show = (w: Waiting): CloudResult => ({ ok: true, status: 202, body: {
    connected: false, waiting_for: "the person", link: w.link, code: w.code, minutes_left: Math.max(1, Math.ceil((w.until - now()) / 60_000)),
    next: "Show the person the link and the code. They open it, sign in to VERNOT Cloud or sign up free, check that the page shows the same code and press Approve. Only an owner or admin of the account can. When they say it is done, call vernot_cloud_connect again. Never open the link or approve it yourself.",
  } });

  async function pickUp(w: Waiting): Promise<CloudResult> {
    for (const end = now() + WAIT_MS; now() < w.until;) {
      const pause = w.pollAt - now();
      if (now() + Math.max(0, pause) > end) return show(w);
      if (pause > 0) await sleep(pause);
      const r = await portal("cli/token", { device_code: w.device });
      if (r?.body.error === "slow_down") w.everyMs += 5000;
      w.pollAt = now() + w.everyMs;
      const key = r?.body.api_key;
      if (typeof key === "string") {
        waiting = null;
        if (!KEY.test(key)) return no(502, "bad_answer", "VERNOT Cloud sent something that is not an API key, so nothing was saved. Try again.");
        const file = join(userConfigDir(env), "api-key");
        let had = false;
        try { had = KEY.test(readFileSync(file, "utf8").trim()); } catch { /* none saved before */ }
        try { save(userConfigDir(env), key + "\n"); } catch (e) {
          return no(500, "not_saved", `Approved, but the key could not be saved in ${userConfigDir(env)} (${(e as NodeJS.ErrnoException).code ?? "error"}). Ask the person to revoke the new key in the dashboard under API keys, fix the folder, then try again.`);
        }
        return connected({ account: key.startsWith("vn_test_") ? "test" : "live", key: "Saved on this computer for this user. It lasts 90 days. Never read or show that file.", ...(had ? { old_key: "The key saved here before is replaced. If it still works, the person can revoke it in the dashboard under API keys." } : {}), ...(typeof r!.body.team === "string" && r!.body.team ? { team: r!.body.team } : {}) });
      }
      if (r?.body.error === "access_denied") { waiting = null; return no(403, "declined", "The person declined the sign in, so nothing was connected. Ask them before trying again."); }
      else if (r?.body.error === "expired_token") break;
    }
    waiting = null;
    return no(410, "code_expired", "The code ran out before it was approved. Call vernot_cloud_connect again for a new one.");
  }

  async function run(again: boolean): Promise<CloudResult> {
    const fromEnv = Boolean(env.VERNOT_API_KEY?.trim());
    if (!fromEnv && !savedKeyMayGo(env)) return no(400, "other_server", "VERNOT_API_URL is set to another address, and a saved key only goes to VERNOT Cloud. Ask the person to set VERNOT_API_KEY for that address, or to unset VERNOT_API_URL.");
    if (waiting) return pickUp(waiting);
    const file = join(userConfigDir(env), "api-key");
    let saved = "";
    try { saved = existsSync(file) ? readFileSync(file, "utf8").trim() : ""; } catch { /* unreadable: signing in again replaces it */ }
    if (fromEnv && again) return no(400, "key_in_settings", "This app uses the key in VERNOT_API_KEY, so a new sign in would change nothing. Ask the person to replace or remove it in this app's MCP settings.");
    if (!again && (fromEnv || KEY.test(saved))) {
      // An account holds only a few keys, so one that works is kept.
      const u = await accountUsage({ ...d, env: fromEnv ? env : { ...env, VERNOT_API_KEY: saved } }).catch(() => null);
      if (u?.ok) return connected({ already: true });
      if (u?.status !== 401) return u?.status === 403 ? u : no(503, "unreachable", "VERNOT Cloud did not answer. Nothing was changed. Try again in a minute.");
      if (fromEnv) return no(401, "key_refused", "VERNOT Cloud refuses the API key in VERNOT_API_KEY. Ask the person to remove or replace it in this app's MCP settings. Never ask for the key in the chat.");
    }
    try { save(userConfigDir(env), ""); } catch (e) {
      return no(500, "cannot_save", `This computer cannot save a key in ${userConfigDir(env)} (${(e as NodeJS.ErrnoException).code ?? "error"}), so no sign in was started.`);
    }
    const os = ({ darwin: "macOS", win32: "Windows", linux: "Linux" } as Record<string, string>)[process.platform] ?? process.platform;
    const r = await portal("cli/device", { client: "VERNOT MCP server", os });
    if (r?.status === 429) return no(429, "too_many", "Too many sign in requests from this address. Try again in an hour.");
    const b = r?.body ?? {}, link = String(b.verification_uri_complete ?? b.verification_uri ?? "");
    if (r?.status !== 200 || typeof b.device_code !== "string" || !CODE.test(String(b.user_code)) || !/^https?:\/\/[^\s]+$/.test(link)) return no(503, "unreachable", "VERNOT Cloud did not answer. Nothing was changed. Try again in a minute.");
    const s = (v: unknown, or: number) => (Number(v) > 0 ? Number(v) : or) * 1000;
    waiting = { device: b.device_code, code: String(b.user_code), link, until: now() + s(b.expires_in, 600), everyMs: s(b.interval, 5), pollAt: now() + s(b.interval, 5) };
    return show(waiting);
  }

  /** `again`: sign in once more though a key works, when that key may not do what the person asked for. */
  return (again = false): Promise<CloudResult> => (running ??= run(again).finally(() => { running = null; }));
}
