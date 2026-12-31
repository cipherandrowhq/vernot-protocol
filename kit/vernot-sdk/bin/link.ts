// SPDX-License-Identifier: Apache-2.0
/**
 * `vernot link`: share a record bundle (from `vernot stamp`) as a receipt link, and track who acknowledged it.
 *
 *   vernot link <bundle.json> [--owner-domain d] [--note t] [--days n] [--notify-url u] [--footer] [--json]
 *   vernot link list [--json]
 *   vernot link status <url> [--json]
 *   vernot link delete <id|url> [--json]
 *
 * The bundle is encrypted on this machine; VERNOT Cloud stores only ciphertext. The key sits after # in the
 * link, so anyone holding the link can read the file names and hashes (never file content). The partner opens
 * it on vernot.dev/r/, checks their own copy and acknowledges it, free and with no account.
 * The API key is VERNOT_API_KEY, else the per user key that `npx create-vernot-app --cloud` saved, else
 * .vernot/api-key in the working folder. `status` needs no key.
 * Exit 0 ok, 1 VERNOT Cloud refused or could not be reached, 2 bad usage.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  createReceiptLink, readReceiptLink, listReceiptLinks, deleteReceiptLink, parseLinkFragment, isLinkId,
  RECEIPT_LINK_MAX_DAYS, RECEIPT_LINK_NOTE_MAX,
} from "../../../src/vernot/receipts/link";
import { receiptLinkFooter } from "../../../src/vernot/receipts/linkFooter";
import type { RecordBundle } from "../../../src/vernot/record";
import type { Io } from "./vernot";
import type { CliDeps } from "./record";

type Flags = Record<string, string | true>;

export const LINK_USAGE = `usage:
  vernot link <bundle.json> [--owner-domain d] [--note t] [--days n] [--notify-url u] [--footer] [--json]
  vernot link list [--json]
  vernot link status <url> [--json]
  vernot link delete <id|url> [--json]`;

export const NO_KEY = "no API key: run npx create-vernot-app --cloud to sign in (you pick Live or Test when you approve, and it saves the key outside the project), or set VERNOT_API_KEY. With VERNOT_API_URL set to another address, a saved key is not used: set VERNOT_API_KEY for that address.";

/** VERNOT_API_URL (default https://api.vernot.dev). https only, except localhost for tests. */
export function linkApiUrl(env: Record<string, string | undefined>): string {
  const u = (env.VERNOT_API_URL || "https://api.vernot.dev").replace(/\/+$/, "");
  const p = new URL(u);
  if (p.protocol !== "https:" && !(p.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(p.hostname))) throw new Error("VERNOT_API_URL must be https");
  return u;
}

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
 * VERNOT_API_KEY, else the per user key from `npx create-vernot-app --cloud`, else .vernot/api-key in the
 * working folder. The person's own key comes first, so a key file planted in a cloned repo cannot win.
 * `file` is where a saved key came from.
 */
export function findApiKey(env: Record<string, string | undefined>, cwd: string): { key: string; file?: string } | null {
  if (env.VERNOT_API_KEY?.trim()) return { key: env.VERNOT_API_KEY.trim() };
  if (!savedKeyMayGo(env)) return null;
  for (const file of [join(userConfigDir(env), "api-key"), join(cwd, ".vernot", "api-key")]) {
    if (existsSync(file)) { const key = readFileSync(file, "utf8").trim(); if (key) return { key, file }; }
  }
  return null;
}
export const linkApiKey = (env: Record<string, string | undefined>, cwd: string): string | null => findApiKey(env, cwd)?.key ?? null;

/** Says which saved key a command uses, and which side of the account it belongs to. Never the key. */
export const savedKeyNote = (key: string, file: string) => `using the API key saved in ${file} (${key.startsWith("vn_test_") ? "Test" : "Live"})`;

const day = (iso: string) => (typeof iso === "string" && iso.length >= 10 ? iso.slice(0, 10) : iso || "?");
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** The id and key from a receipt link, or from a bare id for delete. */
function idFrom(arg: string): string | null {
  if (isLinkId(arg)) return arg;
  try { return parseLinkFragment(new URL(arg).hash)?.id ?? null; } catch { return null; }
}

