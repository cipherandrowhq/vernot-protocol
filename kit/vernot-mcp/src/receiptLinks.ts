// SPDX-License-Identifier: Apache-2.0
/**
 * Receipt links for agents: share a record bundle (from `vernot stamp`) with a partner as a link, and see who
 * acknowledged it. The bundle is encrypted here; VERNOT Cloud stores only ciphertext, and the key rides in the
 * link after #. The link is meant to be shared. The API key is read from VERNOT_API_KEY (or the per user key from create-vernot-app --cloud, or .vernot/api-key)
 * and never taken as an argument, returned or logged.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { apiKey as cloudApiKey } from "./cloud.js";
// Namespace imports: the reference code is loaded as CommonJS by tsx.
import * as linkNs from "../../../src/vernot/receipts/link";
import * as footerNs from "../../../src/vernot/receipts/linkFooter";
import type { RecordBundle } from "../../../src/vernot/record";

const cjs = <T>(ns: T): T => ((ns as { default?: T }).default ?? ns);
const link = cjs(linkNs), footer = cjs(footerNs);

export interface LinkDeps { fetch?: typeof fetch; env?: NodeJS.ProcessEnv; cwd?: string }
export type LinkResult = { ok: true; body: Record<string, unknown> } | { ok: false; body: { error: string; message: string; status?: number } };

/** Receipt link tools are off unless the user opts in (VERNOT_CLOUD=1 or VERNOT_API_KEY), so the default server stays offline. */
export const linksEnabled = (env: NodeJS.ProcessEnv = process.env) => env.VERNOT_CLOUD === "1" || Boolean(env.VERNOT_API_KEY?.trim());

export function apiUrl(env: NodeJS.ProcessEnv = process.env): string {
  const u = (env.VERNOT_API_URL || "https://api.vernot.dev").replace(/\/+$/, "");
  const p = new URL(u);
  if (p.protocol !== "https:" && !(p.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(p.hostname))) throw new Error("VERNOT_API_URL must be https");
  return u;
}

/** VERNOT_API_KEY, else the per user key from `npx create-vernot-app --cloud`, else .vernot/api-key in the working folder. */
export const apiKey = cloudApiKey;

const NO_KEY = "No VERNOT API key. Run npx create-vernot-app --cloud: the person types the code shown and approves in their browser, and the key is saved outside the project, so you never need to copy or paste it (do not read that file). Or ask them to set VERNOT_API_KEY in their own environment. Never paste a key into a chat. With VERNOT_API_URL set to another address, a saved key is not used: set VERNOT_API_KEY for that address.";

function fail(e: unknown, key?: string | null): LinkResult {
  const err = e as Error & { status?: number; code?: string };
  let message = String(err?.message ?? e).replace(/^receipt link: /, "");
  if (key) message = message.split(key).join("[key]");
  if (err.status === 401 || err.status === 403) message = "VERNOT Cloud did not accept the API key";
  if (err.status === 404) message = "no such link (deleted or expired)";
  return { ok: false, body: { error: err.code ?? (err instanceof TypeError ? "invalid_input" : "failed"), message, ...(err.status ? { status: err.status } : {}) } };
}

export interface CreateInput { bundle_path?: string; bundle?: unknown; owner_domain?: string; note?: string; expires_days?: number; footer?: boolean }

/** Reads the bundle from a path or takes the object, and refuses anything that is not a record bundle. */
export function bundleFrom(i: { bundle_path?: string; bundle?: unknown }, cwd = process.cwd()): RecordBundle {
  if ((i.bundle_path === undefined) === (i.bundle === undefined)) throw new TypeError("give bundle_path or bundle, not both");
  let b: unknown = i.bundle;
  if (i.bundle_path !== undefined) {
    let text: string;
    try { text = readFileSync(resolve(cwd, i.bundle_path), "utf8"); } catch (e) { throw new TypeError(`cannot read ${i.bundle_path}: ${(e as NodeJS.ErrnoException).code ?? "error"}`); }
    try { b = JSON.parse(text); } catch { throw new TypeError(`${i.bundle_path} is not JSON`); }
  } else if (typeof b === "string") {
    try { b = JSON.parse(b); } catch { throw new TypeError("bundle is not JSON"); }
  }
  const r = b as Partial<RecordBundle> | null;
  if (!r || r.vernot_record !== 1 || !r.envelope || !Array.isArray(r.manifest?.items)) throw new TypeError("not a record bundle: make one with `vernot stamp <file>...`");
  return r as RecordBundle;
}

export async function createLink(i: CreateInput, d: LinkDeps = {}): Promise<LinkResult> {
  const env = d.env ?? process.env;
  const key = apiKey(env, d.cwd);
  if (!key) return { ok: false, body: { error: "no_api_key", message: NO_KEY, status: 401 } };
  try {
    const bundle = bundleFrom(i, d.cwd);
    if (i.expires_days !== undefined && (!Number.isInteger(i.expires_days) || i.expires_days < 1 || i.expires_days > link.RECEIPT_LINK_MAX_DAYS)) throw new TypeError(`expires_days must be 1 to ${link.RECEIPT_LINK_MAX_DAYS}`);
    const made = await link.createReceiptLink({
      apiUrl: apiUrl(env), apiKey: key, bundle,
      ...(i.owner_domain ? { ownerDomain: i.owner_domain } : {}), ...(i.note ? { note: i.note } : {}),
      ...(i.expires_days ? { expiresDays: i.expires_days } : {}), ...(d.fetch ? { fetch: d.fetch } : {}),
    });
    const f = i.footer ? footer.receiptLinkFooter(made.url, i.owner_domain ? { sender: i.owner_domain.trim().toLowerCase() } : {}) : null;
    return { ok: true, body: {
      url: made.url, id: made.id, expires_at: made.expires_at,
      ...(f ? { footer: { html: f.html, text: f.text } } : {}),
      next: "Send the url to the partner in your own email or chat. They open it on vernot.dev, check their copy and can acknowledge it, free with no account. Anyone with the url can read the file names and hashes. Check acknowledgements with vernot_receipt_link_status.",
    } };
  } catch (e) { return fail(e, key); }
}

export async function linkStatus(url: string, d: LinkDeps = {}): Promise<LinkResult> {
  let p: { id: string; key: string } | null = null;
  try { p = link.parseLinkFragment(new URL(url).hash); } catch { /* not a URL */ }
  if (!p) return { ok: false, body: { error: "invalid_input", message: "give the whole link, https://vernot.dev/r/#<id>.<key>: the part after # decrypts it" } };
  try {
    const r = await link.readReceiptLink({ apiUrl: apiUrl(d.env ?? process.env), ...p, ...(d.fetch ? { fetch: d.fetch } : {}) });
    return { ok: true, body: {
      id: p.id, created_at: r.created_at, expires_at: r.expires_at,
      files: r.payload.bundle.manifest.items.map((x) => x.name),
      owner_domain: r.payload.owner_domain ?? null, note: r.payload.note ?? null,
      acknowledged: r.acks.length > 0, acks: r.acks,
    } };
  } catch (e) { return fail(e); }
}

export async function listLinks(d: LinkDeps = {}): Promise<LinkResult> {
  const env = d.env ?? process.env;
  const key = apiKey(env, d.cwd);
  if (!key) return { ok: false, body: { error: "no_api_key", message: NO_KEY, status: 401 } };
  try {
    const r = await link.listReceiptLinks({ apiUrl: apiUrl(env), apiKey: key, ...(d.fetch ? { fetch: d.fetch } : {}) });
    return { ok: true, body: { links: r.links } };
  } catch (e) { return fail(e, key); }
}
