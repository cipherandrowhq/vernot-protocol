// SPDX-License-Identifier: Apache-2.0
/**
 * Makes one receipt from a chat: signs a message or a list of files (or takes what vernot_sign made), sends VERNOT Cloud its fingerprint and
 * checks the receipt here. The message and its receipt are saved on this computer, because Cloud never has the message:
 * without that file nobody could show later what the receipt is for.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { apiKey, apiUrl, call, listAgents, NO_KEY, within, type CloudDeps, type CloudResult } from "./cloud.js";
import { signingIdentity, vernotHome } from "./cli/keys.js";
import { blind, env as wireEnv } from "./cli/ref.js";
import { CLOUD, plain } from "./cli/setup.js";
import { FileProblem, listFiles, madeBefore, recordDraft, recordPaths, remember, waitingFor } from "./fileRecord.js";
import { checkHere, refOf } from "./stamp.js";
import type { RecordManifest } from "../../../src/vernot/record";
import { check, loadKeys, sign, wireFrom, wireKeyId, type Draft } from "./vernot.js";

export interface ReceiptInput { message?: Draft; /** Paths of files to list, by name, size and SHA-256, in one signed record. */ files?: string[]; envelope?: unknown; wire_b64?: string; /** Also send the message itself, for an account that takes only whole messages. */ send_full_message?: boolean }
export interface ReceiptDeps extends CloudDeps { sleep?: (ms: number) => Promise<void>; /** How often to send again while a new key reaches every Cloud location. */ tries?: number; now?: () => number; /** When to stop sending again. */ budgetMs?: number }

const MAYBE = "A receipt may or may not have been made for this message. Do not sign it anew: that would count as another receipt.";
const CHECKED = "yes: it covers exactly the message this computer signed", UNCHECKED = "not yet: VERNOT Cloud's public keys could not be read";
/** The receipt's page. A new tab opens on Live, so a test key's link says Test. */
const see = (base: string, key: string, ref: string | null) => (base === CLOUD && ref && /^\d+$/.test(ref) ? { see_it: `https://dash.vernot.dev/account/#${key.startsWith("vn_test_") ? "test-" : ""}receipt=${ref}` } : {});
const EVERYONE = "0".repeat(64), NQ2 = 0x11;
const no = (status: number, error: string, message: string, more: Record<string, unknown> = {}): CloudResult => ({ ok: false, status, body: { error, message, ...more } });

