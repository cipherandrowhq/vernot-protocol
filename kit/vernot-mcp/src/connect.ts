// SPDX-License-Identifier: Apache-2.0
/**
 * Connects this computer to VERNOT Cloud from inside a chat: the same browser sign in as `npx create-vernot-app --cloud`.
 * The first call returns a link and a code. The person signs in, compares the code and approves. A later call picks up the
 * API key and saves it in the user's config folder (mode 0600). The key and the device code are never returned.
 *
 * The sign in also names the agent in this chat. When the page told the person that approving adds it, the same call
 * registers this computer's signing key and makes one receipt. Otherwise nothing is registered or stamped.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { within, accountUsage, apiUrl, listAgents, savedKeyMayGo, userConfigDir, type CloudDeps, type CloudResult } from "./cloud.js";
import { signingIdentity } from "./cli/keys.js";
import type { VernotIdentity } from "./cli/ref.js";
import { noteAccount, onAccount } from "./onAccount.js";
import { createReceipt } from "./receipt.js";
import { registerKey } from "./registerKey.js";

export interface ConnectDeps extends CloudDeps { now?: () => number; sleep?: (ms: number) => Promise<void>; /** The app this chat runs in, for the agent's name. */ app?: () => string | undefined }
export interface ConnectInput { again?: boolean; agent_name?: string; add_agent?: boolean }
interface Waiting { device: string; code: string; link: string; until: number; everyMs: number; pollAt: number; agent?: string; /** What the chat asked for, to notice when the person wants something else. */ asked: { add: boolean; name?: string } }

