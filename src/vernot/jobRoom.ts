/**
 * A job room: a shared, encrypted mailbox on VERNOT Cloud for one job between two companies.
 *
 *   const room = await createJobRoom({ apiKey });          // one side makes it
 *   await room.sync(desk, job);                            // puts the offer in
 *   // send room.link to the other company, in a channel you trust
 *   const room = await joinJobRoom(link);                  // the other side needs no account
 *   const [who] = await room.people();                     // whose key, and does their website list it?
 *   const { job } = await room.sync(desk);                 // fetches the offer; call again to exchange news
 *   room.viewLink                                          // opens the whole job in a browser, read only
 *
 * Everything is encrypted here before it leaves. The key is in the link after #, which browsers never
 * send, so VERNOT Cloud holds only ciphertext, sizes and times. The room is a mailbox, not a judge:
 * every event is checked by the desk that receives it, and the same record works with no room at all.
 */
import { cardFacts, readCards, signCard, type CardFacts, type CardShow, type JobCard } from "./jobCard";
import { sha256 } from "@noble/hashes/sha2.js";
import { cleanApiKey } from "./apiKey";
import { bytesToHex } from "./codebook";
import { b64url, fromB64url, isLinkId } from "./receipts/link";
import { keyRecordFromJson, keyRecordToJson, publicRecord, type AnyEnvelope } from "./sdk";
import { StaticKeyResolver, type KeyRecord, type KeyResolver } from "./verifier";
import { normalizeOwnerDomain } from "./ownerDomain";
import { stampAndWait, wireBytes, type Stamper } from "./stampQueue";
import type { Receipt } from "./receipts/attestation";
import { JOB_SKEW_MS, SUBJOB_KIND, readJobEvent, type JobEvent, type JobPay, type JobState, type JobStatus, type JobTerms } from "./jobLog";
import { JOB_TRACK_PATH, readTrack, signTrack, trackFacts } from "./jobTrack";
import { JobRefusedError, type Job, type JobDesk, type ReceiveReport } from "./job";
import { jcs } from "./jcs";
import { lockItem, unlockItem, type PrivateKey } from "./jobPrivate";

export const JOB_ROOM_API_PATH = "/v1/jobs";
export const JOB_ROOM_PAGE = "https://vernot.dev/job/";
const API = "https://api.vernot.dev";
/** Largest sealed item Cloud stores. A signed event is at most about 130 KB sealed. */
export const JOB_ROOM_MAX_CT = 256 * 1024;
export const JOB_ROOM_MAX_DAYS = 400;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const te = new TextEncoder();
const td = new TextDecoder("utf-8", { fatal: true });

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** What a room holds, once opened. */
export type JobRoomItem =
  | { v: 1; event: AnyEnvelope }
  /** A side's public key, and the website it says lists that key. */
  | { v: 1; key: unknown; domain?: string }
  /** VERNOT Cloud's receipt for one event, by event hash. */
  | { v: 1; receipt: unknown; of: string }
  /** A side's signed statement for the public track records, when the terms ask for them (jobTrack.ts). */
  | { v: 1; track: unknown }
  /** The smaller job a step was passed on to, by its view link. Its worker chose to show it. */
  | { v: 1; sub: { step: string; link: string } }
  /** One side's signature under a card about the finished job (jobCard.ts). */
  | { v: 1; card: unknown }
  /** A card both signed, alone in a room of its own that anyone with its link may read. */
  | { v: 1; shared: unknown[] }
  /** Extra private: one of the above, locked for the two companies (jobPrivate.ts). */
  | { v: 1; sealed: string };
export interface SealedItem { n: number; at: string; ct: string }

async function hkdf(key: string, info: string): Promise<Uint8Array> {
  if (!KEY_RE.test(key)) throw new TypeError("job room: bad key");
  const ikm = await crypto.subtle.importKey("raw", fromB64url(key) as BufferSource, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: te.encode(info) }, ikm, 256));
}
/** The read key and the posting secret of a room, both from its party key. The read key gives neither back. */
export const roomReadKey = async (party: string): Promise<string> => b64url(await hkdf(party, "vernot-job-room:v1:read"));
export const roomPostSecret = async (party: string): Promise<string> => b64url(await hkdf(party, "vernot-job-room:v1:post"));
/** What Cloud stores to check a posting secret. */
export const roomPostHash = (secret: string): string => bytesToHex(sha256(te.encode(secret)));

const aad = (id: string) => te.encode(`vernot-job-room:v1:${id}`);
const aes = async (read: string) => crypto.subtle.importKey("raw", (await hkdf(read, "vernot-job-room:v1:enc")) as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);

/** Sizes are rounded up to whole kilobytes, so they say less about what an item is. */
export async function sealItem(id: string, read: string, item: JobRoomItem): Promise<string> {
  let plain = te.encode(JSON.stringify(item));
  // A whole kilobyte is also never the length of a post-quantum secret key, which Cloud refuses on sight (secretKeyGuard.ts).
  const size = Math.ceil((plain.length + 28) / 1024) * 1024;
  const padded = new Uint8Array(size - 28).fill(0x20);
  padded.set(plain); plain = padded;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(id) }, await aes(read), plain));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv); out.set(ct, 12);
  const s = b64url(out);
  if (s.length > JOB_ROOM_MAX_CT) throw new TypeError("job room: this event is too large for a room");
  return s;
}
/** The item, or null when it was not sealed for this room with this key, or is not one we know. */
export async function openItem(id: string, read: string, ct: string): Promise<JobRoomItem | null> { return openWith(id, await aes(read), ct); }
async function openWith(id: string, key: CryptoKey, ct: string): Promise<JobRoomItem | null> {
  try {
    const b = fromB64url(ct);
    const p = JSON.parse(td.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.subarray(0, 12), additionalData: aad(id) }, key, b.subarray(12)))) as JobRoomItem;
    return p && typeof p === "object" && p.v === 1 && ["event", "key", "receipt", "track", "sub", "card", "shared", "sealed"].some((k) => k in p) ? p : null;
  } catch { return null; }
}
/** What a locked item holds, or null. A key or another lock inside one is nothing we ever put there. */
export async function openPrivate(k: PrivateKey, id: string, sealed: unknown): Promise<JobRoomItem | null> {
  try {
    const t = typeof sealed === "string" ? await unlockItem(k, id, sealed) : null, p = t === null ? null : JSON.parse(t) as JobRoomItem;
    return p && typeof p === "object" && p.v === 1 && ["event", "receipt", "track", "sub", "card"].some((x) => x in p) && !("sealed" in p) && !("key" in p) ? p : null;
  } catch { return null; }
}

/**
 * Reads `…#<id>.p<key>` (both companies) or `…#<id>.v<key>` (read only). After a party key there can be `.i<seed>`, the
 * invite to an open offer, or `.k<seed>`, one side's own signing key for this one agreement: a private link.
 * Anything else in the text, such as a second link, and it is no link.
 * Every key ends in one of the 16 letters 32 bytes can end in, so a changed last letter is noticed too.
 */