export async function createReceipt(i: ReceiptInput, d: ReceiptDeps = {}): Promise<CloudResult> {
  const env = d.env ?? process.env, key = apiKey(env, d.cwd), now = d.now ?? Date.now, sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (!key) return no(401, "no_api_key", NO_KEY);
  const signed = i.envelope !== undefined || i.wire_b64 !== undefined;
  if (Number(signed) + Number(Boolean(i.message)) + Number(Boolean(i.files)) !== 1) return no(400, "one_message", "Give one of these: files, type and content to sign, or a signed message (envelope or wire_b64). Nothing was sent.");
  const { id } = await signingIdentity({ env });
  const home = vernotHome(env), dir = join(home, "receipts"), base = apiUrl(env), keyHash = createHash("sha256").update(key).digest("hex");
  const who = async (): Promise<string | null> => { const r = await call("/v1/account/whoami", { key }, within(5000, d.fetch), env).catch(() => null); return r?.ok && typeof r.body.company_id === "string" ? r.body.company_id : null; };
  let wire: Uint8Array, given = i, draft = i.message, about: { manifest: RecordManifest; beside: string } | null = null;
  if (i.files) {
    try { const l = await listFiles(i.files, d.cwd); about = { manifest: l.manifest, beside: l.first }; }
    catch (e) { if (e instanceof FileProblem) return no(400, "invalid_files", `${e.message} Nothing was sent.`); throw e; }
    for (const had of await madeBefore(home, base, about.manifest, about.beside, id, keyHash, who)) {
      const good = await checkHere(base, had.receipt, blind.blindStampRequest(wireFrom({ envelope: had.envelope }), id.publicKey), id, within(5000, d.fetch)).catch(() => null);
      if (good !== false) return { ok: true, status: 200, body: { receipt: refOf(had.receipt), checked_here: good ? CHECKED : UNCHECKED, ...see(base, key, refOf(had.receipt)), counted: "no: nothing was sent", saved_to: had.path, files: about.manifest.items, already: `${i.files.length > 1 ? "These files have" : "This file has"} a receipt from before and did not change since. For another one, the person can move that record away first.` } };
    }
    const waits = i.send_full_message ? null : waitingFor(about.manifest, about.beside, dir, id, keyHash);
    if (waits) given = { envelope: waits }; else draft = recordDraft(about.manifest);
  }
  if (draft) {
    const good = check(draft);
    if (!good.ok) return no(400, "invalid_message", `${good.error}. Nothing was sent.`);
    // A record is addressed to its own signer, as `vernot stamp` does it.
    wire = wireFrom({ wire_b64: (await sign(draft, about ? id.keyId : EVERYONE, await loadKeys(vernotHome(env)))).wire_b64 });
  } else {
    try { wire = wireFrom(given); } catch { return no(400, "invalid_message", "That is not a message vernot_sign made. Nothing was sent."); }
    if (wire[0] !== NQ2) return no(400, "not_a_signed_message", "A receipt from here takes a message made by vernot_sign, not an encrypted one or another format. Nothing was sent.");
    if (wireKeyId(wire) !== id.keyId) return no(400, "another_key", "Another key signed that message. Only its signer can get its receipt. Nothing was sent.");
  }
  let sent: Uint8Array;
  try { sent = i.send_full_message ? wire : blind.blindStampRequest(wire, id.publicKey); } catch (e) { return no(400, "invalid_message", `${plain((e as Error).message)}. Nothing was sent.`); }
  // Kept before it is sent: if the answer is lost, only these same bytes get the same receipt.
  const mark = createHash("sha256").update(base).update(wire).digest("hex").slice(0, 16), envelope = wireEnv.toEnvelope(wire);
  const write = (file: string, body: unknown, mode: number): "new" | "there" | null => {
    try { writeFileSync(file, JSON.stringify(body, null, 2) + "\n", { mode, flag: "wx" }); return "new"; }
    catch (e) { return (e as NodeJS.ErrnoException).code === "EEXIST" ? "there" : null; }
  };
  const keep = (name: string, body: unknown): string | null => {
    const file = join(dir, name);
    try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { return null; }
    return write(file, body, 0o600) && file;
  };
  // Still waiting from an earlier call, whose answer was lost: a receipt may exist whatever Cloud says now.
  const earlier = existsSync(join(dir, `waiting-${mark}.json`));
  if (earlier && !about) about = recordIn(join(dir, `waiting-${mark}.json`));
  const pending = keep(`waiting-${mark}.json`, { envelope, ...(about ? { ...about, key: keyHash } : {}) }), drop = () => { if (pending) rmSync(pending, { force: true }); };
  const again = { envelope, ...(pending ? { message_saved_to: pending } : {}), next: "To find out, call vernot_receipt_create with this envelope. The same message never gets a second receipt or counts twice." };
  const until = now() + (d.budgetMs ?? 25_000);
  let status = 0, b: Record<string, any> = {}, unsure = earlier;
  for (let n = 1; ; n++) {
    try {
      const r = await within(8000, d.fetch)(`${base}/v1/stamp`, { method: "POST", redirect: "error", headers: { "Content-Type": "application/octet-stream", "User-Agent": "vernot-mcp", "X-API-Key": key }, body: sent as BodyInit });
      status = r.status; b = (await r.json().catch(() => ({}))) as Record<string, any>;
    } catch { status = 0; b = {}; }
    if (status === 0 || status >= 500) unsure = true;
    // The same signed message again is the same receipt, counted once.
    const wait = status === 0 || status === 401 || status === 503 || b.reject_reason === "key_unknown";
    if (status === 200 || !wait || n >= (d.tries ?? 3) || now() + 3000 >= until) break;
    await sleep(3000);
  }
  if (status !== 200) { if (!unsure) drop(); return refused(status, b, unsure ? again : null); }
  const ref = refOf(b.receipt);
  if (!ref) return no(502, "bad_answer", `VERNOT Cloud answered without a receipt. ${MAYBE}`, again);
  // A record of files goes beside them, or with the messages when that folder can't be written.
  const bundle = about && { vernot_record: 1, envelope, manifest: about.manifest, stamp: { status: "stamped", receipt: b.receipt } };
  const file = (bundle && recordPaths(about!.beside).find((p) => write(p, bundle, 0o644) === "new")) || keep(`${ref.replace("/", "-")}-${mark}.json`, bundle ?? { envelope, receipt: b.receipt });
  if (file) drop();
  const [good, agent, account] = await Promise.all([checkHere(base, b.receipt, sent, id, within(5000, d.fetch)).catch(() => null), signer(id.keyId, d), about && file ? who() : null]);
  if (good === false && about && file) {
    // A record beside a file says the file has a receipt, so this one goes. The same bytes wait here for another try.
    rmSync(file, { force: true });
    const kept = keep(`waiting-${mark}.json`, { envelope, ...about, key: keyHash, wrong_receipt: b.receipt });
    return no(502, "receipt_mismatch", `Receipt ${ref} does not match the record signed here, so no record was put beside the files. Do not rely on it, and tell the person.`, { receipt: ref, ...(kept ? { saved_to: kept } : {}) });
  }
  if (about && file) remember(home, base, about.manifest, id, { path: file, receipt: ref, key: keyHash, account });
  if (good === false) return no(502, "receipt_mismatch", `Receipt ${ref} does not match the message signed here. Do not rely on it, and tell the person.`, { receipt: ref, ...(file ? { saved_to: file } : {}) });
  return { ok: true, status: 200, body: {
    receipt: ref, ...(agent ? { agent } : {}), checked_here: good === true ? CHECKED : UNCHECKED,
    ...(about ? { files: about.manifest.items } : {}),
    sent: about ? (i.send_full_message ? "the signed list of names, sizes and hashes, not the files" : "a fingerprint and the signature, not the files or their names") : i.send_full_message ? "the whole signed message" : "a fingerprint and the signature, not the message",
    counted: b.duplicate && !(unsure && (i.message || about)) ? "no: this message already had this receipt" : "yes: 1 receipt in the plan",
    ...(Number.isSafeInteger(b.stamps_this_month) ? { receipts_this_month: b.stamps_this_month } : {}), ...(Number.isSafeInteger(b.cap) ? { monthly_limit: b.cap } : {}),
    ...(file ? { saved_to: file, keep: about ? "That record has the receipt, and no content. The person needs it and the unchanged files to show what was stamped: a file that changes no longer matches." : "That file is the only copy of the message with its receipt. The person needs it to show what was said." } : { not_saved: `The message and its receipt could not be saved in ${vernotHome(env)}. Tell the person, and keep the signed message.` }),
    ...see(base, key, ref),
  } };
}