/** How long one call waits for the approval. Well under the 60 seconds after which clients give up on a tool. */
const WAIT_MS = 20_000;
const KEY = /^vn_(live|test)_[A-Za-z0-9_-]{43}$/;
const CODE = /^[A-Z]{4}-[A-Z]{4}$/;
/** The names the approval page takes (src/vernot/setup/api.ts AGENT_NAME). */
const AGENT = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$/;
/** A name the server says back. The registry takes longer ones than the page does. */
const KNOWN = /^[^\p{C}"\\]{1,128}$/u;
/** What the page can answer besides "add" (src/vernot/portal/cliLogin.ts AgentPlan), and what helps. */
const NOT_ADDED: Record<string, string> = {
  elsewhere: "The signing key on this computer is on another VERNOT account, or on this account's other side (Live or Test), so it was not added here. Tell the person which account this chat is connected to now.",
  ended: "The signing key on this computer was revoked or has expired, so it was not added and can get no receipts. The person can see it in the dashboard under Agents.",
  name_used: "Another agent of this account already has that name with another key. Ask the person for another name, then call vernot_key_register.",
  name_taken: "Another customer already uses that name. Ask the person for another one, for example with their company first, then call vernot_key_register.",
  stopped: "A person stopped this agent, so it was not added. Only a person can start it again, in the dashboard under Agents.",
  role: "The person who approved may not manage agents, so it was not added. An owner or admin can.",
};
const NOT_PROTECTED = "Connected, but not protected yet: nothing checks what this agent does before it does it. A gateway in front of its tools can apply the person's rules, hold calls for their approval and block calls after a stop. Tell the person this and offer to set one up with vernot_gateway_setup. Set it up only if they say yes.";
/** What a new person can do next. The starter takes the key the sign in just saved. */
const START = { in_this_chat: "Say \"stamp this file\" for a receipt on any file, or ask for one on a message.", in_their_code: "npx create-vernot-app my-agent --cloud", about: "Tell the person both. The command makes a small working agent in a new folder, with the sign in saved on this computer. It adds an agent of its own and its first run makes a few receipts, which count in their plan, so run it only if they say yes. It needs Node 20.19 or newer; add --python for Python." };
const PROTECTED = "This agent's calls through a gateway are checked. Calls it makes any other way are not.";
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
      const r = await within(10_000, d.fetch)(`${apiUrl(env)}/api/vernot/portal/${route}`, { method: "POST", redirect: "error", headers: { "Content-Type": "application/json", "X-Vernot-Portal": "1", "User-Agent": "vernot-mcp" }, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
    } catch { return null; }
  };
  /** The name says which app and which key, never the computer or the person: other VERNOT customers can look a name up. */
  const nameFor = (keyId: string) => `${(d.app?.() ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "agent"}-${keyId.slice(0, 6)}`;
  const mine = (): Promise<VernotIdentity | null> => signingIdentity({ env }).then((x) => x.id, () => null);

  /** Registers this computer's key and makes the first receipt, once a person approved exactly that. The sign in stands whatever happens here. */
  async function addAgent(key: string, a: { name: string; key_id: string }): Promise<Record<string, unknown>> {
    const id = await mine(), from = now(), k: ConnectDeps = { ...d, fetch: within(5000, d.fetch), env: { ...env, VERNOT_API_KEY: key } }, failed = (why: string) => ({ agent: { name: a.name, added: false, why }, next_step: "Tell the person. To try again, call vernot_key_register with that name, then vernot_receipt_create." });
    if (!id || id.keyId !== a.key_id) return failed("The signing key on this computer changed during the sign in.");
    let r: CloudResult | null = null;
    // A new API key can take a few seconds to work everywhere.
    for (let n = 0; n < 4 && now() - from < 10_000; n++) {
      if (n) await sleep(2000);
      r = await registerKey({ agent_name: a.name }, { ...k, identity: id }).catch(() => null);
      if (r && ![0, 401, 503].includes(r.status)) break;
    }
    if (!r?.ok) return failed(String(r?.body.message ?? r?.body.error ?? "VERNOT Cloud did not answer."));
    const agent = { name: a.name, added: true, key_id: a.key_id };
    const got = await createReceipt({ message: { type: "agent_output", content: `First receipt from ${a.name}` } }, { ...k, sleep, now, tries: 5, budgetMs: from + 20_000 - now() }).catch(() => null);
    return got?.ok ? { agent, first_receipt: got.body } : { agent, first_receipt: { ...(got?.body.envelope ? { made: "not known", envelope: got.body.envelope } : { made: false }), why: got?.body.message ?? "It could not be made." }, next_step: got?.body.envelope ? got.body.next : "The agent is on the account but has no receipt yet. Tell the person, and offer vernot_receipt_create." };
  }

  /** For a computer that was connected before: whether its key is an agent on the account, and whether a gateway checks it. */
  async function standing(k: ConnectDeps): Promise<Record<string, unknown>> {
    const id = await mine(), r = id && await listAgents({ find: id.keyId }, k).catch(() => null);
    if (!id || !r?.ok || !Array.isArray(r.body.agents)) return { protected: "unknown", protection: "Could not read whether a gateway checks this agent's calls. Call vernot_list_agents to look." };
    const row = (r.body.agents as Array<Record<string, unknown>>)[0];
    if (!row) return { agent: { listed: false, why: "This computer's signing key is not an agent on this account, so the dashboard does not list this chat and cannot stop it." }, next_step: `Tell the person, and offer to add it as "${nameFor(id.keyId)}" with vernot_key_register and make a first receipt with vernot_receipt_create, which counts as 1 in their plan. Wait for their yes.`, protected: false, protection: NOT_PROTECTED };
    // The row is about the agent's name. This computer's own key can have ended while a newer one works elsewhere.
    const here = row.key_id === undefined || [row.key_id, ...(Array.isArray(row.other_keys) ? row.other_keys : [])].includes(id.keyId);
    if (!here) return { agent: { name: row.agent, listed: true, status: row.status, ...(row.more_keys ? { this_key: "unknown" } : { this_key: "ended", why: NOT_ADDED.ended }) }, protected: row.more_keys ? "unknown" : false, protection: NOT_PROTECTED };
    const safe = row.status === "active" && row.stop_through === "gateway";
    return { agent: { name: row.agent, listed: true, status: row.status, ...(row.last_receipt ? { last_receipt: row.last_receipt } : {}) }, protected: safe, protection: safe ? PROTECTED : NOT_PROTECTED };
  }

  const connected = (extra: Record<string, unknown>): CloudResult => {
    onConnected();
    return { ok: true, status: 200, body: { connected: true, ...extra, next: "The VERNOT Cloud tools are on: vernot_list_agents, vernot_held_calls, vernot_limits, vernot_stop_agent and more. If you do not see them, ask the person to restart this app or reconnect the VERNOT server." } };
  };
  const show = (w: Waiting): CloudResult => ({ ok: true, status: 202, body: {
    connected: false, waiting_for: "the person", link: w.link, code: w.code, minutes_left: Math.max(1, Math.ceil((w.until - now()) / 60_000)),
    ...(w.agent ? { approving_also: `adds this chat to their account as the agent "${w.agent}" and makes one test receipt, which counts as 1 in their plan, or is free if the page offers Test and they pick it` } : {}),
    next: `Show the person the link and the code${w.agent ? ", and tell them what approving also does" : ""}. They open it, sign in to VERNOT Cloud or sign up free, check that the page shows the same code, pick Live or Test if it asks, and press Approve. Only an owner or admin of the account can. When they say it is done, call vernot_cloud_connect again. Never open the link or approve it yourself.`,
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
        const on_account = noteAccount(key, r!.body.team, { ...d, env }), a = r!.body.agent as { name?: unknown; key_id?: unknown; plan?: unknown } | undefined;
        const named = w.agent && typeof a?.name === "string" && (a.plan === "add" ? AGENT : KNOWN).test(a.name) ? a.name : null, plan = String(a?.plan);
        const about = named && plan === "add" ? await addAgent(key, { name: named, key_id: String(a!.key_id) })
          : named && plan === "listed" ? { note: `It was already the agent "${named}" on this account, so nothing was added and no receipt was made.`, ...(await standing({ ...d, env: { ...env, VERNOT_API_KEY: key } })) }
          : { agent: { added: false, why: (named && Object.hasOwn(NOT_ADDED, plan) && NOT_ADDED[plan]) || "The approval did not cover adding this chat as an agent, so it is not one yet and has no receipts. Ask the person whether to add it with vernot_key_register." } };
        return connected({ on_account, account: key.startsWith("vn_test_") ? "test" : "live", key: "Saved on this computer for this user. It lasts 90 days. Never read or show that file.", ...(had ? { old_key: "The key saved here before is replaced. If it still works, the person can revoke it in the dashboard under API keys." } : {}), ...(typeof r!.body.team === "string" && r!.body.team ? { team: r!.body.team } : {}), ...{ protected: false, protection: NOT_PROTECTED, ...about }, try_next: START });
      }
      if (r?.body.error === "access_denied") { waiting = null; return no(403, "declined", "The person declined the sign in, so nothing was connected. Ask them before trying again."); }
      else if (r?.body.error === "expired_token") break;
    }
    waiting = null;
    return no(410, "code_expired", "The code ran out before it was approved. Call vernot_cloud_connect again for a new one.");
  }

  async function run({ again = false, agent_name, add_agent }: ConnectInput): Promise<CloudResult> {
    if (agent_name !== undefined && !AGENT.test(agent_name)) return no(400, "bad_name", "An agent's name has up to 64 letters, digits or . _ : @ - and no spaces.");
    const fromEnv = Boolean(env.VERNOT_API_KEY?.trim());
    if (!fromEnv && !savedKeyMayGo(env)) return no(400, "other_server", "VERNOT_API_URL is set to another address, and a saved key only goes to VERNOT Cloud. Ask the person to set VERNOT_API_KEY for that address, or to unset VERNOT_API_URL.");
    // Another answer than the link was made for needs another link: the person approves what that page says.
    const was = waiting, other = was && ((add_agent !== undefined && add_agent !== was.asked.add) || (agent_name !== undefined && add_agent !== false && agent_name !== was.asked.name));
    if (was && !other) return pickUp(was);
    // Until there is a new link the earlier one still counts: the person may have approved it already.
    const file = join(userConfigDir(env), "api-key");
    let saved = "";
    try { saved = existsSync(file) ? readFileSync(file, "utf8").trim() : ""; } catch { /* unreadable: signing in again replaces it */ }
    if (fromEnv && again) return no(400, "key_in_settings", "This app uses the key in VERNOT_API_KEY, so a new sign in would change nothing. Ask the person to replace or remove it in this app's MCP settings.");
    if (!again && !other && (fromEnv || KEY.test(saved))) {
      // An account holds only a few keys, so one that works is kept.
      const k = { ...d, env: fromEnv ? env : { ...env, VERNOT_API_KEY: saved } }, u = await accountUsage(k).catch(() => null);
      if (u?.ok) { const [on_account, about] = await Promise.all([onAccount(k), standing(k)]); return connected({ already: true, on_account, ...about }); }
      if (u?.status !== 401) return u?.status === 403 ? u : no(503, "unreachable", "VERNOT Cloud did not answer. Nothing was changed. Try again in a minute.");
      if (fromEnv) return no(401, "key_refused", "VERNOT Cloud refuses the API key in VERNOT_API_KEY. Ask the person to remove or replace it in this app's MCP settings. Never ask for the key in the chat.");
    }
    try { save(userConfigDir(env), ""); } catch (e) {
      return no(500, "cannot_save", `This computer cannot save a key in ${userConfigDir(env)} (${(e as NodeJS.ErrnoException).code ?? "error"}), so no sign in was started.`);
    }
    const os = ({ darwin: "macOS", win32: "Windows", linux: "Linux" } as Record<string, string>)[process.platform] ?? process.platform;
    const add = add_agent ?? (agent_name !== undefined || (was?.asked.add ?? true)), id = add ? await mine() : null, name = id && (agent_name ?? nameFor(id.keyId));
    const r = await portal("cli/device", { client: "VERNOT MCP server", os, ...(name ? { agent: { name, key_id: id!.keyId } } : {}) });
    if (r?.status === 429) return no(429, "too_many", "Too many sign in requests from this address. Try again in an hour.");
    const b = r?.body ?? {}, link = String(b.verification_uri_complete ?? b.verification_uri ?? "");
    if (r?.status !== 200 || typeof b.device_code !== "string" || !CODE.test(String(b.user_code)) || !/^https?:\/\/[^\s]+$/.test(link)) return no(503, "unreachable", "VERNOT Cloud did not answer. Nothing was changed. Try again in a minute.");
    const s = (v: unknown, or: number) => (Number(v) > 0 ? Number(v) : or) * 1000;
    waiting = { device: b.device_code, code: String(b.user_code), link, until: now() + s(b.expires_in, 600), everyMs: s(b.interval, 5), pollAt: now() + s(b.interval, 5),
      // A server that says the name back also says it on the page. An older one does neither, so nothing is added.
      ...(name && b.agent === name ? { agent: name } : {}), asked: { add, ...(agent_name ? { name: agent_name } : {}) } };
    const shown = show(waiting);
    return other ? { ...shown, body: { ...shown.body, new_link: "This link replaces the earlier link, which no longer connects this chat. Give the person this one." } } : shown;
  }

  /** `again`: sign in once more though a key works, when that key may not do what the person asked for. */
  const connect = (i: ConnectInput = {}): Promise<CloudResult> => running && (i.add_agent !== undefined || i.agent_name !== undefined) ? running.then(() => connect(i))
    : (running ??= run(i).finally(() => { running = null; }));
  return connect;
}
