// SPDX-License-Identifier: Apache-2.0
/**
 * VERNOT Cloud for agents: sign a person up and prepare a plan for them to pay.
 * An agent never accepts a contract or pays. The person clicks the emailed link and confirms
 * the plan in the dashboard (docs/vernot/AGENT-SIGNUP.md). Uses the public API at
 * VERNOT_API_URL (default https://api.vernot.dev).
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const PRODUCTS = ["enterprise", "payg", "badge", "review"] as const;
export type Product = (typeof PRODUCTS)[number];

export interface CloudResult { ok: boolean; status: number; body: Record<string, unknown> }

export const apiUrl = (env: NodeJS.ProcessEnv = process.env) => {
  const u = (env.VERNOT_API_URL || "https://api.vernot.dev").replace(/\/+$/, "");
  const p = new URL(u);
  if (p.protocol !== "https:" && !(p.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(p.hostname))) throw new Error("VERNOT_API_URL must be https");
  return u;
};

/** Where `npx create-vernot-app --cloud` keeps the API key, outside any project: VERNOT_CONFIG_DIR, else
 * %APPDATA%\\vernot on Windows, else $XDG_CONFIG_HOME/vernot or ~/.config/vernot. */
export function userConfigDir(env: Record<string, string | undefined> = process.env, platform: string = process.platform): string {
  if (env.VERNOT_CONFIG_DIR) return env.VERNOT_CONFIG_DIR;
  if (platform === "win32" && env.APPDATA) return join(env.APPDATA, "vernot");
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "vernot");
}

/** A key saved in a file goes only to VERNOT Cloud or this computer. For any other address, pass VERNOT_API_KEY. */
export function savedKeyMayGo(env: Record<string, string | undefined>): boolean {
  try { const u = new URL(env.VERNOT_API_URL || "https://api.vernot.dev"); return u.origin === "https://api.vernot.dev" || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname); } catch { return false; }
}

/**
 * The account key: VERNOT_API_KEY, else the per user key from `npx create-vernot-app --cloud`, else
 * .vernot/api-key in the working folder. The person's own key comes before the folder's, so a key
 * file planted in a cloned repo cannot quietly send their stamps and links to another account.
 */
export function apiKey(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string | null {
  if (env.VERNOT_API_KEY?.trim()) return env.VERNOT_API_KEY.trim();
  if (!savedKeyMayGo(env)) return null;
  for (const f of [join(userConfigDir(env), "api-key"), join(cwd, ".vernot", "api-key")]) {
    if (existsSync(f)) { const k = readFileSync(f, "utf8").trim(); if (k) return k; }
  }
  return null;
}

export const NO_KEY = "No VERNOT API key. Run npx create-vernot-app --cloud: the person types the code shown and approves in their browser, and the key is saved outside the project, so you never need to copy or paste it (do not read that file). Or ask them to set VERNOT_API_KEY in their own environment. Never paste a key into a chat. With VERNOT_API_URL set to another address, a saved key is not used: set VERNOT_API_KEY for that address.";

async function call(path: string, init: { method?: string; body?: unknown; key?: string | null } = {}, fetchFn: typeof fetch = fetch, env = process.env): Promise<CloudResult> {
  const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "vernot-mcp" };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  // Checked here because fetch's own error prints the key.
  if (init.key && /[^\x21-\x7e]/.test(init.key)) throw new Error("The API key has a space, a line break or another character inside it that no key has. Copy the key again.");
  if (init.key) headers["X-API-Key"] = init.key;
  const res = await fetchFn(`${apiUrl(env)}${path}`, { method: init.method ?? (init.body === undefined ? "GET" : "POST"), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, body };
}

export interface SignupInput { email: string; name?: string; company?: string; building?: string; agent_name?: string }
export interface UpgradeInput {
  product: Product;
  /** Enterprise: support std | pro | crit, expected_stamps, protected_agents (the dashboard form's fields). */
  input?: Record<string, unknown>;
  billing?: "card" | "invoice";
  /** Pay as you go: the monthly receipt limit the agent suggests. The person sets it. */
  monthly_cap?: number;
  note?: string;
  agent_name?: string;
}

export interface CloudDeps { fetch?: typeof fetch; env?: NodeJS.ProcessEnv; cwd?: string }

export const prices = (d: CloudDeps = {}) => call("/api/vernot/enterprise/prices", {}, d.fetch, d.env);

export const quote = (input: Record<string, unknown>, billing: "card" | "invoice" = "card", d: CloudDeps = {}) =>
  call("/api/vernot/enterprise/quote", { body: { input, billing } }, d.fetch, d.env);

/** Emails the person a sign up link (or a sign in link if they have an account). Nothing happens until they click it. */
export const signup = (s: SignupInput, d: CloudDeps = {}) =>
  call("/api/vernot/sandbox/request", { body: s }, d.fetch, d.env);

function keyed(d: CloudDeps): string | CloudResult {
  const k = apiKey(d.env, d.cwd);
  return k ?? { ok: false, status: 401, body: { error: "no_api_key", message: NO_KEY } };
}

/** The account behind the API key: its id, plan and usage. */
export async function accountUsage(d: CloudDeps = {}): Promise<CloudResult> {
  const k = keyed(d);
  return typeof k === "string" ? call("/v1/account/usage", { key: k }, d.fetch, d.env) : k;
}

/** Prepares a plan for the account's owners. They get an email, confirm in the dashboard and pay there. */
export async function upgrade(u: UpgradeInput, d: CloudDeps = {}): Promise<CloudResult> {
  const k = keyed(d);
  if (typeof k !== "string") return k;
  if (!PRODUCTS.includes(u.product)) return { ok: false, status: 400, body: { error: "invalid_product", message: `product must be ${PRODUCTS.join(", ")}` } };
  return call("/api/vernot/drafts", { body: u, key: k }, d.fetch, d.env);
}

export async function upgradeStatus(d: CloudDeps = {}): Promise<CloudResult> {
  const k = keyed(d);
  return typeof k === "string" ? call("/api/vernot/drafts/current", { key: k }, d.fetch, d.env) : k;
}

export async function withdraw(d: CloudDeps = {}): Promise<CloudResult> {
  const k = keyed(d);
  return typeof k === "string" ? call("/api/vernot/drafts/current", { method: "DELETE", key: k }, d.fetch, d.env) : k;
}

/** How the account's scheduled audit exports are going (Enterprise). */
export async function exportsStatus(d: CloudDeps = {}): Promise<CloudResult> {
  const k = keyed(d);
  return typeof k === "string" ? call("/api/vernot/account/exports", { key: k }, d.fetch, d.env) : k;
}

/** Sends past days once, to the destination an owner or admin set. A key cannot change where exports go. */
export async function sendExport(r: { from: string; to: string }, d: CloudDeps = {}): Promise<CloudResult> {
  const k = keyed(d);
  return typeof k === "string" ? call("/api/vernot/account/exports/run", { body: { from: r.from, to: r.to }, key: k }, d.fetch, d.env) : k;
}

/** Cloud tools and commands are off unless the user opts in, so the default server never reaches the network. */
export const cloudEnabled = (env: NodeJS.ProcessEnv = process.env) => env.VERNOT_CLOUD === "1" || Boolean(env.VERNOT_API_KEY?.trim());