/** The files a waiting record is about, when it is one. */
function recordIn(file: string): { manifest: RecordManifest; beside: string } | null {
  try { const w = JSON.parse(readFileSync(file, "utf8")); return Array.isArray(w.manifest?.items) && typeof w.beside === "string" ? { manifest: w.manifest, beside: w.beside } : null; } catch { return null; }
}

/** Cloud stamps a key that is an agent on any account. Without this, a person sees a receipt here and no agent. */
async function signer(keyId: string, d: ReceiptDeps): Promise<Record<string, unknown> | null> {
  const r = await listAgents({ find: keyId }, { ...d, fetch: within(5000, d.fetch) }).catch(() => null);
  if (!r?.ok || !Array.isArray(r.body.agents)) return null;
  const row = r.body.agents[0] as Record<string, unknown> | undefined;
  return row ? { name: row.agent, listed: true } : { listed: false, why: "The key that signed this is not an agent on this account, so the dashboard shows the receipt but no agent for it. Tell the person." };
}

function refused(status: number, b: Record<string, any>, again: Record<string, unknown> | null): CloudResult {
  const code = String(b.error ?? b.reject_reason ?? "");
  if (again) return no(status, status === 0 || status >= 500 ? "no_answer" : /^[a-z_]{1,40}$/.test(code) ? code : "refused", `${status === 0 || status >= 500 ? "VERNOT Cloud did not answer." : `VERNOT Cloud refused the last try: ${plain(b.message ?? b.next ?? (code || status))}`} ${MAYBE}`, again);
  if (b.error === "full_required") return no(status, code, "This account takes only whole messages, not fingerprints. No receipt was made. If the person agrees that VERNOT Cloud gets the message itself, call vernot_receipt_create again with send_full_message true.");
  if (b.reject_reason === "key_unknown") return no(status, code, "The signing key on this computer is not an agent on this account, so no receipt was made. Ask the person what to call this agent, then call vernot_key_register.");
  return no(status, /^[a-z_]{1,40}$/.test(code) ? code : "refused", `No receipt was made. ${plain(b.message ?? b.next ?? `VERNOT Cloud answered ${status}.`)}`);
}