export function parseJobLink(link: string): { id: string; kind: "party" | "view"; key: string; invite?: string; own?: string } | null {
  const m = /^(?:[^\s#]*#)?([A-Za-z0-9_-]{22})\.(?:(v)([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])|p([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])(?:\.([ik])([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]))?)$/.exec(String(link ?? "").trim());
  return m ? { id: m[1], kind: m[2] ? "view" : "party", key: m[3] ?? m[4], ...(m[5] === "i" ? { invite: m[6] } : m[5] ? { own: m[6] } : {}) } : null;
}

export class JobRoomError extends Error {
  constructor(readonly code: string, readonly status: number, message?: string, /** The sender shows nothing until a work email at this website is confirmed. */ readonly workEmail?: string) { super(`job room: ${message ?? code}`); this.name = "JobRoomError"; }
}
/** Sends again after a lost answer, a busy server or a rate limit. Every call here is safe to repeat. */
async function call<T>(f: Fetch, url: string, init: RequestInit, tries = 4): Promise<T> {
  for (let i = 1; ; i++) {
    let r: Response | null = null, err: unknown;
    // A JobRoomError from a fetch of our own (agreements.ts) means: no more time, stop asking.
    try { r = await f(url, { ...init, signal: AbortSignal.timeout(20_000) }); } catch (e) { if (e instanceof JobRoomError) throw e; err = e; }
    const retry = (!r || r.status === 429 || r.status >= 500) && i < tries;
    if (r && !retry) {
      const body = (await r.json().catch(() => ({}))) as { error?: string; message?: string } & T;
      if (!r.ok) throw new JobRoomError(typeof body.error === "string" ? body.error : `HTTP ${r.status}`, r.status, typeof body.message === "string" ? body.message : undefined, typeof (body as { work_email?: unknown }).work_email === "string" ? (body as { work_email?: string }).work_email : undefined);
      return body;
    }
    if (!retry) throw err;
    await r?.body?.cancel().catch(() => undefined);
    await new Promise((ok) => setTimeout(ok, Math.min(250 * 2 ** (i - 1), 4000)));
  }
}

/** One company in the room. `domain` is what it says; `confirmed` is whether that website lists this key, or its VERNOT account vouched for it. */
export interface JobPerson { keyId: string; record: KeyRecord; domain?: string; confirmed: boolean }

export interface JobRoomOptions {
  /** Your VERNOT API key. Needed to make a room and to list jobs in your dashboard; the other company can join without one. */
  apiKey?: string;
  /** Your website. It should list your key at /.well-known/vernot-keys.json (ownerDocument()), so the other side can check it is you. */
  domain?: string;
  /** Gets each event you sign a receipt, so its time does not rest on your clock. One receipt each. */
  stamper?: Stamper;
  /** Shows this job in your dashboard's list: its title, state, amounts and who with. VERNOT Cloud can read those few lines, never the job itself. Needs `apiKey`. */
  showInDashboard?: boolean;
  apiUrl?: string;
  page?: string;
  fetch?: Fetch;
  /** Your secret for a mailbox that shows nothing before a work email is confirmed: readerFor(identity). It never signs anything. */
  reader?: (mailboxSecret: string) => string;
  /**
   * Goes on where an earlier sync() of this job ended (its `after`), so only what is new is fetched. The desk must hold the
   * job as it was then. Our own new entries go out before anything is fetched, so a slow or crowded mailbox never keeps them in.
   */
  after?: number;
  /** Whether an entry of ours was signed just now and shown to nobody. Only such ones are taken back when another program with our key was first; without this the record splits, and shows both. */
  unseen?: (hash: string) => boolean;
  /** Something in this mailbox is still needed, so your account is not told that it is over. */
  waits?: boolean;
}
/** What the dashboard's list shows of a job, when a company turns that on. */
export interface JobSummary {
  title: string; status: JobStatus; role: "buyer" | "worker"; partner_key_id: string; partner_name?: string;
  max_total: number; reserved: number; currency?: string; finish_by: string; steps_done: number; steps: number;
  /** When the terms say when to pay. */
  pay?: { status: JobPay["status"]; amount: number };
  /** Part of a larger job. */
  part_of?: true;
  /** How many steps were passed on to another company. */
  passed_on?: number;
  /** This company has to check a result. */
  to_check?: true;
  /** This company has to answer changed terms or an early end. */
  asks?: true;
  /** The newest entry of the mailbox it was made from, so a page can tell that something came in since. */
  read?: number;
}
export function jobSummary(s: JobState, role: "buyer" | "worker"): JobSummary {
  const p = s.terms[role === "buyer" ? "worker" : "buyer"], cut = (x: string) => Array.from(x).slice(0, 120).join("");
  return {
    title: cut(s.terms.title), status: s.status, role, partner_key_id: p.key_id, ...(p.name ? { partner_name: cut(p.name) } : {}),
    max_total: s.terms.max_total, reserved: s.reserved, ...(s.terms.currency ? { currency: s.terms.currency } : {}), finish_by: s.terms.finish_by,
    steps_done: s.terms.steps.filter((x) => s.steps[x.id]?.status === "ok").length, steps: s.terms.steps.length,
    ...(s.pay ? { pay: { status: s.pay.status, amount: s.pay.amount } } : {}), ...(s.terms.parent ? { part_of: true as const } : {}),
    ...((n) => (n ? { passed_on: n } : {}))(s.terms.steps.filter((x) => x.kind === SUBJOB_KIND && s.steps[x.id]?.tries).length),
    ...(s.terms.steps.some((x) => x.by !== role && s.steps[x.id]?.status === "to_check") ? { to_check: true as const } : {}), ...((role === "worker" && s.change) || (s.closing && s.closing.by !== role) ? { asks: true as const } : {}),
  };
}

export interface SyncReport {
  job?: Job;
  /** What came in, as desk.receive() reports it. */
  received: ReceiveReport;
  /** Where the next sync() can go on, for `after`. Not there while something is still missing. */
  after?: number;
  /** An open offer: another key used the invite before ours, so the buyer has it with them. */
  takenBy?: string;
  /** When Cloud deletes the mailbox. The sender's account can bring it forward. */
  until?: string;
  /** Only the account that made the mailbox can still put anything in it. */
  full?: true;
  /** The last entry of the mailbox we know, ours or theirs, with none before it unread. */
  seen: number;
  /** A yes to our offer may be in the mailbox that can't be used yet: its signer's clock is ahead, an entry before it is missing, or keys could not be looked up. Don't delete the mailbox. */
  unread?: "clock" | "missing" | "keys";
  /** Entries of ours that were taken back, as `unseen` allowed: another program with our key was first. */
  takenBack?: string[];
  /** Events of ours the room did not have yet. */
  sent: number;
  /** Extra private: locked entries that neither company's key opens, among those fetched. Somebody with the link can put such in. */
  unopened?: number;
  /** Why this job does not count in the track records yet, when its terms say it should. */
  trackProblem?: string;
  /** Why the dashboard could not be told, for example an API key that was replaced. The job itself is not touched by it. */
  accountProblem?: string;
}

/** Fetches and opens everything in a room after item `after`. */
/**
 * The website of the account that made the room, when that account had shown the website is its own, and the key it said
 * signs for it. VERNOT Cloud's word, from when the room was made.
 */
export interface RoomSender { site: string; key_id: string; at?: string }
/** A key whose holder confirmed a work email at `site`. VERNOT Cloud's word: it sent the code. */
/** The same secret each time for one key and one mailbox, so there is nothing more to keep. Null for a key held elsewhere. */
export const readerFor = (id: { secretKey: Uint8Array }): ((mailboxSecret: string) => string) | undefined =>
  id.secretKey.length ? (s) => roomPostHash(`vernot room reader|${b64url(id.secretKey)}|${s}`) : undefined;
export interface RoomEmail { site: string; key_id: string; at: string }
export async function fetchRoom(o: { apiUrl?: string; fetch?: Fetch; id: string; read: string; after?: number; reader?: string }): Promise<{ items: { n: number; at: string; item: JobRoomItem | null }[]; next: number; expires_at: string; sender?: RoomSender; emails?: RoomEmail[]; full?: true }> {
  const base = `${(o.apiUrl ?? API).replace(/\/$/, "")}${JOB_ROOM_API_PATH}/${o.id}`, out: { n: number; at: string; item: JobRoomItem | null }[] = [];
  const key = await aes(o.read);
  let next = o.after ?? 0;
  // Only a mailbox that asks for it hears the secret.
  let headers: Record<string, string> = {};
  for (;;) {
    const get = () => call<{ items: SealedItem[]; more: boolean; created_at: string; expires_at: string; sender?: RoomSender; emails?: RoomEmail[]; full?: true }>(o.fetch ?? fetch, `${base}?after=${next}`, { method: "GET", headers });
    const r = await get().catch((e) => { if (!o.reader || headers["x-vernot-reader"] || !(e instanceof JobRoomError && e.workEmail)) throw e; headers = { "x-vernot-reader": o.reader }; return get(); });
    for (const x of r.items) { out.push({ n: x.n, at: x.at, item: await openWith(o.id, key, x.ct) }); next = Math.max(next, x.n); }
    if (!r.more || !r.items.length) return { items: out, next, expires_at: r.expires_at, ...(r.sender && normalizeOwnerDomain(r.sender.site) === r.sender.site ? { sender: { ...r.sender, at: r.created_at } } : {}), ...(Array.isArray(r.emails) ? { emails: r.emails } : {}), ...(r.full === true ? { full: true as const } : {}) };
  }
}

/** Did the account behind this API key make the mailbox? A second one can hold real entries of both and leave some out. Null: VERNOT did not say. */
export async function ownRoom(o: { apiKey: string; id: string; apiUrl?: string; fetch?: Fetch }): Promise<boolean | null> {
  return call<{ yours?: boolean }>(o.fetch ?? fetch, `${(o.apiUrl ?? API).replace(/\/$/, "")}${JOB_ROOM_API_PATH}/${o.id}?after=999999999`, { method: "GET", headers: { Authorization: `Bearer ${cleanApiKey(o.apiKey)}` } }, 2)
    .then((x) => x.yours ?? null, (e) => (e instanceof JobRoomError && e.workEmail ? false : null));
}

/** The keys in a room. A key id is the hash of its key, so nobody can put a false key under someone's id. */
export function roomKeys(items: (JobRoomItem | null)[]): { record: KeyRecord; domains: string[] }[] {
  const out = new Map<string, { record: KeyRecord; domains: string[] }>();
  for (const i of items) {
    if (!i || !("key" in i)) continue;
    let rec: KeyRecord;
    // Only the key itself is taken from the room. Dates, names and owners in it would be the sender's word.
    try { const r = keyRecordFromJson(i.key); rec = { key_id: r.key_id, public_key: r.public_key, algorithm: r.algorithm, agent_id: "", owner: "", registered_at: "1970-01-01T00:00:00.000Z", expires_at: null, revoked_at: null }; } catch { continue; }
    if (bytesToHex(sha256(rec.public_key)) !== rec.key_id) continue;
    // Every website anyone named for it, up to 8: a wrong one put in first must not hide the right one.
    const had = out.get(rec.key_id) ?? { record: rec, domains: [] }, domain = normalizeOwnerDomain(i.domain);
    if (domain && !had.domains.includes(domain) && had.domains.length < 8) had.domains.push(domain);
    out.set(rec.key_id, had);
  }
  return [...out.values()];
}

const news = (e: unknown): boolean => e instanceof JobRoomError && e.code === "news";
/** The first of these websites that lists the key, or null. */
export async function confirmedDomain(f: Fetch, api: string, keyId: string, domains: string[]): Promise<string | null> {
  const ok = await Promise.all(domains.map((domain) => call<{ owner_verified?: boolean; owner_domain?: string }>(f, `${api}/v1/owner-check?${new URLSearchParams({ domain, key_id: keyId })}`, { method: "GET" }, 2)
    .then((r) => r.owner_verified === true && r.owner_domain === domain, () => false)));
  return domains.find((_, i) => ok[i]) ?? null;
}

/** The keys a website lists for its agents, at /.well-known/vernot-keys.json. Cloud fetches the file, so this also works in a browser. */
export async function siteKeys(f: Fetch, api: string, domain: string): Promise<{ key_id: string; agent_id?: string }[]> {
  const r = await call<{ keys?: { key_id: string; agent_id?: string }[] }>(f, `${api}/v1/owner-check?${new URLSearchParams({ domain })}`, { method: "GET" }, 2);
  return Array.isArray(r.keys) ? r.keys.filter((k) => typeof k?.key_id === "string" && HEX64.test(k.key_id)) : [];
}

/** What VERNOT's open directory says of a key that no longer counts. "stolen" also when no reason was given. Null for a key it doesn't know. */
export async function keyGone(f: Fetch, api: string, keyId: string): Promise<"replaced" | "stolen" | null> {
  const r = await call<{ revoked_at?: string | null; revocation_reason?: string | null }>(f, `${api}/v1/public-keys/${keyId}`, { method: "GET" }, 1)
    .catch((e) => { if (e instanceof JobRoomError && e.status === 404) return null; throw e; });
  return !r?.revoked_at ? null : r.revocation_reason === "superseded" ? "replaced" : "stolen";
}

/** What an owner of the account set for one agent. `most`: the most one agreement may be worth for it to say yes alone. */
export interface OwnerRules { most?: string; /** Unchecked: read it with readYesRules(). */ yes?: unknown; /** Unchecked: read it with readCompanyRules(). */ companies?: unknown; /** Unchecked: read it with readApprovalSteps(). */ approve_over?: unknown; /** Unchecked: read it with readNegotiate(). */ negotiate?: unknown; /** An owner set a monthly total: takeSpend() before a promise to pay. */ monthly?: true; /** An owner wants every offer Extra private. */ extra_private?: true }
/**
 * Asked with the account's API key, before an agent offers or accepts. `{}` means no rules. Everything else that is not
 * a set of rules, a 404 too, is an error: then what the owner set isn't known.
 */
export async function ownerRules(f: Fetch, api: string, apiKey: string, keyId: string): Promise<OwnerRules> {
  const r = await call<Record<string, unknown>>(f, `${api}/v1/agreements/limits?${new URLSearchParams({ key_id: keyId })}`, { method: "GET", headers: { Authorization: `Bearer ${cleanApiKey(apiKey)}` } }, 2);
  // A rule this version can't apply must not pass as no rule.
  const odd = Object.keys(r).find((k) => !["most", "yes", "companies", "approve_over", "negotiate", "monthly", "extra_private"].includes(k) || ((k === "monthly" || k === "extra_private") && r[k] !== true));
  if (odd || (r.most !== undefined && typeof r.most !== "string")) throw new JobRoomError("newer_rules", 409, `an owner of this account set a rule (${odd ?? "most"}) that this version does not know. Update the package`);
  return r as OwnerRules;
}

/** Takes room in the monthly total an owner set, or with `less` gives some back. Refused with "over_monthly" where there is none. Says the amount and a random reference, nothing else of the agreement. */
export async function takeSpend(f: Fetch, api: string, apiKey: string, x: { key_id: string; ref: string; /** Only grows for a reference. */ n: number; total: string | null; instead?: string; less?: true }): Promise<void> {
  await call(f, `${api}/v1/agreements/spend`, { method: "POST", headers: { Authorization: `Bearer ${cleanApiKey(apiKey)}`, "content-type": "application/json" }, body: JSON.stringify(x) }, x.less || x.total === null ? 1 : 2);
}

/** The signed answers of the people who were asked, by the hash of the ask. */
export async function approvalAnswers(f: Fetch, api: string, apiKey: string, keyId: string, target: string): Promise<unknown[]> {
  const r = await call<{ records?: unknown }>(f, `${api}/v1/agreements/approvals?${new URLSearchParams({ key_id: keyId, target })}`, { method: "GET", headers: { Authorization: `Bearer ${cleanApiKey(apiKey)}` } }, 2);
  return Array.isArray(r.records) ? r.records : [];
}
/** Says that people are asked. `ask`, its content, only for a company that lets its dashboard read its agreements. */
export async function askForApproval(f: Fetch, api: string, apiKey: string, keyId: string, target: string, ask?: unknown): Promise<void> {
  await call(f, `${api}/v1/agreements/approvals`, { method: "POST", headers: { Authorization: `Bearer ${cleanApiKey(apiKey)}`, "content-type": "application/json" }, body: JSON.stringify({ key_id: keyId, target, ...(ask ? { ask } : {}) }) }, 2);
}

/** Extra private, and the key in the acceptance is not the one this offer asked for. */
export const WRONG_KEY = "the private key in their acceptance is wrong, so the two companies can't read each other's entries";

/** Why an entry is refused that will never be taken, however often it is fetched. */
const FOR_GOOD = new Set(["forked", "not_a_party", "not_for_us", "another_job", "someone_else_took_it", "bad_invite", "bad_event"]);

/** The key directory did not answer, which says nothing about the entry. */
const NO_KEYS = "unavailable";
/** Why a yes to our open offer does not count yet, though it still can. After the offer's own deadline it can't any more. */
function unreadYes(job: Job, fresh: { hash: string; signer: string; env: AnyEnvelope; yes?: { ts: number; invite?: string } }[], got: ReceiveReport, now: number): "clock" | "missing" | undefined {
  const { terms: t, status } = job.state(), until = Date.parse(t.accept_by);
  if (now > until + JOB_SKEW_MS || !["offered", "cancelled"].includes(status)) return undefined;
  const refused = new Set(got.refused.filter((r) => r.reason !== "time_in_future").map((r) => jcs(r.envelope)));
  const yes = fresh.find((x) => x.yes && x.yes.ts <= until && !job.log.has(x.hash) && !refused.has(jcs(x.env)) && (job.log.open ? x.yes.invite === t.worker.key_id : x.signer === job.partner));
  return yes && (yes.yes!.ts > now + JOB_SKEW_MS ? "clock" : "missing");
}

export const subLinks = (items: (JobRoomItem | null)[]): { step: string; link: string }[] =>
  items.flatMap((i) => (i && "sub" in i && typeof i.sub?.step === "string" && parseJobLink(i.sub.link)?.kind === "view" ? [{ step: i.sub.step, link: i.sub.link }] : [])).slice(0, 64);

export class JobRoom {
  private after = 0;
  private items: JobRoomItem[] = [];
  /** Hashes of events and receipts the room holds. */
  private readonly has = new Set<string>();
  private readonly stamped = new Set<string>();
  private jobId?: string;
  private lastSummary = "";
  private readonly tracked = new Set<unknown>();
  private trackProblem?: string;
  private accountProblem?: string;
  /** When Cloud took each event in. */
  private readonly times = new WeakMap<object, number>();
  /** What the account heard about this job, so each is said once: "ended" can come long after "finished". */
  private readonly told = new Set<string>();
  private seen: number;
  /** When Cloud deletes the mailbox, as of the last look. */
  private until?: string;
  private full?: true;
  private sender?: RoomSender;
  private emails: RoomEmail[] = [];
  private begun = false;
  /** Extra private: what is locked and not opened yet, the key once both signed (null: it does not fit), and what it did not open. */
  private locked: { sealed: unknown; at: string }[] = [];
  private key: PrivateKey | null | undefined;
  private unopened = 0;
  private running: Promise<unknown> = Promise.resolve();

  /** @internal */
  constructor(readonly id: string, private readonly party: string, private readonly read: string, private readonly secret: string, private readonly o: JobRoomOptions) { this.after = this.seen = o.after ?? 0; }

  /** Both companies use this one. Whoever holds it can read the job and add to the room, but cannot sign for you. */
  get link(): string { return `${this.o.page ?? JOB_ROOM_PAGE}#${this.id}.p${this.party}`; }
  /** Opens the whole job in a browser. Read only. */
  get viewLink(): string { return `${this.o.page ?? JOB_ROOM_PAGE}#${this.id}.v${this.read}`; }

  /**
   * Exchanges news with the other company: takes in what is new, then adds what the room lacks.
   * Whoever makes the offer passes the job the first time. Safe to call as often as you like.
   */
  sync(desk: JobDesk, job?: Job): Promise<SyncReport> {
    const p = this.running.then(() => this.exchange(desk, job));
    this.running = p.catch(() => undefined);
    return p;
  }

  private async exchange(desk: JobDesk, given?: Job): Promise<SyncReport> {
    if (given && this.jobId && given.id !== this.jobId) throw new TypeError("job room: this room already holds another job");
    if (given) { this.jobId = given.id; await this.unlock(given); }
    let sent = 0, added = 0, tries = 0;
    const takenBack: string[] = [];
    // Not after an entry we have not read, or two programs with one key would sign the same place. Somebody who keeps adding can't hold us up for ever.
    const put = async (job: Job, e: JobEvent) => { const at = await this.post({ v: 1, event: e.envelope }, tries < 5 ? this.seen : undefined, job.log.private?.open(e) ?? true); job.log.hadAt(e.hash, at); this.has.add(e.hash); sent++; };
    const resumed = !!this.o.after;
    // Not in a mailbox we never read either: it may be another one than the one that had these entries.
    if (given && given.log.arrived.size && resumed) {
      for (const e of given.log.events()) if (given.log.arrived.has(e.hash) || e.by !== given.role) this.has.add(e.hash);
      try { for (const e of given.log.events()) if (!this.has.has(e.hash)) await put(given, e); } catch (e) { if (!news(e)) throw e; }
    }
    for (;; tries++) {
    await this.pull();
    await this.unlock(this.jobId ? desk.jobs.get(this.jobId) : undefined);
    // Every event of this job the desk does not have, also ones an earlier try could not use yet.
    const envs = this.items.flatMap((i) => ("event" in i ? [i.event] : []));
    const known = StaticOwn(desk, this.items);
    const all: { hash: string; job: string; n: number; signer: string; env: AnyEnvelope; taker?: string; yes?: { ts: number; invite?: string } }[] = [], came = new Map<string, number>();
    let unread: SyncReport["unread"];
    for (const env of envs) {
      const e = await readJobEvent(env, known, { now: () => desk.now() });
      if ("reason" in e) { if (e.reason === NO_KEYS) unread = "keys"; continue; }
      const id = e.event === "offer" ? e.hash : (e.body.job as string);
      this.jobId ??= e.event === "offer" ? id : undefined;
      this.has.add(e.hash);
      // In twice, readable and locked: the first time counts, whichever that was.
      came.set(e.hash, Math.min(came.get(e.hash) ?? Infinity, this.times.get(env)!));
      if (id === this.jobId) all.push({ hash: e.hash, job: id, n: e.n, signer: e.signer, env, ...(e.invited ? { taker: e.signer } : {}), ...(e.event === "accept" ? { yes: { ts: e.ts, invite: e.invited?.invite } } : {}) });
    }
    const mine = this.jobId ? desk.jobs.get(this.jobId) : undefined, log = mine?.log;
    // We named this key ourselves when we signed, and a key id is the hash of its key: nobody can put another one in its place.
    // An open offer has no such key yet: it is the first one in the mailbox that used the invite.
    const taker = all.find((x) => x.taker)?.taker, open = !!log?.open;
    const theirs = mine && roomKeys(this.items).find((k) => k.record.key_id === (open && mine.role === "buyer" ? taker : mine.partner))?.record;
    if (theirs) desk.trust(theirs);
    const twice = mine && this.o.unseen ? log!.events().find((x) => x.by === mine.role && !this.has.has(x.hash) && all.some((y) => y.signer === desk.keyId && y.n === x.n)) : undefined;
    if (twice) takenBack.push(...await mine!.takeBack(twice.n, (h) => !this.has.has(h) && this.o.unseen!(h)));
    const fresh = all.filter((x) => !log?.has(x.hash));
    const received = fresh.length ? await desk.receive(fresh.map((x) => x.env), { ours: true, arrived: Object.fromEntries(came) }) : { added: 0, waiting: 0, refused: [], jobs: [] };
    added += received.added;
    if (received.refused.some((r) => r.reason === NO_KEYS)) unread = "keys";
    if (mine?.role === "buyer") unread ??= unreadYes(mine, fresh, received, desk.now());
    const job = this.jobId ? desk.jobs.get(this.jobId) : undefined;
    // The acceptance just came in, so what came after it can be read now.
    if (await this.unlock(job)) continue;
    if (!resumed) await this.introduce(desk);
    if (job) {
      // Cloud's clock, for both sides alike: when somebody looks, or what a signer's clock says, does not move it.
      for (const [hash, at] of came) if (job.log.has(hash)) job.log.hadAt(hash, at);
      try { for (const e of job.log.events()) if (!this.has.has(e.hash)) await put(job, e); } catch (e) { if (news(e)) continue; throw e; }
      if (!this.begun && job.log.events().some((e) => e.event === "start" && e.by === "worker")) await this.started();
      await this.stamp(job);
      if (job.state().terms.track && this.key !== null) await this.track(desk, job);
      if (this.o.showInDashboard) await this.summarise(job);
      if (this.o.apiKey && job.role === "buyer") {
        const { status, pay, closing, steps } = job.state(), done = ["confirmed", "closed"].includes(status);
        // A cancel leaves work to finish or answer, or an amount to agree on.
        const open = !done && status !== "declined" && (!!closing || (status === "cancelled" && pay?.status === "not_yet") || Object.values(steps).some((x) => x.status === "to_check"));
        if (done) await this.over(this.o.apiKey, "finished");
        // While money is owed both still need the mailbox, for "paid" and "received".
        if (!this.o.waits && !open && (done || status === "declined" || status === "cancelled") && (!pay?.amount || pay.status === "sent" || pay.status === "received")) await this.over(this.o.apiKey, "ended");
      }
    }
    const first = !resumed && job?.role === "worker" && !job.log.open ? all.find((x) => x.taker)?.taker : undefined;
    const settled = resumed || (job?.role === "worker" && job.state().terms.worker.invite ? first === desk.keyId : !!theirs);
    const whole = !!job && !unread && settled && !received.waiting && received.refused.every((r) => FOR_GOOD.has(r.reason)) && !job.log.open && !job.state().terms.track && !this.locked.length;
    return { ...(job ? { job } : {}), ...(whole ? { after: this.after } : {}), ...(this.until ? { until: this.until } : {}), ...(this.full ? { full: true as const } : {}), ...(first && first !== desk.keyId ? { takenBy: first } : {}), seen: this.seen, ...(this.unopened ? { unopened: this.unopened } : {}), ...(unread ? { unread } : {}), received: { ...received, added }, sent, ...(takenBack.length ? { takenBack } : {}), ...(this.trackProblem ? { trackProblem: this.trackProblem } : {}), ...(this.accountProblem ? { accountProblem: this.accountProblem } : {}) };
    }
  }

  /** Keeps exchanging news until `signal` stops it. Calls you with the job each time something new came in. */
  async watch(desk: JobDesk, onNews: (r: SyncReport) => void | Promise<void>, o: { everyMs?: number; signal?: AbortSignal; job?: Job; onError?: (e: unknown) => void } = {}): Promise<void> {
    let first = true;
    while (!o.signal?.aborted) {
      try {
        const r = await this.sync(desk, first ? o.job : undefined);
        if (r.job && (first || r.received.added)) await onNews(r);
        if (r.job) first = false;
      } catch (e) {
        o.onError?.(e);
        // Gone for good: asking again cannot help.
        if (e instanceof JobRoomError && e.status === 404) throw e;
      }
      await new Promise<void>((ok) => {
        const done = () => { clearTimeout(t); o.signal?.removeEventListener("abort", done); ok(); };
        const t = setTimeout(done, o.everyMs ?? 3000);
        o.signal?.addEventListener("abort", done);
        if (o.signal?.aborted) done();
      });
    }
  }

  /**
   * The other companies' keys in the room, and whether the website each one names lists its key.
   * Look before you add a key to your `peers`: the link alone does not say who sent it.
   */
  async people(ownKeyId?: string): Promise<JobPerson[]> {
    await this.pull();
    return Promise.all(roomKeys(this.items).filter((k) => k.record.key_id !== ownKeyId).map(async ({ record, domains }) => {
      const domain = await this.sure(record.key_id, domains);
      return { keyId: record.key_id, record, ...(domain ?? domains[0] ? { domain: domain ?? domains[0] } : {}), confirmed: domain !== null };
    }));
  }

  /** The website that lists this key, among those named for it in what was fetched so far, or null. */
  async siteOf(keyId: string, named: string[] = []): Promise<string | null> { return this.sure(keyId, this.named(keyId, named)); }
  /** The websites named for this key in what was fetched so far, after those already known. Nobody has confirmed them. */
  named(keyId: string, had: string[] = []): string[] { return [...new Set([...had, ...(roomKeys(this.items).find((x) => x.record.key_id === keyId)?.domains ?? [])])].slice(0, 8); }
  /** When this key's holder confirmed a work email at `site`, as of what was fetched last, or null. */
  emailAt(keyId: string, site?: string): string | null { return this.emails.find((e) => e.key_id === keyId && e.site === site)?.at ?? null; }
  /** When Cloud last found the sender's website to be its own: as the mailbox was made. */
  siteAt(keyId: string): string | null { return this.sender?.key_id === keyId ? this.sender.at ?? null : null; }
  /** Sends a code to a work email, to show that whoever signs with `keyId` can read it. Only at the website the mailbox was made for. */
  async sendEmailCode(keyId: string, address: string): Promise<void> { await this.email({ key_id: keyId, address }); }
  /** The code from that email. */
  async confirmEmailCode(keyId: string, code: string): Promise<RoomEmail> {
    const r = await this.email({ key_id: keyId, code: code.replace(/\s/g, ""), ...(this.reader ? { reader: roomPostHash(this.reader) } : {}) }) as RoomEmail;
    this.emails = [...this.emails.filter((e) => e.key_id !== r.key_id), r];
    return r;
  }
  private email(b: Record<string, string>): Promise<unknown> {
    return call(this.o.fetch ?? fetch, `${this.api}${JOB_ROOM_API_PATH}/${this.id}/email`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ proof: this.secret, ...b }) }, 1);
  }
  private async sure(keyId: string, domains: string[]): Promise<string | null> {
    return this.sender?.key_id === keyId ? this.sender.site : domains.length ? confirmedDomain(this.o.fetch ?? fetch, this.api, keyId, domains) : null;
  }

  /** VERNOT Cloud's receipts in the room, for jobFile(). */
  receipts(): { of: string; receipt: unknown }[] { return this.items.flatMap((i) => ("receipt" in i ? [{ of: i.of, receipt: i.receipt }] : [])); }

  private get reader(): string | undefined { return this.o.reader?.(this.secret); }
  private get api(): string { return (this.o.apiUrl ?? API).replace(/\/$/, ""); }
  private async pull(): Promise<void> {
    const r = await fetchRoom({ apiUrl: this.o.apiUrl, fetch: this.o.fetch, id: this.id, read: this.read, after: this.after, reader: this.reader });
    this.until = r.expires_at; this.full = r.full;
    this.after = this.seen = r.next; this.sender = r.sender; this.emails = r.emails ?? [];
    for (const { item, at } of r.items) {
      if (!item) continue;
      if ("sealed" in item) this.locked.push({ sealed: item.sealed, at }); else this.take(item, at);
    }
  }
  private take(item: JobRoomItem, at: string): void {
    this.items.push(item);
    if ("event" in item && item.event && typeof item.event === "object") this.times.set(item.event, Date.parse(at));
    if ("receipt" in item && typeof item.of === "string") this.stamped.add(item.of);
  }
  /** Extra private: opens what is locked, once the acceptance is known. True when something came of it. */
  private async unlock(job: Job | undefined): Promise<boolean> {
    if (!job) return false;
    this.key = job.privateKey();
    // Before the acceptance they stay as they are: whether one can be read is known only then.
    if (this.key === undefined && (job.log.offer.body.terms as JobTerms).private) return false;
    const { key } = this;
    let got = false;
    for (const x of this.locked.splice(0)) {
      const item = key ? await openPrivate(key, this.id, x.sealed) : null;
      if (item) { this.take(item, x.at); got = true; } else if (key !== undefined) this.unopened++;
    }
    return got;
  }
  /** What goes further than the record itself is never put in where only the link would lock it. */
  private safe(): void { if (this.key === null) throw new JobRefusedError(WRONG_KEY); }
  /** Only a mailbox that asks for it hears the reader's secret. */
  private asReader<T>(send: (mine: Record<string, string>) => Promise<T>): Promise<T> {
    return send({}).catch((e) => { if (!this.reader || !(e instanceof JobRoomError && e.workEmail)) throw e; return send({ "x-vernot-reader": this.reader }); });
  }
  /** Adds an item and gives the time Cloud took it in. The account that made the room has space in it nobody else can fill, so it says who it is once the rest is full. */
  private async post(plain: JobRoomItem, after?: number, open = false): Promise<number> {
    // With a key that does not fit, our entries go in under the link's key: the other company has to be able to read a dispute.
    const item: JobRoomItem = this.key && !open ? { v: 1, sealed: await lockItem(this.key, this.id, JSON.stringify(plain)) } : plain;
    const body = JSON.stringify({ proof: this.secret, ct: await sealItem(this.id, this.read, item), ...(after === undefined ? {} : { after }) }), headers = { "Content-Type": "application/json" };
    const send = (more: Record<string, string> = {}) => this.asReader((mine) => call<{ n: number; at: string }>(this.o.fetch ?? fetch, `${this.api}${JOB_ROOM_API_PATH}/${this.id}/items`, { method: "POST", headers: { ...headers, ...mine, ...more }, body }));
    const { apiKey } = this.o;
    const r = await send().catch((e) => { if (apiKey && e instanceof JobRoomError && e.code === "room_full") return send({ Authorization: `Bearer ${cleanApiKey(apiKey)}` }).catch(() => { throw e; }); throw e; });
    // Another number means somebody else's entry came before ours, and we have not read it.
    if (r.n === this.seen + 1) this.seen = r.n;
    return Date.parse(r.at);
  }
  /** Puts our own public key in, once. */
  private async introduce(desk: JobDesk): Promise<void> {
    if (roomKeys(this.items).some((k) => k.record.key_id === desk.keyId)) return;
    const domain = this.o.domain === undefined ? undefined : normalizeOwnerDomain(this.o.domain);
    if (domain === null) throw new TypeError("job room: domain must look like acme.com");
    const item: JobRoomItem = { v: 1, key: keyRecordToJson({ ...publicRecord(desk.options.vernot.config.identity), registered_at: "1970-01-01T00:00:00.000Z" }), ...(domain ? { domain } : {}) };
    await this.post(item, undefined, true);
    this.items.push(item);
  }
  /** Receipts are extra: a failed one is tried again next time and never holds a job up. */
  private async stamp(job: Job): Promise<void> {
    if (!this.o.stamper) return;
    for (const e of job.log.events()) {
      if (e.by !== job.role || this.stamped.has(e.hash)) continue;
      const r = await stampAndWait(this.o.stamper, wireBytes(e.envelope), {}).catch(() => null);
      if (r?.status !== "stamped") return;
      const item: JobRoomItem = { v: 1, receipt: r.receipt as Receipt, of: e.hash };
      await this.post(item);
      this.items.push(item);
      this.stamped.add(e.hash);
    }
  }
  /**
   * Signs our statements for the track records and hands in both sides'. Extra, like receipts: it never holds
   * a job up. Either company's account can hand them in, so one of them is enough.
   */
  private async track(desk: JobDesk, job: Job): Promise<void> {
    const v = desk.options.vernot, known = StaticOwn(desk, this.items);
    const all = (await Promise.all(this.items.map(async (i) => ("track" in i ? { track: i.track, f: await readTrack(i.track, known, () => desk.now()) } : null)))).filter((x): x is { track: unknown; f: NonNullable<Awaited<ReturnType<typeof readTrack>>> } => x?.f?.job === job.id);
    for (const what of ["start", "end"] as const) {
      const f = trackFacts(job.state(), job.role, what), had = all.filter((x) => x.f.by === job.role && x.f.what === what).sort((a, b) => a.f.ts - b.f.ts).pop();
      if (!f || (had && had.f.result === f.result)) continue;
      const track = await signTrack(v, f), read = await readTrack(track, known, () => desk.now());
      const item: JobRoomItem = { v: 1, track };
      await this.post(item);
      this.items.push(item);
      if (read) all.push({ track, f: read });
    }
    const todo = all.filter((x) => !this.tracked.has(x.track)).sort((a, b) => Number(a.f.what === "end") - Number(b.f.what === "end") || a.f.ts - b.f.ts).slice(0, 8);
    if (!this.o.apiKey || !todo.length) return;
    try {
      const r = await call<{ results: string[] }>(this.o.fetch ?? fetch, `${this.api}${JOB_TRACK_PATH}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${cleanApiKey(this.o.apiKey)}` }, body: JSON.stringify({ statements: todo.map((x) => x.track) }) });
      this.trackProblem = undefined;
      // One that is refused is handed in again next time: a website may list its key a little later.
      todo.forEach((x, i) => { if (r.results[i] === "ok") this.tracked.add(x.track); else this.trackProblem ??= r.results[i]; });
    } catch (e) { this.trackProblem = e instanceof JobRoomError ? e.code : "no answer"; }
  }
  /**
   * Worker: lets the other company see how the smaller job of a step is going. It shows that job whole, its
   * price too, so nothing is shared unless you call this.
   */
  async shareSubjob(step: string, viewLink: string): Promise<void> {
    if (parseJobLink(viewLink)?.kind !== "view") throw new TypeError("job room: share the smaller job's viewLink, not the link meant for both companies");
    if (!this.jobId) throw new TypeError("job room: call sync() first");
    this.safe();
    await this.pull();
    if (this.subjobs().some((x) => x.step === step && x.link === viewLink)) return;
    const item: JobRoomItem = { v: 1, sub: { step, link: viewLink } };
    await this.post(item);
    this.items.push(item);
  }
  /** Links to smaller jobs shared here. Anyone with the party link can add one: check it with checkSubjob(). */
  subjobs(): { step: string; link: string }[] { return subLinks(this.items); }
  /** Tells Cloud that work has begun in this mailbox, and nothing about it. Extra: it never holds a job up, and is said again next time. */
  private async started(): Promise<void> {
    try {
      await this.asReader((mine) => call(this.o.fetch ?? fetch, `${this.api}${JOB_ROOM_API_PATH}/${this.id}/started`, { method: "POST", headers: { "Content-Type": "application/json", ...mine }, body: JSON.stringify({ proof: this.secret }) }, 1));
      this.begun = true;
    } catch { /* next time */ }
  }
  /** What only your own account sees. It never holds a job up: what is signed counts without it. */
  private async tell(send: () => Promise<unknown>): Promise<boolean> {
    try { await send(); this.accountProblem = undefined; return true; } catch (e) { this.accountProblem = e instanceof JobRoomError ? e.code : "no answer"; return false; }
  }
  /** Tells your own account that one job it asked for is confirmed, or over: which room, nothing about it. Cloud's copy may then go sooner. */
  private async over(apiKey: string, what: "finished" | "ended"): Promise<void> {
    if (this.told.has(what)) return;
    if (await this.tell(() => call(this.o.fetch ?? fetch, `${this.api}${JOB_ROOM_API_PATH}/${this.id}/${what}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${cleanApiKey(apiKey)}` }, body: "{}" }))) this.told.add(what);
  }
  /** The cards in this room: what one company wants to show about the finished job, and who signed it so far. Look before you agree. */
  async cards(desk: JobDesk): Promise<JobCard[]> {
    await this.pull();
    await this.unlock(this.jobId ? desk.jobs.get(this.jobId) : undefined);
    const all = await readCards(this.items.flatMap((i) => ("card" in i ? [i.card] : [])), StaticOwn(desk, this.items), () => desk.now());
    return all.filter((c) => c.facts.job === this.jobId);
  }
  /** Offers the other company a card about this finished job, showing only what you name here. Nothing is public yet. */
  async offerCard(desk: JobDesk, show: CardShow): Promise<string> {
    const people = await this.people(), site = (key: string) => people.find((p) => p.keyId === key && p.confirmed)?.domain;
    const job = this.jobHere(desk), t = job.state().terms, b = site(t.buyer.key_id), w = site(t.worker.key_id);
    const f = cardFacts(job, show, { ...(b ? { buyer: b } : {}), ...(w ? { worker: w } : {}) });
    if (!f) throw new JobRefusedError("a card is for a job that both companies closed: confirmed, or ended early");
    return this.putCard(desk, f);
  }
  /** Signs a card the other company offered. Refused when it says anything your own copy of the job does not. */
  async agreeCard(desk: JobDesk, id: string): Promise<void> {
    const c = (await this.cards(desk)).find((x) => x.id === id);
    if (!c) throw new JobRefusedError("no such card in this room");
    const f = c.facts, own = cardFacts(this.jobHere(desk), { names: !!(f.buyer.name || f.worker.name), title: f.title !== undefined, amount: f.amount !== undefined, steps: f.steps !== undefined }, { ...(f.buyer.domain ? { buyer: f.buyer.domain } : {}), ...(f.worker.domain ? { worker: f.worker.domain } : {}) });
    if (!own || jcs(own) !== jcs(f)) throw new JobRefusedError("this card does not match your copy of the job");
    // The card carries our signature: it may only name websites that list the keys it names.
    for (const p of ["buyer", "worker"] as const) if (f[p].domain && !(await confirmedDomain(this.o.fetch ?? fetch, this.api, f[p].key_id, [f[p].domain]))) throw new JobRefusedError(`${f[p].domain} does not list the ${p}'s key`);
    await this.putCard(desk, f);
  }
  /** A link to a card both signed, that you may put on an invoice or a website. It opens the card and never the job. */
  async shareCard(desk: JobDesk, id: string, o: { apiKey?: string; expiresDays?: number } = {}): Promise<string> {
    const c = (await this.cards(desk)).find((x) => x.id === id), apiKey = o.apiKey ?? this.o.apiKey;
    if (c?.signed.length !== 2) throw new JobRefusedError(c ? "the other company has not agreed to show this" : "no such card in this room");
    if (!apiKey) throw new TypeError("job room: a link to a card needs an apiKey");
    const room = await makeRoom({ ...this.o, apiKey, expiresDays: o.expiresDays ?? 400 }, true);
    await room.post({ v: 1, shared: c.proofs });
    return room.viewLink;
  }
  private jobHere(desk: JobDesk): Job {
    const j = this.jobId ? desk.jobs.get(this.jobId) : undefined;
    if (!j) throw new TypeError("job room: call sync() first");
    return j;
  }
  private async putCard(desk: JobDesk, f: CardFacts): Promise<string> {
    const card = await signCard(desk.options.vernot, f), item: JobRoomItem = { v: 1, card }, [c] = await readCards([card], StaticOwn(desk, this.items), () => desk.now());
    if (!c) throw new Error("job room: the card could not be read back");
    this.safe();
    await this.post(item);
    return c.id;
  }
  private async summarise(job: Job): Promise<void> {
    if (!this.o.apiKey) throw new TypeError("job room: showInDashboard needs your apiKey");
    const body = JSON.stringify({ ...jobSummary(job.state(), job.role), read: this.seen });
    if (body === this.lastSummary) return;
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${cleanApiKey(this.o.apiKey)}` };
    if (await this.tell(() => this.asReader((mine) => call(this.o.fetch ?? fetch, `${this.api}${JOB_ROOM_API_PATH}/${this.id}/summary`, { method: "POST", headers: { ...headers, ...mine }, body })).catch((e) => { if (!(e instanceof JobRoomError && e.code === "summary_off")) throw e; }))) this.lastSummary = body;
  }
}

/** Keys to read a room's events with: the desk's own peers first, then the keys in the room, which only say who signed. */
function StaticOwn(desk: JobDesk, items: JobRoomItem[]): KeyResolver {
  const v = desk.options.vernot, room = new StaticKeyResolver([publicRecord(v.config.identity), ...roomKeys(items).map((k) => k.record).filter((r) => r.key_id !== desk.keyId)]);
  return { resolve: async (id: string) => (await desk.resolver.resolve(id)) ?? room.resolve(id) };
}

/** Makes a room on VERNOT Cloud. Keep room.link: it is the only copy of the key. */
export const createJobRoom = (o: NewRoom): Promise<JobRoom> => makeRoom(o);
type NewRoom = JobRoomOptions & { apiKey: string; /** Days until Cloud deletes the room. Default 90, at most 400. */ expiresDays?: number; /** Your signing key's id. If your account has shown its website is its own, the other company sees that the offer comes from there. */ signer?: string; /** Lets whoever accepts confirm a work email at this website. */ workEmail?: string; /** Shows nothing to whoever has the link until that work email is confirmed. Needs `workEmail` and `reader`. */ hidden?: boolean };
async function makeRoom(o: NewRoom, card = false): Promise<JobRoom> {
  const party = b64url(crypto.getRandomValues(new Uint8Array(32))), secret = await roomPostSecret(party);
  if (o.hidden && !(o.workEmail && o.reader)) throw new TypeError("job room: a hidden one needs a work email, and a key this program holds itself");
  const r = await call<{ id: string }>(o.fetch ?? fetch, `${(o.apiUrl ?? API).replace(/\/$/, "")}${JOB_ROOM_API_PATH}`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${cleanApiKey(o.apiKey)}` },
    body: JSON.stringify({ post_hash: roomPostHash(secret), expires_days: o.expiresDays ?? 90, ...(card ? { card: true } : { ...(o.signer ? { signer: o.signer } : {}), ...(o.workEmail ? { work_email: o.workEmail } : {}), ...(o.hidden ? { reader: roomPostHash(o.reader!(secret)) } : {}) }) }),
  });
  if (!isLinkId(r.id)) throw new JobRoomError("Cloud returned a bad id", 502);
  return new JobRoom(r.id, party, await roomReadKey(party), secret, o);
}
/** Opens a room from the link both companies share. Also how you open your own again after a restart. */
export async function joinJobRoom(link: string, o: JobRoomOptions = {}): Promise<JobRoom> {
  const p = parseJobLink(link);
  if (!p) throw new TypeError("job room: that is not a job link");
  if (p.kind === "view") throw new TypeError("job room: this link is read only. Ask for the link meant for both companies");
  return new JobRoom(p.id, p.key, await roomReadKey(p.key), await roomPostSecret(p.key), o);
}
/** Deletes a room your account made, for both companies. The records each side saved are not touched. */
/** `after`: the last entry you read (SyncReport.seen). If something came in since, nothing is deleted and it throws `news`. */
export async function deleteJobRoom(o: { apiKey: string; id: string; after?: number; apiUrl?: string; fetch?: Fetch }): Promise<void> {
  if (!isLinkId(o.id)) throw new TypeError("job room: bad id");
  await call(o.fetch ?? fetch, `${(o.apiUrl ?? API).replace(/\/$/, "")}${JOB_ROOM_API_PATH}/${o.id}${o.after === undefined ? "" : `?after=${o.after}`}`, { method: "DELETE", headers: { Authorization: `Bearer ${cleanApiKey(o.apiKey)}` } });
}
export const isJobHash = (x: unknown): x is string => typeof x === "string" && HEX64.test(x);