function failed(io: Io, what: string, e: unknown, json: boolean): number {
  const err = e as Error & { status?: number; code?: string };
  const why = err.status === 401 || err.status === 403 ? "VERNOT Cloud did not accept the API key"
    : err.status === 404 ? "no such link (deleted or expired)"
    : err.message.replace(/^receipt link: /, "");
  if (json) io.out(JSON.stringify({ ok: false, error: err.code ?? why, message: `${what}: ${why}`, ...(err.status ? { status: err.status } : {}) }, null, 2));
  else io.err(`${what}: ${why}`);
  return 1;
}

export async function linkCommand(pos: string[], flags: Flags, io: Io, deps: CliDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  const f = deps.fetch;
  const json = flags.json === true;
  const [sub, arg, extra] = pos;
  const createOnly = ["owner-domain", "note", "days", "notify-url", "footer"].filter((k) => k in flags);
  let apiUrl: string;
  try { apiUrl = linkApiUrl(env); } catch (e) { io.err((e as Error).message); return 2; }

  if (sub === "list" || sub === "status" || sub === "delete") {
    if (createOnly.length) { io.err(`--${createOnly[0]} is only for making a link\n${LINK_USAGE}`); return 2; }
    if ((sub === "list" && arg !== undefined) || (sub !== "list" && (arg === undefined || extra !== undefined))) { io.err(LINK_USAGE); return 2; }
  } else if (!sub || arg !== undefined) { io.err(LINK_USAGE); return 2; }

  if (sub === "status") {
    let parsed: { id: string; key: string } | null = null;
    try { parsed = parseLinkFragment(new URL(arg).hash); } catch { /* not a URL */ }
    if (!parsed) { io.err("status needs the whole link, https://vernot.dev/r/#<id>.<key>: the key after # decrypts it"); return 2; }
    try {
      const r = await readReceiptLink({ apiUrl, ...parsed, ...(f ? { fetch: f } : {}) });
      const items = r.payload.bundle.manifest.items;
      if (json) {
        io.out(JSON.stringify({ ok: true, id: parsed.id, created_at: r.created_at, expires_at: r.expires_at, files: items.map((i) => i.name),
          owner_domain: r.payload.owner_domain ?? null, note: r.payload.note ?? null, acks: r.acks }, null, 2));
        return 0;
      }
      io.out(`${plural(items.length, "file")}, made ${day(r.created_at)}, expires ${day(r.expires_at)}`);
      if (r.acks.length === 0) io.out("not acknowledged yet");
      else {
        io.out(`acknowledged ${r.acks.length === 1 ? "once" : `${r.acks.length} times`}:`);
        for (const a of r.acks) io.out(`  ${a.at}  ${a.name ?? "(no name given)"}`);
      }
      return 0;
    } catch (e) { return failed(io, "cannot read the link", e, json); }
  }

  const apiKey = linkApiKey(env, cwd);
  if (!apiKey) { io.err(NO_KEY); return 2; }

  if (sub === "list") {
    try {
      const { links } = await listReceiptLinks({ apiUrl, apiKey, ...(f ? { fetch: f } : {}) });
      if (json) { io.out(JSON.stringify({ ok: true, links }, null, 2)); return 0; }
      if (links.length === 0) { io.out("no receipt links yet: make one with vernot link <bundle.json>"); return 0; }
      for (const l of links) {
        const acks = l.acks ? `${plural(l.acks, "acknowledgement")}, last ${day(l.last_ack_at ?? "")}` : "not acknowledged yet";
        io.out(`${l.id}  made ${day(l.created_at)}  expires ${day(l.expires_at)}  ${acks}`);
      }
      io.out("Names stay encrypted: run vernot link status <url> with the link to read them.");
      return 0;
    } catch (e) { return failed(io, "cannot list links", e, json); }
  }

  if (sub === "delete") {
    const id = idFrom(arg);
    if (!id) { io.err("delete needs a link id (22 characters) or the link"); return 2; }
    try {
      await deleteReceiptLink({ apiUrl, apiKey, id, ...(f ? { fetch: f } : {}) });
      if (json) io.out(JSON.stringify({ ok: true, id, deleted: true }, null, 2));
      else io.out(`deleted ${id}: the link no longer opens`);
      return 0;
    } catch (e) { return failed(io, "cannot delete the link", e, json); }
  }

  // vernot link <bundle.json>
  let bundle: RecordBundle;
  try { bundle = JSON.parse(readFileSync(sub, "utf8")); } catch (e) { io.err(`cannot read ${sub}: ${(e as Error).message}`); return 2; }
  if (bundle?.vernot_record !== 1 || !Array.isArray(bundle?.manifest?.items)) { io.err(`${sub} is not a record bundle: make one with vernot stamp <file>...`); return 2; }
  let days: number | undefined;
  if (typeof flags.days === "string") {
    days = Number(flags.days);
    if (!Number.isInteger(days) || days < 1 || days > RECEIPT_LINK_MAX_DAYS) { io.err(`--days must be a whole number from 1 to ${RECEIPT_LINK_MAX_DAYS}`); return 2; }
  }
  const note = typeof flags.note === "string" ? flags.note : undefined;
  if (note !== undefined && note.length > RECEIPT_LINK_NOTE_MAX) { io.err(`--note is at most ${RECEIPT_LINK_NOTE_MAX} characters`); return 2; }
  const notifyUrl = typeof flags["notify-url"] === "string" ? flags["notify-url"] : undefined;
  if (notifyUrl !== undefined) {
    try { if (new URL(notifyUrl).protocol !== "https:") throw new Error(); } catch { io.err("--notify-url must be an https URL"); return 2; }
  }
  const ownerDomain = typeof flags["owner-domain"] === "string" ? flags["owner-domain"] : undefined;

  let made;
  try {
    made = await createReceiptLink({ apiUrl, apiKey, bundle, ...(ownerDomain ? { ownerDomain } : {}), ...(note ? { note } : {}),
      ...(days ? { expiresDays: days } : {}), ...(notifyUrl ? { notifyUrl } : {}), ...(f ? { fetch: f } : {}) });
  } catch (e) {
    if (e instanceof TypeError && /bad_owner_domain/.test(e.message)) { io.err("--owner-domain must be a domain name such as acme.com"); return 2; }
    if (e instanceof TypeError && /too large/.test(e.message)) { io.err("the bundle is too large for a link (about 200 files is the limit)"); return 2; }
    return failed(io, "cannot make the link", e, json);
  }

  let footer: { html: string; text: string; svg: string } | undefined;
  if (flags.footer === true) {
    const fdir = dirname(resolve(sub));
    const ft = receiptLinkFooter(made.url, ownerDomain ? { sender: ownerDomain.trim().toLowerCase() } : {});
    footer = { html: join(fdir, "link-footer.html"), text: join(fdir, "link-footer.txt"), svg: join(fdir, "link-qr.svg") };
    try {
      writeFileSync(footer.html, ft.html + "\n");
      writeFileSync(footer.text, ft.text);
      writeFileSync(footer.svg, ft.qrSvg + "\n");
    } catch (e) { io.err(`the link was made but the footer could not be written: ${(e as Error).message}`); footer = undefined; }
  }

  if (json) {
    io.out(JSON.stringify({ ok: true, url: made.url, id: made.id, expires_at: made.expires_at,
      ...(made.webhook_secret ? { webhook_secret: made.webhook_secret } : {}), ...(footer ? { footer } : {}) }, null, 2));
    return 0;
  }
  io.out(made.url);
  io.out(`expires ${day(made.expires_at)}. Anyone with this link can see the file names and hashes, so send it only to your partner.`);
  if (made.webhook_secret) io.out(`webhook secret, shown once (check acknowledgement webhooks with it): ${made.webhook_secret}`);
  if (footer) io.out(`footer: ${footer.html}, ${footer.text}, ${footer.svg}`);
  io.out("Track it: vernot link status <url>");
  return 0;
}
