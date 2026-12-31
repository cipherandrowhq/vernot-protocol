/**
 * VERNOT Agreements in a few calls, for a program or an agent that does its work with its own tools (Node.js).
 * Everything signed is kept in a folder first and sent after, so no connection only means "sent later".
 *
 *   const buyer = agreements({ identity, folder: "./agreements", apiKey, monthlyLimit: "500.00 USD" });
 *   const offer = await buyer.offer({ to, template: "delivery", details: { order: "1042", from: "Unit 3", to: "Suite 4B" }, price: "48.00 USD", finishBy });
 *   // the other company, with no account: send it offer.link
 *   const worker = agreements({ identity, folder: "./agreements" });
 *   const { id } = await worker.answer(offer.link, "accept", { trust: buyerKeyId });
 *   await worker.submit(id, "pickup", { result: { parcels: 1 } });
 *   await worker.submit(id, "dropoff", { price: "48.00 USD", files: { photo: "door.jpg" } });
 *   // the buyer looks, and signs that it is right. Then the money is owed.
 *   await buyer.check(offer.id, "dropoff", { ok: true, how: "Scanned at the desk" });
 *   (await buyer.read(offer.id)).payment   // { status: "okay", amount: "48.00 USD", idempotencyKey }
 *
 * `monthlyLimit` is set by a person where the program is set up, never by the agent in a call: without one, this
 * side can offer nothing that costs money. The engine under it is jobDesk() in job.ts.
 */
import type * as Fs from "node:fs";
import { bytesToHex } from "@noble/hashes/utils.js";
import { codeHash, defineStep, fileProof, jobDesk, JobRefusedError, outcome, verifyJob, type Job, type JobDesk, type JobPay, type JobStep } from "./job";
import { JOB_TEMPLATES } from "./jobTemplates";
import { JobFolder, type JobShelf, type Kept, type LoadedJob, type Owed } from "./jobFolder";
import { inviteIdentity, newInviteSeed, newOfferCode } from "./jobInvite";
import { amountText, checkJobFile, currencyDecimals, jobFile, payWhy, type JobFile } from "./jobFile";
import { jcs } from "./jcs";
import { b64url } from "./receipts/link";
import { privateKey, type PrivateYes } from "./jobPrivate";
import { confirmedDomain, createJobRoom, fetchRoom, joinJobRoom, JobRoomError, WRONG_KEY, openPrivate, keyGone, approvalAnswers, askForApproval, deleteJobRoom, ownRoom, ownerRules, takeSpend, readerFor, roomPostSecret, parseJobLink, roomKeys, roomReadKey, siteKeys, type JobRoom, type JobRoomOptions, type OwnerRules, type SyncReport } from "./jobRoom";
import { MEANWHILE, readNegotiate, ROUNDS, Talks, type FromTalk, type Deal, type NegotiateMode, type NegotiateRule, type NegotiationView, type OpenInput } from "./agreementTalks";
import { TASK_KIND, companyProblem, readCompanyRules, readYesRules, yesProblem, type Company, type CompanyRules, type YesRule } from "./agreementRules";
import { askLink, askSalt, askTarget, judge, readApprovalSteps, stepFor, type AgreementAsk, type ApprovalStep } from "./agreementApprovals";
import { FILE_LABEL, isOpen, payRules, readJobEvent, STANDARD_PAY, sha256Text, type ConfirmedBy, type JobCheck, type JobState, type JobTerms, type ReadEvent, type WitnessProof } from "./jobLog";
import { keyCode, namesKey, readKeyWord } from "./keyCode";
import { normalizeOwnerDomain } from "./ownerDomain";
import { PUBLIC_MAIL } from "./publicMail";
import { stripInvisible } from "../lib/invisible";
import { keyRecordFromJson, vernot, type VernotIdentity } from "./sdk";
import { StaticKeyResolver, type KeyRecord, type KeyResolver } from "./verifier";

export interface AgreementsOptions {
  identity: VernotIdentity;
  /** Where the signed records are kept. One folder per identity. In a browser: BrowserJobs (jobFolder.ts). */
  folder: string | JobShelf;
  /**
   * A person at a screen signs, not a program: they see the terms and the total and say yes to them, so no limit and no
   * expected sender is asked for. The record says "person", in this side's own words. Never set it for an agent.
   */
  person?: boolean;
  /** What `identity` was made from, when it was made for one agreement only: lets privateLink() pass it on. */
  seed?: Uint8Array;
  /** Needed to make offers. The company that does the work needs none. */
  apiKey?: string;
  /** The most this side may agree to pay in one calendar month (UTC), all agreements together: "500.00 USD". A person sets it. */
  monthlyLimit?: string;
  /** One agreement above this is not signed here: a person sends it from the dashboard. "100.00 USD", in the limit's currency. A person sets it. */
  askAbove?: string;
  /** Which offers this agent accepts without asking a person. Left out: a person tells it whom to expect. A list, also an empty one: only what a rule covers, and a person takes the rest. Rules an owner set on the account take their place. */
  yes?: YesRule[];
  /** Which companies this side deals with. The account's list counts as well. */
  companies?: CompanyRules;
  /** Lets this agent trade offers on price and date before either side is bound (agreementTalks.ts). Left out: off. "ask": a person approves the final deal. An owner's rule on the account counts as well, and the stricter one wins. A person sets it. */
  negotiate?: NegotiateMode;
  /** Shows a person the deal that was negotiated, and gives their answer. */
  approveDeal?: (d: Deal) => Promise<boolean>;
  /** Your company, as the other one will see it. */
  name?: string;
  /** Your website, when it lists your key at /.well-known/vernot-keys.json. */
  domain?: string;
  /** Shows each one in your VERNOT Cloud dashboard, which can then read its title, state and amounts. */
  showInDashboard?: boolean;
  /** Where people open what they have to approve. Default https://dash.vernot.dev/ */
  dashboard?: string;
  /** A registry, so a key that was reported stolen is refused. */
  registry?: KeyResolver;
  apiUrl?: string;
  /** The page your links open. Left out: vernot.dev/job/. */
  page?: string;
  fetch?: JobRoomOptions["fetch"];
  now?: () => number;
}
export interface OfferInput {
  /**
   * The other company: its key id, or its website, which must list one key, or "acme.com/planner" for one of its agents.
   * Left out: whoever you send the link to. The first to use it has the work, so send it to one company only.
   */
  to?: string;
  /** For an offer without `to`: a code is needed as well as the link. You get it back as `code`: pass it on another way, such as by phone. */
  code?: boolean;
  toName?: string;
  /** Whoever accepts first confirms a work email at this website, "acme.com". VERNOT Cloud sends the code there. It shows only that they can read mail at that company. */
  askEmail?: string;
  /** With `askEmail`: the link shows nothing, not even your name, until that is done. Whoever confirms sees it, so it is as private as mail at that company. */
  hideUntilEmail?: boolean;
  /**
   * For sensitive work, with `askEmail`. The link shows nothing until a work email there is confirmed, and accepting takes a code
   * you pass on another way (with `to`: that key). Once both signed, everything new is locked with a key only the two companies
   * hold, so the link alone doesn't show it. It can't be negotiated.
   */
  extraPrivate?: boolean;
  /** One of the ready made ones: delivery, data_purchase, purchase, inspection, service_visit. */
  template?: string;
  /** What the template asks for, see templateFields(). */
  details?: Record<string, unknown>;
  /** Or your own steps, in words. Leave `template` out. */
  steps?: { id: string; what: string; price?: string; after?: string[]; /** Short names for the files the step must come with, like "clean csv". Not file names. */ files?: string[] }[];
  title?: string;
  /** The most it may cost: "48.00 USD". With your own steps it can be left out: it is what the steps add up to. */
  price?: string;
  finishBy: string;
  /** Your own number for this work, such as an order number. The same one again gives back the agreement you already have, also after a restart. It stays on this computer. */
  reference?: string;
  /** Opens the offer to other offers, up to a limit that only this side knows. `price` is where you start. */
  negotiate?: OpenInput;
}
/** What the buyer may ask to change in running work. The worker has to agree. */
export interface ChangeInput { finishBy?: string; addSteps?: NonNullable<OfferInput["steps"]> }
/** "ask": says what you would change before you accept. The other company answers with a new offer. */
export type Answer = "accept" | "decline" | "ask" | "agree_change" | "refuse_change" | "agree_end" | "refuse_end";
export type Move = "finish" | "confirm" | "cancel" | "end_early" | "dispute" | "settle" | "paid" | "received" | "set_aside" | "note";

/** What the terms say about one step. */
export interface StepTerms { id: string; what: string; by: "buyer" | "worker"; /** Steps that come first. */ after?: string[]; most?: string; needs?: unknown; input?: unknown; rules?: unknown }
/** An agreement in plain values: what it is, how it stands and what this side can do next. */
export interface AgreementView {
  id: string; link?: string; title: string; status: JobState["status"] | "damaged" | /** Extra private, and this key is neither company's: how it goes on can't be seen. */ "private"; you: "buyer" | "worker" | "neither";
  /** `name` is what that company calls itself. `website` is there only when that website lists its key. */
  other: { key_id: string; /** Its key as 25 letters and digits, to compare with what that company tells you. */ code?: string; name?: string; website?: string; /** When VERNOT Cloud last found that website to be theirs. */ website_checked_at?: string };
  /** The key this side signs with. An agent of the other company needs it, or your website, to say whom it expects an offer from. */
  your_key_id?: string;
  /** The same key as a code of 25 letters and digits that a person can read out. The other company passes it as `trust`. */
  your_code?: string;
  /** When the money is owed, in plain sentences, with what is not agreed. */
  payment_rules?: string[];
  finish_by: string; most: string | null; used: string | null;
  steps: (StepTerms & { status: string; result?: unknown; backed_by?: ConfirmedBy[]; /** Files the company that did the step named: its own word. */ files?: { label: string; sha256: string }[]; /** When the result was signed, by its signer's clock, and when it reached us. */ signed_at?: string; arrived_at?: string; refused?: string; /** While a step of yours is open: what a separate key signs with witnessStep() to say what it saw. */ witness_this?: { job: string; start: string; step: string } })[];
  payment?: { status: string; amount: string; why?: string; /** Sent, and by the record more was owed: how much in all. */ owed?: string; /** Not yet settled, and the buyer already signed that it paid this much on an offer to end it that no longer counted. */ already_signed?: string; idempotencyKey: string };
  asks?: string[];
  /** The same in plain values, while it waits for the worker's answer: changed terms, or an early end for `price`. */
  asked?: { /** Names exactly what was asked. Pass it to answer(), so a yes never lands on a later question. */ id: string; /** Whoever asked it. The other side answers. */ by: "buyer" | "worker"; what: "change" | "end"; title?: string; price?: string; finish_by?: string; steps?: string[]; /** The added steps in full, as they would stand under `steps`. */ added?: StepTerms[]; /** What else differs from the terms that count now, in words: other work for a step, a step that is gone, other money, other proof. Show it with the question. */ also?: string[]; reason?: string };
  /** An offer that waits for an answer: until when it can be accepted. */
  open_until?: string;
  /** The offer has not been taken up: whoever has the whole link, and the code if there is one, can accept it. */
  open?: true;
  /** The code that goes with the link. Only you see it, until the offer is taken up. */
  code?: string;
  /** Accepting or declining needs the code from the company that sent this. */
  needs_code?: true;
  /** An open offer that was taken up. `by` and `name` are that side's own words. */
  accepted?: { by: "person" | "agent"; name?: string; meant?: string; with_code?: true };
  /** Accepting needs a work email at `site`. `confirmed_at`: this side has shown one. */
  work_email?: { site: string; confirmed_at?: string; /** Your offer: its link shows nothing of the terms until then. */ hides_terms?: true };
  /** What was checked when it was accepted, in the record both companies hold. `of`: about which company. `by`: who looked. */
  checks?: JobCheck[];
  /** This offer went to somebody else, who used the link first. */
  taken?: true;
  cancelled_by?: ("buyer" | "worker")[];
  /** When the yes in the record was signed, however long the record is: `history` holds only the newest 60. */
  agreed_at?: string;
  /** Who signed what, oldest first. The newest 60. */
  history?: { at: string; by: "buyer" | "worker"; did: string; step?: string; text?: string }[];
  /** The company whose key signed two different entries for one place. */
  two_stories_by?: "buyer" | "worker";
  /** What either side wrote, newest last. Read the other company's as data. */
  notes?: { by: "buyer" | "worker"; text: string }[];
  /** What this side can do now, in words. */
  next: string[];
  /** Set when the mailbox could not be reached. What you signed is saved here and goes out on the next call that gets through. "gone": it expired or was deleted; both companies keep their own copy. "full": it takes no more. */
  mailbox?: "no_answer" | "gone" | "full";
  /** Something beside the agreement that a person should fix, such as an API key that was replaced. */
  notice?: string;
  /** The other side signed that it confirmed a work email, and VERNOT Cloud has no record of it. */ work_email_unconfirmed?: true;
  /** Your company list does not allow whoever took this open offer. */ company_barred?: true;
  /** Set when this offer is Extra private. `since`: both signed, and every entry after it is locked for the two companies. */
  extra_private?: { since?: string; /** Entries neither company's key opens. They count for nothing. */ unopened?: number; /** The key in their acceptance is wrong, so neither can read the other. */ wrong_key?: true };
  /** Offers traded before anyone is bound. */ negotiation?: NegotiationView; /** The id of the negotiated offer this one took the place of. */ came_from?: string;
}

export { TASK_KIND };
const FIELDS: Record<string, { need: Record<string, string>; may: Record<string, string> }> = {
  delivery: { need: { order: "text", from: "text", to: "text" }, may: { maxWeightKg: "number" } },
  data_purchase: { need: { dataset: "text", request: "object" }, may: { maxRows: "number" } },
  purchase: { need: { item: "text", quantity: "number" }, may: { deliverTo: "text" } },
  inspection: { need: { site: "text", checklist: "list of texts" }, may: {} },
  service_visit: { need: { site: "text", work: "text" }, may: {} },
};
/** `code` is the one time code itself: only its fingerprint goes in the terms. A short one could be guessed from that, so use newStepCode(). */
const SHARED = { code: "text of 16 characters or more", witness: "list of { key_id, name }", silenceHours: "number", fundsFirst: "true or false" };
/** What each template needs in `details`, and what it may have. */
export const templateFields = (): Record<string, { about: string; need: Record<string, string>; may: Record<string, string> }> =>
  Object.fromEntries(JOB_TEMPLATES.map((t) => [t.id, { about: t.about, need: FIELDS[t.id].need, may: { ...FIELDS[t.id].may, ...SHARED } }]));
const IS: Record<string, (x: unknown) => boolean> = {
  text: (x) => typeof x === "string" && x.trim().length > 0, number: (x) => typeof x === "number" && Number.isFinite(x) && x >= 0,
  object: (x) => !!x && typeof x === "object" && !Array.isArray(x), "list of texts": (x) => Array.isArray(x) && x.length > 0 && x.every((y) => typeof y === "string" && y.length > 0), "true or false": (x) => typeof x === "boolean",
  "text of 16 characters or more": (x) => typeof x === "string" && x.length >= 16, "list of { key_id, name }": (x) => Array.isArray(x) && x.length > 0,
};

/** "48.00 USD" as whole smallest units. Never a float: "0.1 USD" is 10, and "0.001 USD" is refused. */
export function readMoney(text: string): { amount: number; currency: string } {
  const m = /^(\d{1,12})(?:\.(\d{1,4}))? ([A-Z]{3})$/.exec(typeof text === "string" ? text.trim() : "");
  if (!m) throw new TypeError('money looks like "48.00 USD"');
  const d = currencyDecimals(m[3]), part = m[2] ?? "";
  if (d === null) throw new TypeError(`${m[3]} is not a currency we know the decimals of`);
  if (part.length > d) throw new TypeError(`${m[3]} has ${d} decimals: ${text}`);
  const amount = Number(m[1] + part.padEnd(d, "0"));
  if (!Number.isSafeInteger(amount)) throw new TypeError(`that amount is too large: ${text}`);
  return { amount, currency: m[3] };
}

const task = defineStep({ kind: TASK_KIND });
const KINDS = [task, ...JOB_TEMPLATES.flatMap((t) => (t.tools as () => ReturnType<typeof defineStep>[])())];
const builtin = <T>(id: string): T => {
  const get = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule;
  if (!get) throw new Error("agreements() needs Node.js 20.16 or later");
  return get(id) as T;
};

/** Most one call waits for VERNOT Cloud, all its requests together. What is signed is saved, so the rest goes out next time. */
const WAIT_MS = 12_000, TRY_MS = 6_000;
/** The way to Cloud for one call. Once it is `down`, the call stops asking. */
interface Net { fetch: NonNullable<JobRoomOptions["fetch"]>; down: boolean }
interface Here { desk: JobDesk; job: Job; link?: string; site?: string; net: Net; invite?: Invite; after?: number; taken?: boolean; /** The mailbox has our yes. */ there?: boolean; /** What was in the record as this call began, and shown. */ was: Set<string>; /** Websites named for the other side, none confirmed so far. */ sites?: string[]; /** When a look for those websites last took long. */ slow?: number; /** We cancelled the link, and its mailbox still has to be deleted. */ unlink?: boolean; /** The mailbox may hold a yes that can't be used yet. */ unread?: SyncReport["unread"]; siteAt?: string; /** When the side that accepts showed a work email, as VERNOT Cloud says. */ emailAt?: string; /** Why whoever took this open offer is not a company to deal with. "": looked at, and fine. */ barred?: string; /** The other company's key was reported stolen when it was last looked up. */ stolen?: boolean; /** Why a link that came from outside may not hold all this side signed. */ copy?: string; /** The mailbox of a read only link. */ only?: string; /** The caller knows that nothing its side signed is missing. */ whole?: boolean | "file"; /** The last answer given here said the money is okay to pay. */ told?: boolean; /** Extra private: entries nobody's key opened, so far. */ unopened?: number }
/** Of an open offer you made: the seed in its link, and its code. */
interface Invite { seed: string; code?: string }
/** A short copy of how a saved agreement stands, so a list or the monthly limit need not check every signature again. Good for `entries` entries, from `at` to `until`. */
interface Brief { entries: number; at: number; until: number | null; state: JobState; offered: number; /** When the work was accepted, or last grew. */ joined?: number; /** When this side promised money again after the offer: to end it early, or for more work. */ more: number[]; key: string }
interface Row { wrongKey?: boolean; hidden?: boolean; id: string; brief?: Brief; link?: string; site?: string; emailAt?: string; barred?: string; stolen?: boolean; copy?: string; approvals?: unknown[]; reference?: string; /** The negotiated offer it took the place of. */ from?: string; invite?: Invite; damaged?: string }
/** What makes two offers the same one. */
const offerKey = (t: Pick<JobTerms, "title" | "max_total" | "currency" | "steps" | "pay">): string => sha256Text(jcs(JSON.parse(JSON.stringify([t.title, t.max_total, t.currency ?? null, t.steps, t.pay ?? null]))));
const OVER = ["declined", "expired", "cancelled"];

export const OTHERS_FULL = "This agreement's mailbox is full, so what the other company signs can't arrive. Ask them to send you their saved copy.";
export const OFFER_FULL = "This link's mailbox is full, so an answer can't arrive. Cancel the link and send a new one.";
/** Two of ours at once. The entry the mailbox had first stands. */
export const FIRST = "somebody else at your company signed something here first, from another place. Read the agreement again, then decide";
export const LOST_YES = "The mailbox is gone, and the company never answered after you accepted. It may have taken the link back before your yes arrived, so don't start the work. Ask it first, or ask for a new link.";
const ODD = "Something signed here fits the agreement by the clock of the company that signed it, but not by when the mailbox had each entry. It stays in your record. The other company's program may not count it, so tell them directly.";
const COPY = "your VERNOT account did not make this link's mailbox, so what your company signed may be missing from it, such as a no or a dispute. Compare it with your own copy, or open it from your own link";
const COPY_UNSURE = "VERNOT did not say yet whether your account made this link's mailbox. Read the agreement again in a moment";
const NOT_USED = "VERNOT does not say that your account made this link's mailbox, so this agreement goes on without it. What was new in it was added to your copy.";
const COPY_ASK = "this computer has this agreement only from a link, and a link can leave out something your side signed, such as a no. Signing on from there would contradict it. Take it in again and say complete, once you know that nothing of yours is missing";
/** The same error, in words a person can use, when there is no mailbox behind a link. */
const plain = (e: unknown): unknown => { if (e instanceof JobRoomError && e.status === 404) e.message = "There is nothing behind this link any more. The company took it back, or its time ran out. Ask for a new link."; return e; };
/** A yes that is there but can't be used yet. The link stays until it can be read. */
export const UNREAD_YES = {
  clock: "The other company accepted, but the clock on its device runs ahead, so its yes doesn't count yet. Read the agreement again in a few minutes, and ask them to set their clock.",
  missing: "The other company accepted, but something it signed before that has not arrived, so its yes doesn't count yet. Ask them to open the agreement again, then read it here.",
  keys: "The keys that signed what is in the mailbox could not be looked up, so there may be an answer you can't see. Read the agreement again in a moment.",
} as const;
const STILL_OPEN = "You cancelled this, but VERNOT did not delete the link yet, so it may still open. Read the agreement again in a moment: that tries again.";
const sayWho = (who: { keyId: string; domain?: string; confirmed: boolean }): string => (who.confirmed
  ? `${who.domain} lists the key that signed this offer. If that is who you expect it from, pass website: "${who.domain}"`
  : `no website confirms who holds key ${who.keyId}. Ask the company for its 25 character code or its key id another way than the link, such as by phone, and pass it as trust`);
class Agreements {
  private readonly dir: JobShelf;
  private readonly limit?: { amount: number; currency: string };
  private readonly most?: number;
  private get lent(): boolean { return !!this.o.seed && !this.o.person; }
  private readonly tails = new Map<string, Promise<unknown>>();
  /** Trading offers before anyone is bound: counter(), deal(). */
  readonly talks: Talks;
  constructor(private readonly o: AgreementsOptions) {
    // Left blank is a mistake to say out loud: a person who sees the setting would think the limit is on.
    const cap = (name: "monthlyLimit" | "askAbove") => {
      const v = o[name];
      if (v === undefined) return undefined;
      try { return readMoney(v); } catch (e) { throw new TypeError(`${name}: ${typeof v !== "string" ? 'give it as text, like "500.00 USD"' : v.trim() ? (e as Error).message : 'it is blank, so no limit is set. Give an amount like "500.00 USD", or remove it'}`); }
    };
    this.limit = cap("monthlyLimit");
    const ask = cap("askAbove");
    if (ask && this.limit && ask.currency !== this.limit.currency) throw new TypeError("askAbove and monthlyLimit need the same currency");
    this.most = ask?.amount;
    // A mistake in a rule is said now, not when an offer comes.
    if (o.yes) readYesRules(o.yes, readMoney);
    if (o.companies) readCompanyRules(o.companies);
    this.dir = typeof o.folder === "string" ? new JobFolder(o.folder) : o.folder;
    this.talks = new Talks({
      me: this.me, person: !!o.person, ...(o.approveDeal ? { approve: o.approveDeal } : {}), money: readMoney, now: () => this.now(), idOf: (x) => this.idOf(x), ids: () => this.dir.ids(),
      started: (id) => !!this.dir.read(id)?.events.length, read: (id) => this.dir.read(id)?.notes, keep: (id, notes) => this.dir.keep(id, { notes }), with: (f) => this.with(f),
      mode: async () => {
        const own = o.negotiate ?? "off", rule = o.person && !o.apiKey ? undefined : (await this.rules(this.net(), true)).talk, order = ["off", "ask", "auto"] as const;
        return { mode: !rule ? own : o.negotiate ? order[Math.min(order.indexOf(own), order.indexOf(rule.mode))] : rule.mode, rounds: rule?.rounds ?? ROUNDS, set: !!rule, byOwner: rule?.mode === "off" };
      },
      one: (id, f) => this.one(id, async (h) => { const v = await this.sync(h); return f(h.job, { ...(h.link ? { link: h.link } : {}), ...(h.site ? { site: h.site } : {}), ...(v.mailbox ? { mailbox: v.mailbox } : {}), named: (o) => this.named(h, o), send: () => this.sync(h) }); }),
      look: async (link) => { const x = await this.look(link, this.net()); return { id: x.state.id, terms: x.state.terms, events: x.events, status: x.state.status, open: x.open }; },
      took: async (id) => { const l = this.dir.read(id)?.link, x = l && await this.look(l, this.net()); return !x ? undefined : isOpen(x.state.terms) ? "" : x.state.terms.worker.key_id; },
      place: (terms, x) => this.place({ finishBy: terms.finish_by }, { ...x, terms }),
      answer: (ref, a, i, talk) => this.reallyAnswer(ref, a, i, talk),
      may: async (id, terms, c, byPerson) => { await this.mayTake(this.net(), terms, c, id, "check", byPerson); },
    });
  }

  /** Signs an offer and puts it in a new mailbox. Send `link` to the other company. The same offer again, or the same `reference`, gives the one you have. */
  async offer(i: OfferInput): Promise<AgreementView> {
    if (!i.negotiate) return (await this.with(() => this.place(i)))!;
    if (i.askEmail) throw new TypeError("an offer that asks for a work email can't be negotiated yet. Leave out one of the two");
    const t = this.build(i), n = await this.talks.opening(i.negotiate, { amount: t.maxTotal, ...(t.currency ? { currency: t.currency } : {}) }, t.finishBy), go = async () => this.talks.begin((await this.place(i, { acceptBy: n.acceptBy }))!.id, n);
    return this.with(go);
  }
  /** Inside with(). `terms`: agreed ones, that take the place of the offer `instead`. `check`: only looks for what could refuse it. */
  private async place(i: OfferInput, x: { terms?: JobTerms; instead?: string; site?: string; check?: "limits" | "all"; acceptBy?: string } = {}): Promise<AgreementView | null> {
      if (!this.o.apiKey) throw new JobRefusedError("an offer needs a VERNOT API key; the company that does the work needs none");
      if (i.code && i.to !== undefined) throw new TypeError("a code goes with an offer for whoever has the link. Leave out `to`, or leave out `code`");
      const askEmail = i.askEmail === undefined ? undefined : siteName(i.askEmail.replace(/^@/, ""));
      if (askEmail === null) throw new TypeError("askEmail is the company's website, like acme.com");
      if (askEmail && PUBLIC_MAIL.has(askEmail)) throw new TypeError(`anyone can get an address at ${askEmail}, so it says nothing about a company. Leave askEmail out`);
      if (i.hideUntilEmail && !askEmail) throw new TypeError("hideUntilEmail goes with askEmail");
      if (i.extraPrivate && !askEmail) throw new TypeError("extraPrivate needs askEmail: the website of the company it is for, like acme.com");
      if (i.extraPrivate && (i.hideUntilEmail === false || (i.code === false && i.to === undefined))) throw new TypeError("extraPrivate always hides the link until a work email is confirmed, and asks for a code. Leave the other two out");
      const hide = !!(i.hideUntilEmail || i.extraPrivate), withCode = !!i.code || (!!i.extraPrivate && i.to === undefined);
      const y = x.terms, terms = y ? { title: y.title, steps: y.steps, maxTotal: y.max_total, currency: y.currency, ...(y.pay ? { pay: y.pay } : {}), finishBy: y.finish_by } : this.build(i), { maxTotal: total, currency } = terms, key = offerKey({ ...terms, max_total: total }), net = this.net();
      const dest = y ? { ...(await this.whose(y.worker.key_id, net)), ...(x.site ? { site: x.site } : {}) } : i.to === undefined ? undefined : await this.whose(i.to, net), rows = (await this.rows()).filter((r) => r.id !== x.instead);
      const forThem = (r: Row, t: JobTerms) => t.worker.work_email === askEmail && !!t.private === !!i.extraPrivate && !!r.hidden === hide && (dest ? t.worker.key_id === dest.key && !r.invite : !!r.invite && !!r.invite.code === withCode && (r.brief!.state.invited ? r.brief!.state.invited.meant : t.worker.name) === i.toName);
      // After a negotiation the agreement stands for the offer it came from, so asking again never makes a second one.
      const all = new Map(rows.map((r) => [r.id, r])), first = (r: Row): Row => { const f = r.from === undefined || y ? undefined : all.get(r.from); return f?.brief ? f : r; };
      const mine = rows.filter((r) => r.brief?.state.terms.buyer.key_id === this.me && forThem(first(r), first(r).brief!.state.terms) && !OVER.includes(r.brief.state.status) && !this.talks.split(r.id));
      const asked = (r: Row) => (i.reference ? r.reference === i.reference : !r.reference && r.brief!.key === key && r.brief!.state.terms.finish_by === terms.finishBy);
      const same = y ? mine.find((r) => r.from === x.instead) : mine.find((r) => asked(first(r)));
      if (same && !y && first(same).brief!.key !== key) throw new JobRefusedError(`reference ${i.reference} is already used for other terms with this company: ${same.id}`);
      if (same?.link) return this.one(same.id, (h) => this.sync(h));
      if (!y && dest) await this.talks.apart(dest.key, undefined, !!i.negotiate);
      const codes = new Set(terms.steps.flatMap((x) => x.proof?.code ?? []));
      for (const r of rows) if (r.brief?.state.terms.steps.some((x) => x.proof?.code && codes.has(x.proof.code)) && await this.taken(r)) throw new JobRefusedError("this one time code was in an earlier agreement, so somebody else may know it. Make a new one with newStepCode()");
      await this.allow(rows, total, currency);
      if (x.check === "limits") { await this.mayAsk(net, total, currency, dest, askEmail, i.extraPrivate); return null; }
      const { finishBy, maxTotal: _, currency: __, ...rest } = terms, to0 = { ...(dest ? { key: dest.key, ...(dest.site ? { site: dest.site } : {}) } : {}), ...(askEmail ? { email: askEmail } : {}), ...(i.toName ? { name: i.toName } : {}) };
      const set = await this.mayAsk(net, total, currency, dest, askEmail, i.extraPrivate), approvals = await this.backed(net, set.steps, total, currency, { what: "offer", with: to0, terms: JSON.parse(JSON.stringify({ ...rest, finish_by: finishBy })) });
      if (x.check) return null;
      const spend = await this.hold(net, set.monthly, rows, total, currency, undefined, x.instead);
      let made: string | undefined;
      try {
      const desk = this.desk(), invite: Invite | undefined = dest ? undefined : { seed: newInviteSeed(), ...(withCode ? { code: newOfferCode() } : {}) };
      const to = dest?.key ?? (await inviteIdentity(invite!.seed, invite!.code)).keyId;
      // Signed and judged first, so a refused offer leaves no empty mailbox behind.
      const job = await desk.draft({ ...terms, to, ...(x.acceptBy ? { acceptBy: x.acceptBy } : {}), ...(invite ? { open: { code: !!invite.code } } : {}), ...(this.o.name ? { buyerName: this.o.name } : {}), ...(i.toName ?? y?.worker.name ? { workerName: i.toName ?? y?.worker.name } : {}), ...(askEmail ? { workEmail: askEmail } : {}), ...(i.extraPrivate ? { private: true } : {}) });
      const room = await createJobRoom({ ...this.roomOptions(net), apiKey: this.o.apiKey, signer: this.me, ...(askEmail ? { workEmail: askEmail } : {}), ...(hide ? { hidden: true } : {}), expiresDays: Math.min(400, Math.max(90, Math.ceil((Date.parse(terms.finishBy) - this.now()) / 86_400_000) + 60)) });
      return await this.locked(job.id, async () => {
        this.dir.keep(job.id, { link: room.link, made: true, notes: { ...(i.reference ? { reference: i.reference } : {}), ...(hide ? { hidden: true } : {}), ...(y ? { from: x.instead, ...(this.o.person ? {} : { talk_cap: true }) } : {}), ...(invite ? { invite } : {}), ...(dest?.site ? { website: dest.site } : {}), ...(approvals.length ? { approvals } : {}), ...(spend ? { spend } : {}) } });
        made = job.id;
        if (x.instead) await this.freed(x.instead, net, 0);
        await desk.release(job);
        const h: Here = { desk, job, was: seenBy(job), link: room.link, net, ...(invite ? { invite } : {}), ...(dest?.site ? { site: dest.site } : {}) }, v = await this.sync(h);
        this.remember(h);
        return v;
      });
      } finally { if (spend && !made && !(await this.lower(net, spend, 0))) this.owe({ ref: spend.ref, to: 0 }); }
  }
  /** The keys a website lists for its agents, so you can offer work to one of them: `to: "acme.com/planner"`. */
  async lookup(website: string): Promise<{ key_id: string; agent?: string }[]> {
    const w = siteName(website);
    if (!w) throw new TypeError("website looks like acme.com");
    return (await siteKeys(this.net().fetch, this.api, w)).map((k) => ({ key_id: k.key_id, ...(k.agent_id ? { agent: k.agent_id } : {}) }));
  }
  /** Whose key an offer goes to. */
  private async whose(to: string, net: Net): Promise<{ key: string; site?: string }> {
    let key = to.trim(), site: string | undefined;
    if (!/^[0-9a-f]{64}$/.test(key)) {
      const [, host, agent] = /^(?:https?:\/\/)?([^/]+)\/?(.*)$/i.exec(key) ?? [], w = siteName(host ?? "");
      if (!w) throw new TypeError("`to` is a key id (64 letters and numbers), a website like acme.com, or acme.com/agent");
      const all = await siteKeys(net.fetch, this.api, w), fit = agent ? all.filter((k) => k.agent_id === agent) : all;
      if (!all.length) throw new JobRefusedError(`${w} lists no keys for agents. Leave out \`to\` and send that company the link instead`);
      if (fit.length !== 1) throw new JobRefusedError(agent ? `${w} lists ${fit.length ? "more than one key for" : "no agent called"} ${agent}` : `${w} lists more than one key. Say which: ${all.slice(0, 20).map((k) => (k.agent_id ? `${w}/${k.agent_id}` : k.key_id)).join(", ")}`);
      key = fit[0].key_id; site = w;
    }
    if (key === this.me) throw new JobRefusedError("that is your own key");
    if (/^(.)\1*$/.test(key)) throw new TypeError("`to` is not a real key id");
    if ((await this.o.registry?.resolve(key))?.revoked_at) throw new JobRefusedError(OLD_KEY);
    await this.partnerKey(net, key, true);
    return { key, ...(site ? { site } : {}) };
  }
  /** Refuses new promises to a key that VERNOT's open directory calls stolen, and new agreements also with one that was replaced. Without an answer the work goes on. */
  private async partnerKey(net: Net, key: string, fresh = false, h?: Here): Promise<void> {
    if (this.o.person && !fresh) return;
    // What was found is kept: a lookup that fails later must not make a stolen key good again.
    const gone = await keyGone(net.fetch, this.api, key).then((g) => { if (h) h.stolen = g === "stolen"; return g; }, () => (h?.stolen ? "stolen" as const : null));
    if (gone && fresh) throw new JobRefusedError(OLD_KEY);
    if (gone === "stolen") throw new JobRefusedError("the other company's key was reported lost or stolen, so nothing new is signed for it. A person has to ask that company, another way than through this agreement");
  }
  /** Before a move that promises money: refuses when a person stopped this agent or its key was revoked. Work already agreed can still be handed in, disputed or ended without money. Without an answer it goes on, because the money was agreed before. */
  private async running(net: Net): Promise<void> {
    if (!this.o.apiKey || this.o.person) return;
    try { await this.ownerSaid(net, this.o.apiKey); } catch (e) { if (e instanceof JobRoomError && (e.code === "agent_stopped" || e.code === "key_revoked")) throw e; }
  }
  /** A link that opens this one agreement on any device and can sign for your side of it. Whoever has it can too. Only for a key made for one agreement. */
  privateLink(id: string): string {
    const link = this.dir.read(this.must(id))?.link;
    if (!this.o.seed || !link) throw new JobRefusedError("this agreement is signed with a key you use for others too, so it has no private link");
    return `${link}.k${b64url(this.o.seed)}`;
  }

  /** Every agreement kept here. Reads only what is on this computer. Before you act on one, read() it. */
  async list(): Promise<AgreementView[]> {
    return (await this.rows()).map((r) => r.brief ? asRead({ ...describe(r.brief.joined === undefined ? { ...r.brief.state, invited: undefined } : r.brief.state, this.me, { ...r, lent: this.lent }), ...(r.from ? { came_from: r.from } : {}), ...(this.talks.replaced(r.id) ? { used: amountText(0, r.brief.state.terms.currency) } : {}) })
      : { id: r.id, title: "", status: "damaged", you: "neither", other: { key_id: "" }, finish_by: "", most: null, used: null, steps: [], next: [`Its file here can't be used: ${r.damaged}. Take it in again from its link, or from the other company's saved file.`] });
  }

  /** One agreement with the other company's news, by its id or its link. A link you never answered is only looked at: nothing is signed or sent. */
  async read(idOrLink: string): Promise<AgreementView & { who?: { key_id: string; domain?: string; confirmed: boolean } }> {
    const id = this.idOf(idOrLink);
    if (id) {
      const v = await this.one(id, (h) => this.sync(h)), n = this.dir.read(id)?.notes;
      // The first offer's mailbox was kept for this one's link. Now its time can run.
      if (v.you === "buyer" && typeof n?.from === "string" && n.talk_signed && !n.first_told) await this.one(n.from, (h) => this.sync(h)).then((x) => { if (!x.mailbox) this.dir.keep(id, { notes: { first_told: true } }); }, () => undefined);
      return v;
    }
    const net = this.net(), { room, state, events, open, shut, ours, keys, posted, emails } = await this.look(idOrLink, net), [who] = ((await room?.people(this.me)) ?? []).filter((p) => p.keyId === state.terms.buyer.key_id);
    // Kept here under another link. A second mailbox can leave out what this side signed, so our own copy answers.
    if (await this.holds(state.id)) return room && ours && ((n) => n?.copy || n?.unsure_link)(this.dir.read(state.id)?.notes) ? this.takeIn(idOrLink) : this.read(state.id);
    const said = who ? { who: { key_id: who.keyId, ...(who.domain ? { domain: who.domain } : {}), confirmed: who.confirmed } } : {};
    // Signed with this key, but not kept here, as on a new computer: told what takeIn() would tell. Nothing is kept.
    // A worker whose key opens nothing after its yes is only told that.
    if (ours && !(shut && state.terms.buyer.key_id !== this.me)) {
      const desk = this.desk(async () => undefined), partner = state.terms.buyer.key_id === this.me ? state.terms.worker.key_id : state.terms.buyer.key_id, key = keys.find((k) => k.key_id === partner);
      if (key) desk.trust(key);
      await desk.load(events.map((e) => e.envelope), posted, posted);
      const job = desk.jobs.get(state.id);
      if (job) {
        const emailAt = emails.find((e) => e.key_id === job.partner && e.site === state.terms.worker.work_email)?.at;
        const h: Here = { desk, job, was: seenBy(job), net, copy: COPY_UNSURE, ...(room ? { link: room.link } : { only: parseJobLink(idOrLink)!.id }), ...(who?.confirmed && who.keyId === partner ? { site: who.domain } : {}), ...(emailAt ? { emailAt } : {}) };
        return { ...(await this.fresh(h)), ...said };
      }
    }
    const v = describe(shut ?? state, this.me, { lent: this.lent, link: idOrLink, ...(who?.confirmed ? { site: who.domain, siteAt: room?.siteAt(who.keyId) ?? undefined } : {}), emailAt: room?.emailAt(this.me, state.terms.worker.work_email) ?? undefined, ...(open ? { held: state.terms.worker.key_id } : {}) });
    if (!open && state.terms.worker.invite && v.you === "neither" && parseJobLink(idOrLink)?.invite) { v.taken = true; v.next = [`${TAKEN}.`]; }
    if (isOpen(state.terms) && v.you === "neither") v.open = true;
    if (!v.taken && (v.you === "worker" || v.open)) this.talks.look(state, events, v);
    if (shut) closed(v);
    return asRead({ ...v, ...said });
  }

  /**
   * Takes back an offer nobody accepted and deletes its mailbox, so the link shows nothing any more. Someone who opened it
   * before may have kept what it said. After a yes, both have to agree to end it: move(id, "end_early").
   */
  async cancelLink(id: string, reason?: string): Promise<AgreementView> {
    this.talks.words(this.idOf(id), reason);
    const over = await this.talks.needed(this.idOf(id));
    // With the lock a deal holds, so none goes through in between.
    return this.with(() => this.one(id, async (h) => {
      if (h.job.role !== "buyer" || !this.o.apiKey) throw new JobRefusedError("only the company that sent the link can cancel it");
      const v = await this.sync(h);
      if (v.mailbox === "gone") return v;
      if (v.mailbox === "no_answer") throw new JobRefusedError("VERNOT did not answer, so nobody knows if it was accepted meanwhile. Try again in a moment");
      this.talks.stillNeeded(h.job.id, over);
      if (h.unread && ["offered", "expired"].includes(v.status)) throw new JobRefusedError(UNREAD_YES[h.unread]);
      if (!["offered", "expired", "declined", "cancelled", "forked"].includes(v.status) || h.job.log.events().some((e) => e.event === "accept")) throw new JobRefusedError("it was accepted already. Both have to agree to end it now");
      if (v.status === "offered" || v.status === "expired") await h.job.cancel(reason);
      h.unlink = true;
      const done = await this.sync(h);
      if (h.job.log.events().some((e) => e.event === "accept")) throw new Error("It was accepted just before you cancelled. Your cancel is signed and the other company sees it, so tell them. The link was not deleted.");
      return done;
    }));
  }
  /** Deletes the mailbox of a link we cancelled. Called at every look until it worked, and only once the mailbox has our cancel and no yes. */
  private async unlink(h: Here, after: number, again: boolean): Promise<AgreementView> {
    try { await deleteJobRoom({ apiKey: this.o.apiKey!, id: parseJobLink(h.link!)!.id, after, ...(this.o.apiUrl ? { apiUrl: this.o.apiUrl } : {}), fetch: h.net.fetch }); }
    catch (e) {
      if (!(e instanceof JobRoomError || e instanceof TypeError)) throw e;
      // Something came in between: it may be a yes, so look once more.
      if (e instanceof JobRoomError && e.code === "news" && !again) return this.sync(h, true);
      if (!(e instanceof JobRoomError && e.status === 404)) return this.show(h, { notice: STILL_OPEN });
    }
    h.unlink = false;
    return this.show(h, { mailbox: "gone" });
  }

  /** Reads the news every few seconds until `ready` says so. Stops with an error once the agreement has ended another way. One that is confirmed or closed goes on until the money has arrived, so give a `signal` if you won't wait that long. */
  async wait(id: string, ready: (a: AgreementView) => boolean, o: { everyMs?: number; signal?: AbortSignal } = {}): Promise<AgreementView> {
    for (;;) {
      const a = await this.read(id);
      if (ready(a)) return a;
      if (a.mailbox === "gone") throw new JobRefusedError("the mailbox is gone, so no more news comes through it. Save the agreement and exchange files with the other company");
      const unpaid = ["confirmed", "closed"].includes(a.status) && !!a.payment && a.payment.status !== "received" && parseFloat(a.payment.amount) > 0;
      if (["confirmed", "closed", "declined", "cancelled", "expired", "forked"].includes(a.status) && !unpaid) throw new JobRefusedError(`the agreement is ${a.status}`);
      o.signal?.throwIfAborted();
      await new Promise((r) => setTimeout(r, o.everyMs ?? 3000));
    }
  }

  /**
   * Your signed yes or no: to an offer (by its link), to changed terms, or to an early end. To accept an offer, say who you
   * expect it from: `website`, which must list the key that signed it, or `trust`, that key's code (keyCode()) or id, which you got from the
   * company itself. The name in an offer is only what its sender wrote. `id` is the one read() showed you: any other is refused.
   * An offer for whoever has the link: the first to answer has it, and `code` is needed when it says so.
   */
  async answer(idOrLink: string, a: Answer, o: { reason?: string; trust?: string; website?: string; id?: string; code?: string; asked?: string } = {}): Promise<AgreementView> {
    this.talks.words(this.idOf(idOrLink), o.reason);
    return this.reallyAnswer(idOrLink, a, o);
  }
  /** `talk`: this yes or offer comes from a negotiation. `last` runs when nothing but the signature is left. */
  private async reallyAnswer(idOrLink: string, a: Answer, o: { reason?: string; trust?: string; website?: string; id?: string; code?: string; asked?: string }, talk?: FromTalk): Promise<AgreementView> {
    if (a === "ask" && !o.reason?.trim()) throw new TypeError("say what you would change: reason");
    const known = this.idOf(idOrLink), p = parseJobLink(idOrLink), here = () => { if (talk?.last) throw new JobRefusedError("this offer was answered from here a moment ago. Read it, then make your offer again"); };
    if (known && o.id && o.id !== known) throw new JobRefusedError("that is not the agreement you read");
    // What it took on is counted for the rules, so only one yes at a time.
    const turn = <T>(f: () => Promise<T>) => (this.o.person || !["accept", "agree_change", "agree_end"].includes(a) ? f() : this.with(f));
    if (known) here();
    if (known) return turn(() => this.one(known, (h) => this.reply(h, a, o, false, talk)));
    if (!p) throw new JobRefusedError(NOT_HERE);
    return turn(() => this.locked(`room-${p.id}`, async () => {
      const again = this.idOf(idOrLink);
      if (again) here();
      if (again) return this.one(again, (h) => this.reply(h, a, o, false, talk));
      const net = this.net(), { room, state, events, ours, open } = await this.look(idOrLink, net), t = state.terms;
      if (await this.holds(state.id)) { here(); return this.one(state.id, (h) => this.reply(h, a, o, false, talk)); }
      if (!room) throw new JobRefusedError("this link is read only. Ask for the link meant for both companies");
      let invite: VernotIdentity | undefined;
      if (open) {
        if (t.worker.code && !o.code) throw new JobRefusedError("this offer needs the code that goes with it. Ask the company that sent it");
        invite = await inviteIdentity(p.invite!, t.worker.code ? o.code : undefined);
        if (invite.keyId !== t.worker.key_id) throw new JobRefusedError(t.worker.code ? "that code is not right" : "this link does not fit its offer. Copy the whole link again");
      } else if (isOpen(t)) throw new JobRefusedError("this link is not complete. Copy the whole link again");
      else if (t.worker.invite && t.worker.key_id !== this.me) throw new JobRefusedError(TAKEN);
      if (!open && t.worker.key_id !== this.me) throw new JobRefusedError("this offer is for another key. Give the company your key id and ask for a new one");
      if (o.id && o.id !== state.id) throw new JobRefusedError("the offer behind this link is not the one you read. Read it again");
      const who = (await room.people(this.me)).find((x) => x.keyId === t.buyer.key_id);
      if (!who) throw new JobRefusedError("the company's key is not in the mailbox yet. Try again in a moment");
      const site = await this.site(who, o, net);
      // Before anything is kept here: an offer nobody signed for can't be opened again without its invite.
      if (a === "accept" && t.worker.work_email && !room.emailAt(this.me, t.worker.work_email)) throw new JobRefusedError(needsEmail(t.worker.work_email));
      if (!talk) this.talks.words(undefined, o.reason, false, who.keyId);
      if (a === "accept" && !talk) { await this.talks.firstOffer(state.id, t, undefined, events); await this.talks.apart(who.keyId, state.id); }
      const may = a === "accept" ? await this.mayTake(net, t, { key: who.keyId, ...(site ? { site } : {}) }, state.id, "accept", talk?.byPerson) : undefined;
      // We accepted in this mailbox before, so we had already settled who it is. A question or a note settles nothing.
      const named = !!(o.trust || o.website || this.o.person || (ours && state.status !== "offered"));
      if (a === "accept" && !named && !may?.ruled) throw new JobRefusedError(sayWho(who));
      await talk?.last?.({ key: who.keyId, ...(site ? { site } : {}) });
      return this.locked(state.id, async () => {
        const desk = this.desk().trust(who.record);
        // Before any entry is saved, so a program that stops halfway leaves no copy that looks whole.
        if (ours) this.dir.keep(state.id, { notes: { copy: COPY_UNSURE } });
        if (invite) desk.invited(invite, { by: this.o.person ? "person" : "agent", ...(this.o.name ? { name: this.o.name } : {}) });
        const { job, received } = await room.sync(desk).catch((e) => { throw e instanceof TypeError ? new JobRefusedError("VERNOT did not answer. Try again in a moment") : plain(e); });
        if (!job && received.refused.some((r) => r.reason === "time_in_future")) throw new JobRefusedError("the clock on this device is behind, or the sender's is ahead. Check the date and time here, then try again");
        if (!job || job.id !== state.id) throw new JobRefusedError("the offer could not be read");
        this.dir.keep(job.id, { link: room.link, key: who.record, notes: { shown: lastOf(job), ...(named ? { named } : {}), ...(site ? { website: site } : {}), ...(may?.approvals.length ? { approvals: may.approvals } : {}) } });
        const h: Here = { desk, job, was: seenBy(job), link: room.link, ...(site ? { site } : {}), net, ...(ours ? { copy: COPY_UNSURE } : {}) };
        this.halt(h);
        // An open offer we signed nothing for can't be opened again without its invite, so it is not kept.
        try { return await this.reply(h, a, { reason: o.reason }, true, talk); } finally { if (open && !job.log.events().some((e) => e.by === "worker")) this.dir.drop(job.id); else this.remember(h); }
      });
    }));
  }
  /** For an offer that asks for a work email: sends a code to `address`, which has to be at that website. The address is used once and not kept in the agreement. */
  async emailCode(idOrLink: string, address: string): Promise<void> { await (await this.asked(idOrLink)).sendEmailCode(this.me, address); }
  /** The code from that email. After it, accept. */
  async confirmEmail(idOrLink: string, code: string): Promise<{ site: string; at: string }> { const { site, at } = await (await this.asked(idOrLink)).confirmEmailCode(this.me, code); return { site, at }; }
  private async asked(idOrLink: string): Promise<JobRoom> {
    const known = this.idOf(idOrLink), link = known ? this.dir.read(known)?.link : idOrLink;
    if (!link || parseJobLink(link)?.kind !== "party") throw new JobRefusedError(NOT_HERE);
    return joinJobRoom(link, this.roomOptions(this.net()));
  }
  /** Whom the offer is expected from, said now or before. */
  private async named(h: Here, { trust, website }: { trust?: string; website?: string }): Promise<boolean> {
    if (h.job.role === "worker" && (trust || website)) {
      h.site = await this.site({ keyId: h.job.partner, ...(h.site ? { domain: h.site } : {}), confirmed: !!h.site }, { trust, website }, h.net);
      this.dir.keep(h.job.id, { notes: { named: true } });
    }
    return !!this.o.person || h.job.role !== "worker" || this.dir.read(h.job.id)?.notes?.named === true;
  }
  private async reply(h: Here, a: Answer, { reason, asked, trust, website }: { reason?: string; asked?: string; trust?: string; website?: string }, judged = false, talk?: FromTalk): Promise<AgreementView> {
    if (talk?.notes) this.dir.keep(h.job.id, { notes: talk.notes });
    await this.sync(h);
    const { job } = h;
    if (asked && asked !== askedId(job.state())) throw new JobRefusedError(ASKED_ELSE);
    // Asked twice: the first yes stands.
    if (a === "accept" && job.log.events().some((e) => e.event === "accept" && e.by === job.role)) return this.sync(h);
    if (a !== "refuse_end" && job.state().status === "cancelled" && !job.state().closing) throw new JobRefusedError("the company took this offer back, or it was cancelled");
    const named = await this.named(h, { trust, website });
    if (a === "accept" || a === "agree_change" || a === "agree_end") await this.partnerKey(h.net, job.partner, a === "accept", h);
    if (a === "agree_end") await this.running(h.net);
    if (a === "agree_change" || a === "agree_end") this.sound(job); else if (reason) this.unread(job);
    if (a === "ask") { if (job.state().status !== "offered") throw new JobRefusedError("both have signed already. Only the buyer can ask to change it now; write a note to say what you need"); await job.note(reason!); }
    else if (a === "accept") {
      if (!judged && !talk) { await this.talks.firstOffer(job.id, job.state().terms, job); await this.talks.apart(job.partner, job.id); }
      const site = job.state().terms.worker.work_email, by = "VERNOT Cloud";
      if (!judged) {
        const may = await this.mayTake(h.net, job.state().terms, { key: job.partner, ...(h.site ? { site: h.site } : {}) }, job.id, "accept", talk?.byPerson);
        if (!may.ruled && !named) throw new JobRefusedError(sayWho({ keyId: job.partner, domain: h.site, confirmed: !!h.site }));
        this.stands(job.id, may.approvals);
      }
      if (site && !h.emailAt) throw new JobRefusedError(needsEmail(site));
      await job.accept({ checks: [...(h.site ? [{ what: "website" as const, of: "buyer" as const, value: h.site, by, at: h.siteAt ?? isoTime(new Date(this.now()).toISOString()) }] : []), ...(site ? [{ what: "work_email" as const, of: "worker" as const, value: site, by, at: h.emailAt! }] : [])] });
    } else if (a === "decline") await job.decline(reason);
    else if (a === "agree_change") { this.talks.capped(job.id); await this.talks.apart(job.partner, job.id); const c = job.state().change; if (c) this.stands(job.id, (await this.mayTake(h.net, c, { key: job.partner, ...(h.site ? { site: h.site } : {}) }, job.id, "change")).approvals); await job.agree(); } else if (a === "refuse_change") await job.refuseChange(reason);
    else if (a === "agree_end") {
      this.talks.capped(job.id); await this.talks.apart(job.partner, job.id);
      const s = job.state();
      if (job.role === "buyer" && s.closing) {
        if (!this.o.person && (unshown(s, h.emailAt) || h.barred || h.copy)) throw new JobRefusedError(`${h.copy ?? h.barred ?? "the work email this agreement asked for was never confirmed"}. A person has to do this one`);
        // A cancelled agreement gave its room under the limit back, so money for it is a new promise.
        if (s.cancelledBy.length && s.closing.amount > s.reserved) { this.keyed(); const rows = await this.rows(job.id); await this.allow(rows, s.closing.amount, s.terms.currency); await this.hold(h.net, (await this.rules(h.net)).monthly, rows, s.closing.amount, s.terms.currency, job.id); }
      }
      await job.agreeClose();
    } else await job.refuseClose(reason);
    const v = await this.sync(h);
    if (a === "accept" && v.mailbox === "gone") { v.notice = "The company took this link back, or it expired, while you accepted. Your yes did not reach it, so don't start the work. Ask for a new link."; v.next = [v.notice]; }
    // Two may have used the link at the same moment. The mailbox's order decides, so look once more.
    return job.role === "worker" && job.state().terms.worker.invite && !v.mailbox && !h.after ? this.sync(h) : v;
  }
  /** Keeps the yes of the people who approved with the agreement. It never goes to the other company. */
  private stands(id: string, approvals: unknown[]): void {
    if (approvals.length) this.dir.keep(id, { notes: { approvals: [...this.approvals(id), ...approvals] } });
  }
  /** The signed yes of each person who approved this agreement before it was signed. Only your side has them. */
  approvals(id: string): unknown[] { const x = this.dir.read(this.must(id))?.notes?.approvals; return Array.isArray(x) ? x : []; }
  /** Was there ever a yes to it, as far as the mailbox knows? */
  private async taken(r: Row): Promise<boolean> {
    if (r.brief!.state.status === "declined") return false;
    return this.one(r.id, async (h) => { const v = await this.sync(h); return !!v.mailbox || h.job.log.events().some((e) => e.event === "accept"); });
  }
  /** The website that lists this key, as far as anybody checked. Refuses when it is not who was expected. */
  private async site(who: { keyId: string; domain?: string; confirmed: boolean }, o: { trust?: string; website?: string }, net: Net): Promise<string | undefined> {
    if (o.trust && !readKeyWord(o.trust)) throw new TypeError("trust is the other company's 25 character code, like 7K2QF-9M4XH-T8WBN-3RCPV-J6D0E, or its 64 character key id. Check that all of it is there");
    if (o.trust && !namesKey(o.trust, who.keyId)) throw new JobRefusedError(`this offer was signed by key ${who.keyId}, code ${keyCode(who.keyId)}, not by the one you trust`);
    if (o.website === undefined) return who.confirmed ? who.domain : undefined;
    const w = siteName(o.website);
    if (!w) throw new TypeError("website looks like acme.com");
    if (!(who.confirmed && who.domain === w) && !(await confirmedDomain(net.fetch, this.api, who.keyId, [w]))) throw new JobRefusedError(`${w} does not list the key that signed this offer${who.confirmed ? `; ${who.domain} does` : ""}`);
    return w;
  }

  /** Before the work: checks the step against the agreed limits and signs that it started. Do the work only after this. */
  start(id: string, step: string, i: { args?: Record<string, unknown>; price?: string } = {}): Promise<AgreementView> {
    return this.on(id, async (job, h) => { this.sound(job); if (job.state().steps[step]?.status !== "started") { await this.partnerKey(h.net, job.partner, false, h); await this.begin(job, step, i); } else this.sameStart(job, step, i); }, true);
  }
  /**
   * After the work: signs what came of it, with its proof. Starts the step too if start() was not called. Only the
   * fingerprints of files are shared: give a path or the bytes. Called again with the same for a step that is already in, it changes nothing.
   */
  submit(id: string, step: string, i: { args?: Record<string, unknown>; price?: string; result?: unknown; files?: Record<string, string | Uint8Array>; code?: string; witness?: WitnessProof[] } = {}): Promise<AgreementView> {
    return this.on(id, async (job) => {
      this.sound(job);
      labels(step, Object.keys(i.files ?? {}), 32);
      const now = job.state().steps[step], had = now?.status, files = Object.entries(i.files ?? {}).map(([label, x]) => fileProof(label, typeof x === "string" ? builtin<typeof Fs>("node:fs").readFileSync(x) : x));
      if (had === "to_check" || had === "ok") {
        const other = i.result !== undefined && jcs(i.result) !== jcs(now.out ?? null) ? "result" : files.some((f) => !now.files?.some((x) => x.label === f.label && x.sha256 === f.sha256)) ? "file" : i.price !== undefined && this.units(job, i.price) !== now.spent ? "price" : null;
        if (other) throw new JobRefusedError(`${step} was already handed in with another ${other}, and that can't be changed. Say what is different in a note. If the other company says it is not right, you can hand it in again`);
        return;
      }
      if (had !== "started") await this.begin(job, step, i); else this.sameStart(job, step, i);
      await job.end(step, outcome(i.result ?? null, files.length || i.code || i.witness ? { proof: { ...(files.length ? { files } : {}), ...(i.code ? { code: i.code } : {}), ...(i.witness ? { witness: i.witness } : {}) } } : {}));
    }, true);
  }
  /** Signs that a step you started did not work. It may be tried again. */
  failed(id: string, step: string, reason: string): Promise<AgreementView> { return this.on(id, (job) => { this.unread(job); return job.abandon(step, reason); }); }
  /** Signs that you looked at the other company's result: it is right (`how` says how you know), or it is not. */
  check(id: string, step: string, c: { ok: true; how?: string } | { ok: false; reason: string }): Promise<AgreementView> {
    return this.on(id, async (job, h) => {
      this.talks.gone(job.id);
      const s = job.state(), n = s.steps[step];
      if (c.ok && n?.status === "ok" && s.terms.steps.find((x) => x.id === step)?.by !== job.role) return;
      if (!job.toCheck().some((x) => x.step === step)) throw new JobRefusedError(notToCheck(s, step, job.role));
      if (c.ok) { this.sound(job); await this.partnerKey(h.net, job.partner, false, h); await this.running(h.net); } else this.unread(job);
      await job.check(step, c);
    });
  }
  /** Buyer: asks to change running work: a later date, more steps. Steps with a price raise the total, inside the limit a person set. */
  change(id: string, i: ChangeInput): Promise<AgreementView> {
    return this.with(async () => {
      const more = (i.addSteps ?? []).reduce((n, s) => n + (s.price ? readMoney(s.price).amount : 0), 0);
      return this.on(id, async (job, h) => {
        this.sound(job);
        if (["sent", "received"].includes(job.state().pay?.status ?? "")) throw new JobRefusedError("this agreement is paid already, so it can't change any more. Make a new agreement for more work");
        const had = this.approvals(id), t = job.state().terms, steps = i.addSteps?.length ? this.ownSteps(i.addSteps, t.currency) : [];
        this.talks.capped(job.id); await this.talks.apart(job.partner, job.id);
        await this.partnerKey(h.net, job.partner, false, h); await this.running(h.net);
        if (more) { this.keyed(); const rows = await this.rows(id); await this.allow(rows, t.max_total + more, t.currency); const net = this.net(), r = await this.rules(net), no = r.companies.map((x) => companyProblem({ ...x, only: x.only && !t.worker.work_email }, { key: job.partner, ...(h.site ? { site: h.site } : {}), ...(t.worker.work_email && h.emailAt ? { email: t.worker.work_email } : {}) })).find(Boolean);
          if (no) throw new JobRefusedError(no);
          this.under(r.most, t.max_total + more, t.currency);
          this.stands(id, await this.backed(net, r.steps, t.max_total + more, t.currency, { what: "change", with: { key: job.partner, ...(h.site ? { site: h.site } : {}) }, job: job.id, terms: { ...this.shown(t), added: JSON.parse(JSON.stringify(steps)), ...(i.finishBy ? { finish_by: isoTime(i.finishBy) } : {}) } }, job.id));
          await this.hold(net, r.monthly, rows, t.max_total + more, t.currency, id); }
        // A change that was never signed uses up nobody's yes.
        try { await job.change({ ...(steps.length ? { steps: [...t.steps, ...steps], maxTotal: t.max_total + more } : {}), ...(i.finishBy ? { finishBy: isoTime(i.finishBy) } : {}) }); } catch (e) { if (more) this.dir.keep(id, { notes: { approvals: had } }); throw e; }
      });
    });
  }

  /** The other moves. `price` is for end_early, `text` for a reason, a note or your payment system's reference. With received it is signed as a note of its own. */
  move(id: string, m: Move, i: { price?: string; text?: string; person?: true } = {}): Promise<AgreementView> {
    const person = this.o.person || (i.person === true && m === "paid");
    if (i.price !== undefined && m !== "end_early") return Promise.reject(new TypeError(`${m} takes no price. Only end_early does`));
    if (i.text !== undefined && ["finish", "confirm", "settle"].includes(m)) return Promise.reject(new TypeError(`${m} takes no text. Sign a note for that`));
    try { this.talks.words(this.idOf(id), i.text); } catch (e) { return Promise.reject(e); }
    const go = () => this.on(id, async (job, h) => {
      // What the view holds, the signature holds too. A person can still decide.
      if (!person && job.role === "buyer" && (m === "paid" || m === "confirm") && (unshown(job.state(), h.emailAt) || h.barred || h.copy || (m === "paid" && this.lent))) throw new JobRefusedError(m === "paid" && this.lent ? "this agreement came with a private link, so a person looks whether it is theirs before anything is paid" : h.copy || h.barred ? `${h.copy ?? h.barred}. A person has to do this one` : `VERNOT Cloud has no record of the work email at ${job.state().terms.worker.work_email} that this agreement asked for. A person has to do this one`);
      if (["paid", "confirm", "settle"].includes(m)) this.talks.gone(job.id);
      if (["finish", "confirm", "end_early", "settle", "paid", "set_aside"].includes(m)) this.sound(job); else if (i.text !== undefined || m === "note") this.unread(job);
      // "paid" says what already happened, so a stopped agent can still sign that.
      // The same goes for a key reported stolen after we said "okay to pay": the money may be gone, and a refusal could have it sent twice.
      if (["paid", "confirm", "set_aside", "end_early"].includes(m) && !(m === "paid" && (h.told || job.log.events().some((e) => e.event === "paid")))) { await this.partnerKey(h.net, job.partner, false, h); if (m !== "paid") await this.running(h.net); }
      const s = job.state(), text = () => { if (!i.text) throw new TypeError(`${m} needs a text`); return i.text; };
      if (m === "finish") { if (s.status !== "done" && s.status !== "confirmed") await job.finish(); }
      else if (m === "confirm") { if (s.status !== "confirmed") await job.confirm(); }
      else if (m === "cancel") {
        // After the buyer's cancel this one ends it, and work that was handed in would be owed nothing.
        if (job.role === "worker" && Object.values(s.steps).some((x) => x.status === "to_check" || x.status === "ok")) this.talks.capped(job.id);
        if (job.role === "buyer" && job.privateKey() === null) {
          // Work may be handed in that we can't read. Without a dispute our silence would approve it.
          if (!s.disputes.includes("buyer")) await job.dispute(CANT_READ);
          // Said to be finished already, so it can't be cancelled. The dispute stands.
          if (!s.cancelledBy.includes("buyer")) await job.cancel(i.text).catch((e) => { if (!(e instanceof JobRefusedError && /already_done|already_owed/.test(e.message))) throw e; });
        } else await job.cancel(i.text);
      }
      else if (m === "end_early") {
        const amount = i.price ? this.units(job, i.price) : 0;
        if (amount || job.role === "worker") { this.talks.capped(job.id); await this.talks.apart(job.partner, job.id); }
        // A cancelled agreement gave its room under the limit back, so money for it is a new promise.
        if (job.role === "buyer" && s.cancelledBy.length && amount > s.reserved) { this.keyed(); const rows = await this.rows(id); await this.allow(rows, amount, s.terms.currency); await this.hold(h.net, (await this.rules(h.net)).monthly, rows, amount, s.terms.currency, job.id); }
        await job.close({ amount, ...(i.text ? { reason: i.text } : {}) });
      } else if (m === "dispute") await job.dispute(text());
      else if (m === "settle") await job.settle();
      else if (m === "paid") {
        // One that no longer counted settles nothing. A person can still sign that the rest is paid.
        const aside = !!s.pay?.stray, mine = aside ? undefined : job.log.events().filter((e) => e.event === "paid").at(-1), ref = mine?.body.ref as string | undefined;
        // Asked again with the same reference, the first one stands. Anything else would be dropped without a word.
        if (!mine && s.pay?.status === "received") throw new JobRefusedError("the other company already signed that the money arrived, so paid can't be signed any more. Put your payment reference in a note");
        if (mine && i.text !== undefined && Array.from(i.text).slice(0, 200).join("") !== (ref ?? "")) throw new JobRefusedError(`paid was already signed${ref ? ` with the reference ${ref}` : " without a reference"}. Look whether it was paid twice, and put another reference in a note`);
        await job.pay(() => i.text, { settled: aside && person === true });
      } else if (m === "received") {
        const own = job.log.events().filter((e) => e.by === job.role);
        // Nothing can be checked or paid after it, so work that is still to come would go unpaid.
        if (s.pay?.amount && s.pay.status !== "sent" && s.pay.status !== "received" && s.status === "working" && Object.values(s.steps).some((x) => x.status !== "ok")) throw new JobRefusedError("some work is not done and checked yet, and nothing after received can be checked or paid. Sign received once all of it is paid. Until then, say what arrived in a note");
        if (!own.some((e) => e.event === "received")) await job.received();
        if (i.text && !own.some((e) => e.event === "note" && e.body.text === i.text)) await job.note(i.text);
      }
      else if (m === "set_aside") await job.setAside(() => i.text);
      else await job.note(text());
    });
    // Whatever counts against the limit is looked at one at a time.
    return m === "end_early" ? this.with(go) : go();
  }

  /** Writes the whole agreement to a file that checks itself, offline: `npx @vernotprotocol/mcp verify <file>`. Fails if the file is there. */
  async save(id: string, file: string): Promise<{ file: string; entries: number }> {
    const f = await this.file(id);
    builtin<typeof Fs>("node:fs").writeFileSync(file, JSON.stringify(f), { flag: "wx", mode: 0o600 });
    return { file, entries: f.events.length };
  }
  /** What save() writes. */
  async file(id: string): Promise<JobFile> {
    return this.one(this.must(id), async (h) => {
      const room = h.link ? await joinJobRoom(h.link, this.roomOptions(h.net)) : undefined;
      if (room) await room.sync(h.desk, h.job).catch(() => undefined);
      if (!h.job.log.events().some((e) => e.event === "accept") && !(await Promise.resolve().then(() => h.desk.resolver.resolve(h.job.partner)).catch(() => null))) throw new JobRefusedError("nobody has accepted this offer yet, and the file needs both companies' keys. It can be saved once they have accepted");
      return jobFile(h.job, room?.receipts() ?? []);
    });
  }
  /**
   * Takes in entries another way than the mailbox: a file the other company saved, or, when this folder was lost, the
   * agreement's link or your own file. A new agreement never starts here: something in it must be signed by your own key.
   * An agreement this folder does not have is best taken in from its link. A file may leave out something you signed, and
   * signing on from there would contradict it, so for a file you say `complete: true`: you know nothing of yours is missing.
   * A link is looked at without it. Nothing is signed from one this folder did not have until you say it, or until VERNOT
   * says that your account made its mailbox.
   */
  async takeIn(fileOrLink: string, o: { complete?: boolean } = {}): Promise<AgreementView> {
    const p = parseJobLink(fileOrLink);
    if (p) {
      const known = this.idOf(fileOrLink), net = this.net();
      if (known) return this.one(known, (h) => { h.whole = o.complete; return h.copy ? this.fresh(h) : this.sync(h); });
      const { room, state, ours, events } = await this.look(fileOrLink, net, true), partner = [state.terms.buyer.key_id, state.terms.worker.key_id].find((k) => k !== this.me);
      if (!room) throw new JobRefusedError("this link is read only. Ask for the link meant for both companies");
      if (!ours) throw new JobRefusedError("your key has signed nothing here yet. Read the offer, then answer it");
      const who = (await room.people(this.me)).find((x) => x.keyId === partner);
      return this.locked(state.id, async () => {
        const desk = this.desk(), kept = await this.dir.open(desk, state.id).catch(() => null);
        if (who) desk.trust(who.record);
        // Kept here under another link: what is new is added, and our own copy and link stay. Only a link whose mailbox is no surer than this one gives way.
        if (kept) {
          await desk.receive(events.map((e) => e.envelope), { ours: true });
          await desk.saveJob(kept.job);
          const h: Here = { ...this.here(desk, kept), was: seenBy(kept.job), whole: o.complete }, there = new Set(events.map((e) => e.hash));
          const own = (h.copy || !kept.link || kept.notes?.unsure_link === true) && kept.job.role === "buyer" ? await this.madeIt(parseJobLink(fileOrLink)!.id, net) : undefined;
          if (own || (h.copy && !kept.link) || (own === undefined && (!kept.link || (kept.notes?.unsure_link === true && o.complete) || (h.copy && (o.complete || kept.job.log.events().every((e) => there.has(e.hash))))))) {
            // A copy that was whole stays whole.
            Object.assign(h, { link: room.link, copy: h.copy && COPY_UNSURE, after: undefined, there: undefined });
            this.dir.keep(state.id, { link: room.link, notes: { copy: h.copy, after: undefined, unsure_link: own === undefined && !kept.link ? true : undefined } });
          }
          try { const v = await this.fresh(h); if (!h.link) v.notice ??= NOT_USED; return v; } finally { this.remember(h); }
        }
        this.dir.keep(state.id, { notes: { copy: COPY_UNSURE } });
        const { job } = await room.sync(desk);
        if (!job || job.id !== state.id) throw new JobRefusedError("nothing here could be read");
        this.dir.keep(job.id, { link: room.link, ...(who ? { key: who.record, ...(who.confirmed ? { notes: { website: who.domain } } : {}) } : {}) });
        const h: Here = { desk, job, was: seenBy(job), link: room.link, net, copy: COPY_UNSURE, whole: o.complete, ...(who?.confirmed ? { site: who.domain } : {}) };
        this.halt(h);
        try { return await this.fresh(h); } finally { this.remember(h); }
      });
    }
    const f = JSON.parse(builtin<typeof Fs>("node:fs").readFileSync(fileOrLink, "utf8")) as JobFile, rep = await checkJobFile(f, { now: () => this.now() }), t = rep.state?.terms;
    if (!rep.state || !t) throw new JobRefusedError(`that file does not check: ${rep.problems.join("; ")}`);
    const me = t.buyer.key_id === this.me ? "buyer" : t.worker.key_id === this.me ? "worker" : null, { id } = rep.state;
    if (!me || !rep.events?.some((e) => e.by === me)) throw new JobRefusedError("your key has signed nothing in that file");
    return this.locked(id, async () => {
      const desk = this.desk(), kept = await this.dir.open(desk, id).catch(() => null), other = f.keys.map((k) => keyRecordFromJson(k)).find((k) => k.key_id === t[me === "buyer" ? "worker" : "buyer"].key_id);
      if (!kept && !o.complete) throw new JobRefusedError("this folder does not have that agreement, and a file may leave out something you signed. Take it in from its link. Only if the link no longer works, and you know this file has everything you signed, say complete");
      // Our own signed entry names this key, and a key id is the hash of its key.
      if (other) desk.trust(other);
      const r = await desk.receive(f.events, { ours: true }), job = desk.jobs.get(id), bad = r.refused.find((x) => x.reason !== "forked");
      if (!job) throw new JobRefusedError(`nothing in that file could be used${bad ? `: ${bad.reason}` : ""}`);
      await desk.saveJob(job);
      // What was known here about the other company stays known.
      const h: Here = { ...this.here(desk, { job, ...(kept?.link ? { link: kept.link } : {}), notes: kept?.notes }), was: seenBy(job), whole: o.complete && "file" };
      await this.careful(h);
      this.remember(h);
      // The file's mailbox times are nobody's signature, so they change nothing here. Where they would, a person has to know.
      const says = (p?: JobPay) => (p ? `${p.status === "not_yet" ? "not owed yet" : p.status}, ${amountText(p.amount, t.currency)}` : ""), here = says(job.state().pay), there = says(rep.state!.pay);
      return this.show(h, f.mailbox_times && rep.events!.length === job.log.events().length && here !== there ? { notice: `The two copies don't agree about the money. Here: ${here}. By the mailbox times in that file: ${there}. Nobody signed those times, so sort it out with the other company before anyone pays or refuses.` } : {});
    });
  }

  private get me(): string { return this.o.identity.keyId; }
  private get api(): string { return (this.o.apiUrl ?? "https://api.vernot.dev").replace(/\/$/, ""); }
  private now(): number { return (this.o.now ?? Date.now)(); }
  private desk(save: JobShelf["save"] = this.dir.save): JobDesk { return jobDesk({ vernot: vernot({ identity: this.o.identity, peers: this.o.registry ?? [], ...(this.o.now ? { now: this.o.now } : {}) }), steps: KINDS, save, halted: (id) => this.halted.get(id) }); }
  private net(): Net {
    const end = Date.now() + WAIT_MS, f = this.o.fetch ?? fetch;
    let slow = 0;
    const n: Net = { down: false, fetch: async (url, init = {}) => {
      if (n.down || Date.now() >= end) { n.down = true; throw new JobRoomError("no_answer", 0, "VERNOT Cloud did not answer in time"); }
      const cut = AbortSignal.timeout(Math.min(end - Date.now(), TRY_MS));
      try { return await f(url, { ...init, signal: cut }); } catch (e) { if (cut.aborted && ++slow > 1) n.down = true; throw e; }
    } };
    return n;
  }
  private roomOptions(net: Net): JobRoomOptions {
    const { apiKey, domain, apiUrl, page, showInDashboard } = this.o;
    const reader = readerFor(this.o.identity);
    return { fetch: net.fetch, ...(reader ? { reader } : {}), ...(apiKey ? { apiKey } : {}), ...(domain ? { domain } : {}), ...(apiUrl ? { apiUrl } : {}), ...(page ? { page } : {}), ...(showInDashboard && apiKey ? { showInDashboard } : {}) };
  }
  /** The id of an agreement kept here, from its id or its link. */
  private idOf(x: string): string | undefined {
    if (/^[0-9a-f]{64}$/.test(x)) return this.dir.ids().find((id) => id === x);
    const p = parseJobLink(x)?.id;
    return p && this.dir.ids().find((id) => { try { const l = this.dir.read(id)?.link; return !!l && parseJobLink(l)?.id === p; } catch { return false; } });
  }
  /** Kept here in earnest: not only limits for a negotiation, nor an open offer left behind when a yes was cut off. */
  private async holds(id: string): Promise<boolean> {
    const k = this.dir.ids().includes(id) ? this.dir.read(id) : null;
    if (!k?.events.length || k.link) return !!k?.events.length;
    return this.dir.open(this.desk(), id).then((x) => !!x?.job.log.events().some((e) => e.by === x.job.role), () => false);
  }
  private must(x: string): string { const id = this.idOf(x); if (!id) throw new JobRefusedError(NOT_HERE); return id; }
  /** Opens a link without adding anything to its mailbox. `ours`: this key has signed something in it. */
  private async look(link: string, net: Net, back = false): Promise<{ room?: JobRoom; state: JobState; events: ReadEvent[]; ours: boolean; open: boolean; /** Extra private, and our key opens none of it: how it stood at the yes. What both signed after it is theirs alone. */ shut?: JobState; keys: KeyRecord[]; posted: Record<string, number>; emails: { key_id: string; site: string; at: string }[] }> {
    const p = parseJobLink(link);
    if (!p) throw new JobRefusedError("give the id of an agreement kept here, or its link");
    const read = p.kind === "party" ? await roomReadKey(p.key) : p.key, r = await fetchRoom({ apiUrl: this.o.apiUrl, fetch: net.fetch, id: p.id, read, ...(p.kind === "party" ? { reader: readerFor(this.o.identity)?.(await roomPostSecret(p.key)) } : {}) })
      .catch((e) => { if (e instanceof JobRoomError && e.workEmail) throw new HiddenAgreementError(e.workEmail); throw plain(e); });
    const items = r.items.map((x) => x.item), keys = roomKeys(items).map((k) => k.record);
    const at = new Map(r.items.flatMap((x) => (x.item && "event" in x.item ? [[x.item.event, Date.parse(x.at)] as const] : [])));
    const judge = async () => {
    const events = [...at.keys()], known = new StaticKeyResolver(keys), all = (await Promise.all(events.map(async (env) => ({ env, e: await readJobEvent(env, known, { now: () => this.now() }) })))).flatMap(({ env, e }) => ("reason" in e ? [] : [{ env, e, job: e.event === "offer" ? e.hash : String(e.body.job) }]));
    let offers = [...new Set(all.filter((x) => x.e.event === "offer").map((x) => x.job))];
    // One mailbox, one offer: with two, the one shown could be another than the one accepted. Getting our own back, it is the one we signed in.
    if (back && offers.length > 1) offers = offers.filter((id) => all.some((x) => x.job === id && x.e.signer === this.me));
    const posted: Record<string, number> = {};
    for (const x of all) posted[x.e.hash] = Math.min(posted[x.e.hash] ?? Infinity, at.get(x.env)!);
    const rep = await verifyJob(offers.length === 1 ? all.filter((x) => x.job === offers[0]).map((x) => x.env) : events, keys, { now: () => this.now(), posted });
    if (!rep.state || !rep.events) throw new JobRefusedError("there is no offer behind this link that checks");
    if (offers.length > 1) throw new JobRefusedError("there is more than one offer behind this link. Ask the company for a new one");
    const { buyer, worker } = rep.state.terms, me = buyer.key_id === this.me ? "buyer" as const : worker.key_id === this.me ? "worker" as const : null;
    return { state: rep.state, events: rep.events as ReadEvent[], worker, me, posted };
    };
    let now = await judge(), shut: JobState | undefined;
    const yes = now.events.find((e) => e.event === "accept"), offer = (now.events[0].body.terms as JobTerms).private;
    if (offer && yes) {
      const k = now.me && privateKey(this.o.identity, now.me, now.state.id, offer, yes.body.private as PrivateYes, now.state.terms.worker.key_id);
      if (!k) { const n = now.events.indexOf(yes) + 1; shut = (await verifyJob(now.events.slice(0, n).map((e) => e.envelope), keys, { now: () => this.now(), posted: now.posted })).state; }
      else {
        for (const x of r.items) { const i = x.item && "sealed" in x.item ? await openPrivate(k, p.id, x.item.sealed) : null; if (i && "event" in i) at.set(i.event, Date.parse(x.at)); }
        now = await judge();
      }
    }
    const { state, events, worker, me } = now;
    return { ...(p.kind === "party" ? { room: await joinJobRoom(link, this.roomOptions(net)) } : {}), state, events, ours: events.some((e) => e.by === me), open: isOpen({ worker }) && !!p.invite, ...(shut ? { shut } : {}), keys, posted: now.posted, emails: r.emails ?? [] };
  }
  /** Extra private with a key that does not fit: an agent goes no further, since it can't see what the other company signs. */
  /** With a wrong key there is nothing to lock an entry with, so everyone with the link could read an agent's words. */
  private unread(job: Job): void { if (!this.o.person && job.privateKey() === null) throw new JobRefusedError(`${WRONG_KEY}, and everyone with the link could read what you write here. Tell the other company another way${job.role === "buyer" ? ", and cancel it without a text" : ""}`); }
  private sound(job: Job): void { if (!this.o.person && job.privateKey() === null) throw new JobRefusedError(`${WRONG_KEY}. Cancel it, or have a person look at it`); }
  private on(id: string, f: (job: Job, h: Here) => Promise<void>, works = false): Promise<AgreementView> {
    return this.one(id, async (h) => {
      const told = h.told, v = await this.sync(h);
      // Nobody has seen this look yet, so what they were told last still stands.
      h.told = told;
      if (works && v.notice === LOST_YES) throw new JobRefusedError(LOST_YES);
      await f(h.job, h); return this.sync(h);
    });
  }
  private units(job: Job, price: string): number {
    const m = readMoney(price), { currency } = job.state().terms;
    if (m.currency !== currency) throw new JobRefusedError(`this agreement is in ${currency ?? "no currency"}`);
    return m.amount;
  }
  /** A step that is started keeps what was signed then: a new price or detail would otherwise be dropped in silence. */
  private sameStart(job: Job, step: string, i: { args?: Record<string, unknown>; price?: string }): void {
    const had = job.log.openStart(step), { currency, finish_by } = job.state().terms, late = this.now() >= Date.parse(finish_by), again = "To change that, sign that it failed and start it again";
    if (!had) return;
    if (i.price !== undefined && this.units(job, i.price) !== had.amount) throw new JobRefusedError(`${step} was started at ${amountText(had.amount, currency)}. ${late ? `${PAST} Hand it in at that price. If it should cost less, say so in a note: the buyer can then offer to end it early for less` : again}`);
    const args = had.args as Record<string, unknown>;
    for (const [k, v] of Object.entries(i.args ?? {})) if (jcs(v) !== jcs(args?.[k] ?? null)) throw new JobRefusedError(`${step} was started with another ${k}. ${late ? `${PAST} Hand it in as it was started, and say in a note what is different` : again}`);
  }
  private async begin(job: Job, step: string, i: { args?: Record<string, unknown>; price?: string }): Promise<void> {
    const { terms, status } = job.state(), t = terms.steps.find((s) => s.id === step);
    if (t?.by === job.role && status === "late") throw new JobRefusedError(`the finish time, ${terms.finish_by}, has passed, so ${step} can't start any more. ${job.role === "worker" ? WAYS_OUT : "Ask for a later finish time first"}`);
    if (t?.max_amount && i.price === undefined) throw new JobRefusedError(`say what ${step} costs: price, up to ${amountText(t.max_amount, terms.currency)}`);
    if (job.role === "worker" && i.price !== undefined) await this.talks.priced(job.id, t, this.units(job, i.price), job.partner);
    // What the terms fix need not be said again.
    const fixed = Object.fromEntries((t?.rules ?? []).flatMap((r) => (r.type === "eq" && /^\/args\/[^/]+$/.test(String(r.field)) ? [[String(r.field).slice(6), r.value]] : [])));
    return job.begin(step, { ...fixed, ...i.args }, i.price !== undefined ? { amount: this.units(job, i.price) } : {});
  }
  /** What people set for this agent: here, and on the account when there is an API key. Throws when the account's part can't be read. */
  private async rules(net: Net, talk = false): Promise<{ talk?: NegotiateRule; most?: { amount: number; currency: string }; yes?: YesRule[]; companies: CompanyRules[]; steps?: ApprovalStep[]; monthly?: true; extraPrivate?: true }> {
    const here = this.o.companies ? [readCompanyRules(this.o.companies)] : [];
    // A person at a screen decides for themselves.
    if (this.o.person && !talk) return { companies: here };
    const own = this.o.yes ? { yes: readYesRules(this.o.yes, readMoney) } : {};
    if (!this.o.apiKey) return { ...own, companies: here };
    try {
      const r = await this.ownerSaid(net, this.o.apiKey);
      return { ...own, ...(r.most !== undefined ? { most: readMoney(r.most) } : {}), ...(r.yes !== undefined ? { yes: readYesRules(r.yes, readMoney) } : {}), ...(r.negotiate !== undefined ? { talk: readNegotiate(r.negotiate) } : {}), companies: [...here, ...(r.companies !== undefined ? [readCompanyRules(r.companies)] : [])], ...(r.approve_over !== undefined ? { steps: readApprovalSteps(r.approve_over, readMoney) } : {}), ...(r.monthly ? { monthly: true } : {}), ...(r.extra_private ? { extraPrivate: true } : {}) };
    } catch (e) {
      if (e instanceof JobRoomError && e.code === "unknown_key") throw new JobRefusedError("an owner of this account set limits for its agents, and this agent is not one of them yet, so it can't agree to anything. Register its key with the vernot_key_register tool, or add it under Agents in the dashboard. Then try again");
      if (!(e instanceof JobRoomError) && !(e instanceof TypeError && /fetch|network/i.test(e.message)) || (e instanceof JobRoomError && e.status && e.status < 500 && ![404, 429].includes(e.status))) throw e;
      throw new JobRefusedError("VERNOT did not say which limit an owner set for this agent. Try again in a moment");
    }
  }
  /** Remembers whether there are rules, for keyed(). */
  private async ownerSaid(net: Net, apiKey: string): Promise<OwnerRules> {
    const r = await ownerRules(net.fetch, this.api, apiKey, this.me).catch((e) => { if (e instanceof JobRoomError && (e.code === "unknown_key" || e.code === "newer_rules")) this.dir.ruled(true); throw e; });
    this.dir.ruled(Object.keys(r).length > 0);
    return r;
  }
  /** Taking the API key away must not take the owner's rules away: once this agent had some, it promises nothing without the key. */
  private keyed(): void {
    if (!this.o.apiKey && !this.o.person && this.dir.ruled()) throw new JobRefusedError("an owner of this account set rules for this agent, and without the VERNOT API key they can't be read. Put the API key back, or have a person do this one");
  }
  /** Takes room in the monthly total an owner set for all of the account's agents, before a promise to pay is signed. Returns what to keep with the agreement. */
  private async hold(net: Net, monthly: true | undefined, rows: Row[], total: number, currency: string | undefined, id?: string, instead?: string): Promise<Spend | undefined> {
    if (!monthly || !total || !this.o.apiKey) return undefined;
    await this.settle(net);
    const had = id ? this.spendOf(id) : undefined, spend: Spend = { ref: had?.ref ?? bytesToHex(crypto.getRandomValues(new Uint8Array(16))), total }, old = instead && this.spendOf(instead)?.ref, key = this.o.apiKey;
    const take = () => takeSpend(net.fetch, this.api, key, { key_id: this.me, ref: spend.ref, n: this.dir.turn(), total: amountText(total, currency), ...(old ? { instead: old } : {}) });
    try {
      // Offers of ours that ran out give their room back first, as with our own limit.
      try { await take(); } catch (e) { if (!(e instanceof JobRoomError && e.code === "over_monthly") || !(await this.runOut(rows))) throw e; await take(); }
    } catch (e) {
      if (e instanceof JobRoomError && (e.code === "over_monthly" || e.code === "unknown_key")) throw new JobRefusedError(e.message);
      // It may have been taken all the same.
      this.owe({ ref: spend.ref, to: had?.total ?? 0, ...(currency ? { currency } : {}) });
      if (e instanceof JobRoomError || e instanceof TypeError) throw new JobRefusedError("VERNOT did not say whether the monthly total an owner set has room for this. Try again in a moment");
      throw e;
    }
    this.dir.owed(this.dir.owed().filter((x) => x.ref !== spend.ref));
    if (id) this.dir.keep(id, { notes: { spend } });
    return spend;
  }
  /** Room to give back later, because VERNOT didn't answer. */
  private owe(x: Omit<Owed, "n">): void { this.dir.owed([...this.dir.owed().filter((o) => o.ref !== x.ref), { ...x, n: this.dir.turn() }].slice(-200)); }
  private async settle(net: Net): Promise<void> {
    for (const x of this.dir.owed()) if (await this.lower(net, { ref: x.ref, total: 0 }, x.to, x.currency, x.n)) this.dir.owed(this.dir.owed().filter((o) => o.ref !== x.ref || o.n !== x.n)); else return;
  }
  private spendOf(id: string): Spend | undefined { return this.dir.read(id)?.notes?.spend as Spend | undefined; }
  /** Gives room back in the monthly total. Without an answer it stays taken, and the next look at the agreement tries again. */
  private lower(net: Net, spend: Spend, to: number, currency?: string, n = this.dir.turn()): Promise<boolean> {
    return !this.o.apiKey || net.down ? Promise.resolve(false) : takeSpend(net.fetch, this.api, this.o.apiKey, { key_id: this.me, ref: spend.ref, n, total: to ? amountText(to, currency) : null, less: true }).then(() => true, () => false);
  }
  /** After each look at an agreement: when less is owed than was taken for it, the rest goes back. */
  private async freed(id: string, net: Net, to: number, currency?: string): Promise<void> {
    await this.settle(net);
    const spend = this.spendOf(id);
    if (spend && to < spend.total && await this.lower(net, spend, to, currency)) this.dir.keep(id, { notes: { spend: { ...spend, total: to } } });
  }
  /** Refuses what is over the top amount an owner set for this agent. */
  private under(most: { amount: number; currency: string } | undefined, total: number, currency?: string): void {
    if (!most || !total) return;
    if (most.currency !== currency) throw new JobRefusedError(`an owner of this account set a limit in ${most.currency} for this agent, and this agreement is in ${currency}. A person has to do this one`);
    if (total > most.amount) throw new JobRefusedError(`an owner of this account set a limit of ${amountText(most.amount, most.currency)} for this agent, and this is ${amountText(total, currency)}. A person has to do this one`);
  }
  /** Refuses until the people an owner named for this amount said yes to exactly this. Returns their answers, to keep with the agreement. */
  private async backed(net: Net, steps: ApprovalStep[] | undefined, total: number, currency: string | undefined, a: Omit<AgreementAsk, "v" | "agent" | "total" | "salt">, open?: string): Promise<unknown[]> {
    const step = stepFor(steps ?? [], total, currency, readMoney);
    if (!step || !this.o.apiKey) return [];
    const ask: AgreementAsk = { v: 1, agent: this.me, total: amountText(total, currency), salt: askSalt(this.o.identity, this.dir.mark()), ...a }, target = askTarget(ask);
    const rows = await this.rows(open);
    if (rows.some((r) => r.damaged)) throw new JobRefusedError("a saved agreement can't be read, so which yes was already used isn't known. A person has to look at the folder first");
    const spent = new Set([...rows.flatMap((r) => r.approvals ?? []), ...(open ? this.approvals(open) : [])].flatMap((x) => (x as { approval?: { id?: string } }).approval?.id ?? []));
    const gone = (e: unknown): never => { if (e instanceof JobRoomError && e.status === 404) throw new JobRefusedError("an owner of this account asks for approvals, and this server can't carry them yet"); if (e instanceof JobRoomError || e instanceof TypeError) throw new JobRefusedError("VERNOT did not say whether the people who must approve said yes. Try again in a moment"); throw e; };
    const answers = await approvalAnswers(net.fetch, this.api, this.o.apiKey, this.me, target).catch(gone) as unknown[], v = await judge(answers, step, ask, spent, this.now()).catch(() => { throw new JobRefusedError("there are more answers to this than can be looked at, so nothing is signed. Ask for something else, such as another title"); });
    if (v.ok) return answers.filter((x) => v.used.includes((x as { approval: { id: string } }).approval.id));
    const link = askLink(ask, this.o.dashboard);
    if (v.denied) throw new JobRefusedError("a person who has to approve this said no");
    // The link is enough. A company whose dashboard reads its agreements sees the ask there as well.
    await askForApproval(net.fetch, this.api, this.o.apiKey, this.me, target, this.o.showInDashboard ? ask : undefined).catch(gone);
    throw new JobRefusedError(`it is over ${step.over}, so ${v.missing} more ${v.missing === 1 ? "person has" : "people have"} to say yes first. Give them this link: ${link} . Then ask for exactly the same again`, link);
  }
  /** The terms as the people who approve see them. */
  private shown(t: JobTerms): Record<string, unknown> { const { title, steps, pay, finish_by, limits, people, parent, track, worker } = t; return JSON.parse(JSON.stringify({ title, steps, pay, finish_by, limits, people, parent, track, work_email: worker.work_email })); }
  /** Before this agent says yes to work: every rule people set. `ruled`: a rule stands in for a person who says whom to expect. */
  private async mayTake(net: Net, t: JobTerms, c: Company, job: string, what: "accept" | "change" | "check" = "accept", asked = false): Promise<{ ruled: boolean; approvals: unknown[] }> {
    this.keyed();
    const r = await this.rules(net), no = r.companies.map((x) => companyProblem(x, c)).find(Boolean);
    if (no) throw new JobRefusedError(no);
    this.under(r.most, t.max_total, t.currency);
    const backed = async () => what === "check" ? [] : this.backed(net, r.steps, t.max_total, t.currency, { what, with: c as AgreementAsk["with"], job, terms: this.shown(t) }, this.dir.ids().includes(job) ? job : undefined);
    // A person saw exactly this and said yes.
    if (!r.yes || asked) return { ruled: false, approvals: await backed() };
    const rows = await this.rows(job), now = this.now();
    if (rows.some((x) => x.damaged)) throw new JobRefusedError("a saved agreement can't be read, so what this agent took on can't be counted. A person has to accept this one");
    const from = (x: Row) => { const s = x.brief!.state; return s.terms.worker.key_id === this.me && (s.terms.buyer.key_id === c.key || (!!c.site && x.site === c.site)); };
    const lately = (ms: number) => rows.filter((x) => from(x) && x.brief!.joined !== undefined && now - x.brief!.joined < ms).map((x) => x.brief!.state.terms);
    const why = yesProblem(r.yes, t, c, (ms) => lately(ms).reduce((n, x) => n + (x.currency === t.currency ? x.max_total : 0), 0), (ms) => lately(ms).length, readMoney);
    if (why) throw new JobRefusedError(`this agent only accepts on its own what a person's rules cover, and ${why}. A person can open the link and accept it, or change the rules`);
    return { ruled: true, approvals: await backed() };
  }
  /** Before this agent asks a company for work. `email`: the website an open offer asks for. */
  private async mayAsk(net: Net, total: number, currency: string | undefined, c: Company | undefined, email?: string, extraPrivate?: boolean): Promise<{ steps?: ApprovalStep[]; monthly?: true }> {
    const r = await this.rules(net);
    if (r.extraPrivate && !extraPrivate) throw new JobRefusedError("an owner of this account wants every offer Extra private. Make it with extraPrivate, and askEmail with the other company's website");
    for (const x of r.companies) {
      if (!c && x.only && !email) throw new JobRefusedError("this account deals only with the companies on its list. Say which one with `to`, or ask for a work email at its website with askEmail");
      const no = companyProblem(c ? x : { ...x, only: x.only && !!email }, c ?? { site: email });
      if (no) throw new JobRefusedError(no);
    }
    this.under(r.most, total, currency);
    return r;
  }
  /** Refuses what would go over the limit a person set. An offer that ran out keeps its place until it is withdrawn, because a yes to it may still be on its way. */
  private async allow(rows: Row[], total: number, currency?: string): Promise<void> {
    // A person who sees the total and says yes to it is the limit.
    if (!total || (this.o.person && !this.limit)) return;
    if (!this.limit) throw new JobRefusedError("nobody has set how much this side may agree to pay. A person sets monthlyLimit first (VERNOT_AGREEMENTS_LIMIT for the MCP tools)");
    if (this.limit.currency !== currency) throw new JobRefusedError(`the limit is in ${this.limit.currency}`);
    if (this.most !== undefined && !this.o.person && total > this.most) throw new JobRefusedError(`A person has to send this one: it is over ${amountText(this.most, currency)}, the most one agreement may cost without them. Draft it for them to send from the dashboard`);
    const bad = rows.find((r) => r.damaged);
    if (bad) throw new JobRefusedError(`the limit can't be counted while a saved agreement can't be read: ${bad.id}.json. Take it in again, or have a person move that file away`);
    const month = new Date(this.now()).toISOString().slice(0, 7), now = (at: number) => new Date(at).toISOString().startsWith(month), { amount: limit } = this.limit;
    const sum = (l: Row[]) => l.reduce((n, r) => n + (r.brief!.state.terms.currency === currency && r.brief!.state.terms.buyer.key_id === this.me && [r.brief!.offered, ...r.brief!.more].some(now) && !this.talks.replaced(r.id) && !this.talks.dropped(r.id) ? promised(r.brief!.state) : 0), 0);
    if (sum(rows) + total > limit) await this.runOut(rows);
    const used = sum(rows);
    if (used + total > limit) throw new JobRefusedError(`over the limit a person set: ${amountText(limit, currency)} a month, ${amountText(used, currency)} of it already promised`);
  }
  /** Takes back our offers that ran out, so they count for nothing. How many there were. */
  private async runOut(rows: Row[]): Promise<number> {
    const out = rows.filter((x) => x.brief?.state.status === "expired" && !this.talks.pending(x.id) && x.brief.state.terms.buyer.key_id === this.me);
    for (const r of out) {
      const v = await this.one(r.id, async (h) => {
        const seen = await this.sync(h);
        if (seen.status === "expired" && !seen.mailbox) await h.job.cancel("The offer ran out.");
        await this.sync(h);
        return { state: h.job.state() };
      });
      r.brief = { ...r.brief!, state: v.state };
    }
    return out.length;
  }
  private build(i: OfferInput): { title: string; steps: JobStep[]; maxTotal: number; currency?: string; pay?: JobTerms["pay"]; finishBy: string } {
    let m = i.price ? readMoney(i.price) : undefined;
    const finishBy = isoTime(i.finishBy);
    if (i.template) {
      const t = JOB_TEMPLATES.find((x) => x.id === i.template), d = i.details ?? {}, f = t && FIELDS[t.id];
      if (!t || !f) throw new TypeError(`there is no template "${i.template}", only ${JOB_TEMPLATES.map((x) => x.id).join(", ")}`);
      if (i.steps) throw new TypeError("give a template or your own steps, not both");
      if (!m) throw new TypeError("a template needs a price");
      const may: Record<string, string> = { ...f.may, ...SHARED };
      for (const [k, is] of Object.entries(f.need)) if (!IS[is](d[k])) throw new TypeError(`${t.id} needs details.${k}: ${is}`);
      for (const [k, v] of Object.entries(d)) { const is = f.need[k] ?? may[k]; if (!is) throw new TypeError(`${t.id} has no details.${k}`); if (!IS[is](v)) throw new TypeError(`details.${k} is ${is}`); }
      return { ...(t as (x: unknown) => { title: string; steps: JobStep[]; maxTotal: number })({ ...d, ...(d.code ? { code: codeHash(d.code as string) } : {}), price: m.amount, currency: m.currency, ...(i.title ? { title: i.title } : {}) }), finishBy };
    }
    if (!i.steps?.length || !i.title) throw new TypeError("give a template, or a title and steps");
    const prices = i.steps.flatMap((s) => (s.price ? [readMoney(s.price)] : []));
    if (!m && prices.length) m = { amount: prices.reduce((n, p) => n + p.amount, 0), currency: prices[0].currency };
    const steps = this.ownSteps(i.steps, m?.currency), sum = steps.reduce((n, s) => n + (s.max_amount ?? 0), 0);
    if (sum !== (m?.amount ?? 0)) throw new TypeError(`the prices of the steps add up to ${amountText(sum, m?.currency)}, not the price`);
    return { title: i.title, steps, maxTotal: m?.amount ?? 0, ...(m ? { currency: m.currency, pay: STANDARD_PAY } : {}), finishBy };
  }

  private ownSteps(list: NonNullable<OfferInput["steps"]>, currency?: string): JobStep[] {
    return list.map((s) => {
      labels(s.id, s.files ?? []);
      const p = s.price ? readMoney(s.price) : undefined;
      if (p && p.currency !== currency) throw new TypeError(`step ${s.id}: the prices of the steps are in the currency of price`);
      // Money is only owed for a step the buyer checked itself.
      return { id: s.id, kind: TASK_KIND, by: "worker", title: short(s.what), input: { what: s.what }, ...(s.after ? { after: s.after } : {}), ...(p ? { max_amount: p.amount } : {}), proof: { other_side: true, ...(s.files?.length ? { files: s.files } : {}) } };
    });
  }

  /** Exchanges news. What is signed is already saved, so no connection is not an error here. */
  private async sync(h: Here, again = false): Promise<AgreementView> {
    if (!h.link) return this.show(h);
    if (h.net.down) return this.show(h, { mailbox: "no_answer" });
    try {
      const room = await joinJobRoom(h.link, { ...this.roomOptions(h.net), ...(h.after ? { after: h.after } : {}), ...(this.talks.waits(h.job.id) ? { waits: true } : {}), unseen: (hash: string) => !h.was.has(hash) }), { accountProblem, after, takenBy, until, seen, full, takenBack, unread, unopened } = await room.sync(h.desk, h.job);
      if (takenBy) { h.taken = true; throw new JobRefusedError(TAKEN); }
      // With it goes when the mailbox had each entry, so the next call need not fetch them all again.
      await h.desk.saveJob(h.job);
      // Going on from where we were, only the new ones were counted.
      h.unopened = (h.after ? h.unopened ?? 0 : 0) + (unopened ?? 0);
      h.after = after; h.unread = unread;
      if (takenBack) throw new JobRefusedError(FIRST);
      if (h.job.role === "worker" && h.job.log.events().some((e) => e.event === "accept")) h.there = true;
      h.emailAt = room.emailAt(h.job.role === "worker" ? this.me : h.job.partner, h.job.state().terms.worker.work_email) ?? h.emailAt;
      h.siteAt = room.siteAt(h.job.partner) ?? h.siteAt;
      if (h.job.role === "buyer" && !h.site && !h.job.log.open) {
        h.sites = room.named(h.job.partner, h.sites);
        // A website that doesn't answer is given a minute, so not every call waits for it.
        if (!(h.slow && this.now() - h.slow < 60_000)) {
          const from = Date.now();
          h.site = (await room.siteOf(h.job.partner, h.sites)) ?? undefined;
          h.slow = !h.site && Date.now() - from > 2_000 ? this.now() : undefined;
        }
        // The list was asked without a website. Now there is one, so it is asked again.
        if (h.site) { h.sites = undefined; if (h.barred === "") h.barred = undefined; }
      }
      await this.careful(h);
      if (h.unlink && h.job.log.events().some((e) => e.event === "accept")) h.unlink = false;
      // Deleting it now could wipe a yes. The next look tries again.
      if (unread && h.job.role === "buyer" && (h.unlink || h.job.state().status === "offered")) return this.show(h, { notice: `${h.unlink ? "You cancelled this, and the link is not deleted yet. " : ""}${UNREAD_YES[unread]}` });
      // A negotiation whose record split before a yes can't take a cancel any more, and binds nobody.
      if (h.unlink && this.o.apiKey && ["declined", "cancelled", "forked"].includes(h.job.state().status)) return await this.unlink(h, seen, again);
      // The sender can shorten its mailbox at any time, and the other side would only see it gone.
      const { status, pay } = h.job.state(), left = until ? Date.parse(until) - this.now() : Infinity;
      if (!accountProblem && left < 8 * 86_400_000 && (["working", "late", "done", "disputed"].includes(status) || (status === "cancelled" && !overForNothing(h.job.state())) || (pay?.amount && pay.status !== "received")))
        return this.show(h, { notice: `The mailbox is deleted on ${until!.slice(0, 10)}, and this isn't over yet. Save the agreement to a file before then, and sign what is left in time.` });
      if (!accountProblem && full && h.job.role === "buyer" && (["offered", "working", "late", "done", "disputed"].includes(status) || (pay?.amount && pay.status !== "received")))
        return this.show(h, { notice: status === "offered" ? OFFER_FULL : OTHERS_FULL });
      return this.show(h, accountProblem ? { notice: `The agreement is fine, but VERNOT Cloud could not update your account (${accountProblem}). ${/key|auth/.test(accountProblem) ? "If you replaced the API key, a person has to set the new one" : "It is tried again next time"}.` } : {});
    } catch (e) {
      // What is signed is saved. Only a mailbox that can't be reached or takes no more is no error; a bug or a wrong answer is.
      if (h.taken) throw e;
      if (e instanceof JobRoomError && e.status === 404) return this.show(h, { mailbox: "gone" });
      if (e instanceof JobRoomError && e.code === "room_full") return this.show(h, { mailbox: "full" });
      if (e instanceof JobRoomError && e.status && e.status < 500 && e.status !== 429) throw e;
      if (!(e instanceof JobRoomError) && !(e instanceof TypeError && !h.net.down) && !h.net.down) throw e;
      h.net.down = true;
      return this.show(h, { mailbox: "no_answer", ...(h.unlink ? { notice: STILL_OPEN } : {}) });
    }
  }
  /** What the record alone can't say, looked up before a buyer hears that money is okay to pay. */
  private async careful(h: Here): Promise<void> {
    if (h.copy && (h.copy !== COPY || h.whole === "file")) {
      const own = h.job.role === "buyer" ? await this.madeIt(h.only ?? parseJobLink(h.link ?? "")?.id, h.net) : undefined;
      // A key made for one agreement comes with its link, so nobody else can send one that fits it.
      h.copy = own === undefined ? (h.whole || this.o.seed ? undefined : COPY_ASK) : own === null ? COPY_UNSURE : own ? undefined : COPY;
      // A whole file of their own is the copy that COPY asks for. A link is not: somebody else may have made its mailbox.
      // The link stays until their own one comes: entries can still go out through it.
      if (own === false && h.whole === "file") { h.copy = undefined; this.dir.keep(h.job.id, { notes: { unsure_link: true } }); }
    }
    this.halt(h);
    if (h.job.role !== "buyer" || h.job.log.open) return;
    // Nobody could look at who takes an open offer before it was taken.
    if (h.job.state().terms.worker.invite && h.barred !== "") h.barred = await this.whoTook(h);
    // Money that was already due waits too. Without an answer, what was last known stands.
    if (h.job.state().pay?.status === "okay") h.stolen = await keyGone(h.net.fetch, this.api, h.job.partner).then((g) => g === "stolen", () => h.stolen);
  }
  /** Did our account make this mailbox? Null: VERNOT did not say. Undefined: without an API key nobody can ask. */
  private async madeIt(id: string | undefined, net: Net): Promise<boolean | null | undefined> {
    return id && this.o.apiKey ? ownRoom({ apiKey: this.o.apiKey, id, apiUrl: this.api, fetch: net.fetch }) : undefined;
  }
  /** Agreements that nothing may be signed for, and why. */
  private readonly halted = new Map<string, string>();
  private halt(h: Here): void { if (h.copy) this.halted.set(h.job.id, h.copy); else this.halted.delete(h.job.id); }
  /** The first answer about an agreement this computer did not have. The mailbox may not answer in between, and the lookups still count. */
  private async fresh(h: Here): Promise<AgreementView> {
    const v = await this.sync(h);
    if (h.link && !v.mailbox) return v;
    await this.careful(h);
    return this.show(h, { ...(v.mailbox ? { mailbox: v.mailbox } : {}) });
  }
  /** Undefined: not known yet, so it is looked at again. */
  private async whoTook(h: Here): Promise<string | undefined> {
    const email = h.emailAt ? h.job.state().terms.worker.work_email : undefined, c = { key: h.job.partner, ...(h.site ? { site: h.site } : {}), ...(email ? { email } : {}) };
    const busy = await this.talks.taker(h.job.partner, h.job.id, h.job.log.events()[0].ts);
    if (busy) return busy;
    try { return (await this.rules(h.net)).companies.map((x) => companyProblem(x, c)).find(Boolean) ?? (busy === null ? undefined : ""); } catch (e) { if (e instanceof JobRefusedError || e instanceof JobRoomError || e instanceof TypeError) return "the list of companies this account deals with could not be read"; throw e; }
  }
  private show(h: Here, more: Pick<AgreementView, "mailbox" | "notice"> = {}): AgreementView {
    const { job, link, site, invite, emailAt, siteAt, barred, stolen, copy, there } = h;
    const v: AgreementView = { ...describe(job.state(), this.me, { lent: this.lent, link, site, siteAt, emailAt, barred, stolen, copy, invite, wrongKey: job.privateKey() === null, hidden: this.dir.read(job.id)?.notes?.hidden === true, held: job.role === "worker" ? job.log.keys.worker : undefined }), ...more }, events = job.log.events(), notes = events.filter((e) => e.event === "note").map((e) => ({ by: e.by, text: String(e.body.text) }));
    if (job.role === "worker" && job.state().terms.worker.invite && ["working", "late"].includes(v.status) && !events.slice(events.findIndex((e) => e.event === "accept") + 1).some((e) => e.by === "buyer"))
      v.notice ??= `The buyer has not answered since you accepted, so only your side has signed that this work is yours. ${events.some((e) => e.event === "start") ? "Ask them for a note or a call if you don't hear from them." : "For a larger job, ask them for a note or a call before you start."}`;
    // A yes signed with no connection may have found no mailbox. Whether it arrived is known once we saw it there, or once the buyer said something after it.
    if (more.mailbox === "gone" && !there && job.role === "worker" && ["working", "late"].includes(v.status) && !events.slice(events.findIndex((e) => e.event === "accept") + 1).some((e) => e.by === "buyer")) { v.notice = LOST_YES; v.next = [LOST_YES]; }
    if (v.you === "buyer" && unshown(job.state(), emailAt)) v.work_email_unconfirmed = true;
    if (v.you === "buyer" && barred) v.company_barred = true;
    if (v.you === "buyer" && unshown(job.state(), emailAt)) v.notice = `This agreement asked for a work email at ${job.state().terms.worker.work_email}. The other side signed that it confirmed one, but VERNOT Cloud has no record of it. Don't let the work start before you have spoken to that company.`;
    if (v.you === "buyer" && barred) v.notice = `${barred[0].toUpperCase()}${barred.slice(1)}. It took an open offer. Nothing is okay to pay until a person has looked at it: cancel the agreement, or ${barred.startsWith(MEANWHILE) ? `let it go on: npx @vernotprotocol/mcp agreement clear ${job.id}` : "change the list"}.`;
    if (job.log.odd.length) v.notice ??= ODD;
    if (copy) { const say = `${copy[0].toUpperCase()}${copy.slice(1)}.`; if (copy === COPY_ASK) v.notice ??= say; else v.notice = say; }
    if (notes.length) v.notes = notes.slice(-20);
    if (v.extra_private && h.unopened) { v.extra_private.unopened = h.unopened; v.notice ??= `${h.unopened === 1 ? "1 entry" : `${h.unopened} entries`} in the mailbox can't be opened with either company's key. ${h.unopened === 1 ? "It counts" : "They count"} for nothing here: somebody with the link may have put ${h.unopened === 1 ? "it" : "them"} there.`; }
    if (v.extra_private?.wrong_key) {
      const s = job.state(), by = s.terms.pay?.silence_hours && s.private_since ? new Date(Date.parse(s.private_since) + s.terms.pay.silence_hours * 3_600_000).toISOString() : null, late = by !== null && Date.parse(by) <= this.now(), safe = s.disputes.includes(job.role);
      v.notice = `${WRONG_KEY[0].toUpperCase()}${WRONG_KEY.slice(1)}. ${job.role !== "buyer" ? "Talk to the other company and make a new agreement." : safe ? "Your dispute is signed, so nothing you couldn't read becomes owed because you were silent. Make a new offer if you still want the work." : `Cancel it${s.cancelledBy.includes("buyer") ? " once more" : ""}${by && !late ? ` before ${by.slice(0, 10)}` : " now"}. That signs a dispute too${late ? ". The time to answer has run out, so the other company may say that money is owed for work you can't read. The dispute says why it isn't" : ", so work you can't read never becomes owed because you were silent"}.`} Everyone with the link can read what is written here from now on.`;
      v.next = [v.notice];
    }
    const yes = events.find((e) => e.event === "accept"); if (yes) v.agreed_at = new Date(yes.ts).toISOString(); else delete v.accepted;
    if (v.status === "offered" && v.you === "buyer" && notes.some((n) => n.by === "worker")) v.next = ["The other company wrote back instead of accepting: see notes. To change the terms, cancel this offer and make a new one. It can still accept this one."];
    const stepOf = new Map(events.filter((e) => e.event === "start").map((e) => [e.hash, String(e.body.step)]));
    v.history = events.slice(-60).map((e) => {
      const step = e.event === "start" ? String(e.body.step) : stepOf.get(String(e.body.start)), text = e.body.reason ?? e.body.text ?? e.body.how ?? e.body.ref;
      return { at: new Date(e.ts).toISOString(), by: e.by, did: e.event === "result" ? (e.body.ok ? "handed in" : "said it failed") : e.event === "check" ? (e.body.ok ? "said it is right" : "said it is not right") : DID[e.event] ?? e.event, ...(step ? { step } : {}), ...(typeof text === "string" ? { text } : {}) };
    });
    this.talks.view(job, v);
    for (const s of v.steps) {
      const o = s.by === job.role && s.status === "started" ? job.log.openStart(s.id) : undefined, at = job.log.resultTimes(s.id);
      if (o) s.witness_this = { job: job.id, start: o.hash, step: s.id };
      if (at) { s.signed_at = at.signed; if (at.arrived) s.arrived_at = at.arrived; }
    }
    // Taken back before anyone was bound: there is nothing to keep up by file.
    if (v.notice === OTHERS_FULL || v.notice === OFFER_FULL) v.next = [...v.next.filter((x) => x !== NOTHING), v.notice];
    const nobody = v.negotiation?.status === "over" && !events.some((e) => e.event === "accept");
    if ((v.mailbox === "gone" && !nobody) || v.mailbox === "full") v.next = [...v.next.filter((x) => x !== NOTHING), `The mailbox ${v.mailbox === "gone" ? "is gone" : "is full"}, so what you sign no longer reaches the other company by itself. Save this agreement to a file and send it to them; they take it in, and you do the same with theirs.`];
    h.told = v.you === "buyer" && v.payment?.status === "okay";
    return asRead(v);
  }

  /** How every agreement here stands, from the short copy where that is still good. */
  private async rows(but?: string): Promise<Row[]> {
    const out: Row[] = [];
    for (const id of this.dir.ids()) {
      if (id === but) continue;
      try {
        const k = this.dir.read(id), b = k?.notes?.brief as Brief | undefined, now = this.now();
        if (!k?.events.length) continue;
        const brief = b && b.entries === k.events.length && now >= b.at && (b.until === null || now < b.until) ? b : await this.one(id, async (h) => briefOf(h.job, this.now()));
        out.push({ id, brief, ...(k.notes?.hidden === true ? { hidden: true } : {}), ...(k.notes?.wrong_key === true ? { wrongKey: true } : {}), ...(k.link ? { link: k.link } : {}), ...(typeof k.notes?.website === "string" ? { site: k.notes.website } : {}), ...(typeof k.notes?.emailAt === "string" ? { emailAt: k.notes.emailAt } : {}), ...(Array.isArray(k.notes?.approvals) ? { approvals: k.notes.approvals } : {}), ...(k.notes?.stolen === true ? { stolen: true } : {}), ...(typeof k.notes?.copy === "string" ? { copy: k.notes.copy } : {}), ...(typeof k.notes?.barred === "string" ? { barred: k.notes.barred } : {}), ...(typeof k.notes?.reference === "string" ? { reference: k.notes.reference } : {}), ...(typeof k.notes?.from === "string" ? { from: k.notes.from } : {}), ...(k.notes?.invite ? { invite: k.notes.invite as Invite } : {}) });
      } catch (e) { out.push({ id, damaged: (e as Error).message }); }
    }
    return out;
  }
  private remember({ job, after, site, taken, there, unlink, emailAt, siteAt, barred, stolen, copy, told, sites, slow, unopened }: Here): void {
    // Somebody else has this one, so there is nothing of ours to keep.
    if (taken) this.dir.drop(job.id); else this.dir.keep(job.id, { notes: { brief: briefOf(job, this.now()), after, ...(there ? { there } : {}), ...(unlink !== undefined ? { unlink } : {}), ...(site ? { website: site } : {}), ...(emailAt ? { emailAt } : {}), ...(siteAt ? { siteAt } : {}), barred, stolen, copy, told, sites, slow, unopened: unopened || undefined, wrong_key: job.privateKey() === null || undefined, shown: lastOf(job) } });
  }

  private here(desk: JobDesk, x: LoadedJob): Here {
    const n = x.notes as Kept["notes"];
    const h: Here = { desk, job: x.job, was: seenBy(x.job, n?.shown), ...(x.link ? { link: x.link } : {}), ...(Array.isArray(n?.sites) ? { sites: n.sites as string[] } : {}), ...(typeof n?.slow === "number" ? { slow: n.slow } : {}), ...(typeof n?.website === "string" ? { site: n.website } : {}), ...(typeof n?.emailAt === "string" ? { emailAt: n.emailAt } : {}), ...(n?.there === true ? { there: true } : {}), ...(n?.unlink === true ? { unlink: true } : {}), ...(typeof n?.siteAt === "string" ? { siteAt: n.siteAt } : {}), ...(typeof n?.barred === "string" ? { barred: n.barred } : {}), ...(n?.stolen === true ? { stolen: true } : {}), ...(typeof n?.copy === "string" ? { copy: n.copy } : {}), ...(n?.told === true ? { told: true } : {}), ...(typeof n?.unopened === "number" ? { unopened: n.unopened } : {}), ...(n?.invite ? { invite: n.invite as Invite } : {}), ...(typeof n?.after === "number" ? { after: n.after } : {}), net: this.net() };
    this.halt(h);
    return h;
  }
  /** One agreement, opened and checked, with nobody else at it. Others go on meanwhile. */
  private one<T>(idOrLink: string, f: (h: Here) => Promise<T>): Promise<T> {
    const id = this.idOf(idOrLink);
    if (!id) return Promise.reject(new JobRefusedError(NOT_HERE));
    return this.locked(id, async () => {
      const desk = this.desk(), x = await this.dir.open(desk, id);
      if (!x) throw new JobRefusedError(NOT_HERE);
      const h = this.here(desk, x);
      try { return await f(h); } finally {
        this.remember(h);
        const s = h.job.state();
        if (!h.taken && s.terms.buyer.key_id === this.me) await this.freed(h.job.id, h.net, this.talks.replaced(h.job.id) || this.talks.dropped(h.job.id) ? 0 : promised(s), s.terms.currency);
      }
    });
  }
  /** What counts against the monthly limit goes one at a time for the whole folder. Taken before any agreement's own lock, never after. */
  private with<T>(f: () => Promise<T>): Promise<T> { return this.locked("in-use", f); }
  /** One at a time per name, across programs: two that sign from different copies would contradict each other. */
  private locked<T>(name: string, f: () => Promise<T>): Promise<T> {
    const p = (this.tails.get(name) ?? Promise.resolve()).then(async () => {
      const free = await this.dir.lock(name);
      try { return await f(); } finally { free(); }
    });
    const tail = p.then(() => undefined, () => undefined).then(() => { if (this.tails.get(name) === tail) this.tails.delete(name); });
    this.tails.set(name, tail);
    return p;
  }
}
/** The sender shows nothing until whoever has the link confirms a work email at `site`: emailCode(), then confirmEmail(). */
export class HiddenAgreementError extends JobRefusedError {
  constructor(readonly site: string) { super(`the sender shows this only to people at ${site}. Confirm a work email there first`); this.name = "HiddenAgreementError"; }
}
/** The place of our newest entry, or -1. */
const lastOf = (job: Job): number => job.log.events().reduce((n, e) => (e.by === job.role ? Math.max(n, e.n) : n), -1);
/** What somebody here may have been shown: all but our entries after `shown`, which a program that stopped halfway left behind. */
const seenBy = (job: Job, shown?: unknown): Set<string> => new Set(job.log.events().filter((e) => e.by !== job.role || typeof shown !== "number" || e.n <= shown).map((e) => e.hash));
/** Says which file label can't be used, and why. The terms only take short plain ones. */
function labels(step: string, all: string[], most = 16): void {
  const bad = all.find((l) => typeof l !== "string" || !FILE_LABEL.test(l));
  if (bad !== undefined) throw new TypeError(`step ${step}: the file label ${JSON.stringify(bad)} can't be used. A label is a short name such as "clean csv", not a file name: at most 40 small letters, numbers, spaces, _ or -, and no dot`);
  if (all.length > most || new Set(all).size !== all.length) throw new TypeError(`step ${step}: name at most ${most} files, each once`);
}
const NOT_HERE = "no such agreement here. Accept its link first, or take it in from its link or a saved file if this folder was lost";
const needsEmail = (site: string) => `this offer asks for a work email at ${site}. Confirm one first`;
const NOTHING = "Nothing now.";
const TAKEN = "someone else used this link first, and it works once. If that was not you, tell the company that sent it";
const siteName = (x: string): string | null => normalizeOwnerDomain(x.trim().replace(/^https?:\/\//i, "").replace(/[/?#].*$/, "").replace(/^www\./i, ""));
/** A line of at most 200 characters, cut between words. */
const OLD_KEY = "that key was reported lost or stolen, or was replaced. Ask the company for its new one";
const short = (x: string): string => { const c = Array.from(x); return c.length <= 200 && x.length <= 200 ? x : `${c.slice(0, 150).join("").replace(/\s+\S*$/, "").slice(0, 198)}…`; };
const DID: Record<string, string> = { offer: "offered", accept: "accepted", decline: "declined", start: "started", change: "asked to change it", agree: "agreed to the change", refuse_change: "refused the change", done: "finished", confirm: "confirmed", paid: "said it is paid", received: "said the money arrived", cancel: "cancelled", dispute: "opened a dispute", settle: "settled the dispute", note: "wrote", close: "offered to end it", agree_close: "agreed to end it", refuse_close: "refused to end it", funded: "set the money aside" };
const isoTime = (x: string): string => {
  const d = new Date(x);
  // 30 February would quietly become 2 March.
  const day = /^(\d{4})-(\d\d)-(\d\d)/.exec(x);
  if (!Number.isFinite(d.getTime()) || (day && new Date(Date.UTC(+day[1], +day[2] - 1, +day[3])).getUTCDate() !== +day[3])) throw new TypeError("finishBy is a date and time, like 2027-01-05T17:00:00Z");
  return d.toISOString();
};
/** What an offer of ours takes of the monthly total an owner set: a random reference, and how much. */
interface Spend { ref: string; total: number }
function briefOf(job: Job, now: number): Brief {
  const ev = job.log.events();
  return { entries: job.record().length, at: now, until: job.log.changesAt(now), state: job.state(), offered: job.log.offer.ts, joined: grew(ev), more: promises(ev), key: offerKey(job.log.offer.body.terms as JobTerms) };
}
/** When the work was accepted, or last agreed to grow. It counts in full from then on, so old work that grows can't pass a total. */
function grew(ev: ReturnType<Job["log"]["events"]>): number | undefined {
  let at: number | undefined, sum = 0, asked = 0;
  for (const e of ev) {
    const n = (e.body.terms as JobTerms | undefined)?.max_total;
    if (e.event === "offer") sum = n ?? 0; else if (e.event === "accept") at = e.ts; else if (e.event === "change") asked = n ?? 0;
    else if (e.event === "agree") { if (asked > sum) at = e.ts; sum = asked; }
  }
  return at;
}
/** When the buyer offered money again: every early end it offered or agreed to, and each raise that was agreed or still waits. A raise counts in the month it was asked for, like an offer. */
function promises(ev: ReturnType<Job["log"]["events"]>): number[] {
  const at: number[] = [];
  let sum = 0, asked: { ts: number; sum: number } | undefined;
  for (const e of ev) {
    const n = (e.body.terms as JobTerms | undefined)?.max_total ?? 0;
    if (e.event === "offer") sum = n; else if ((e.event === "close" && e.by === "buyer") || e.event === "agree_close") at.push(e.ts); else if (e.event === "change") asked = { ts: e.ts, sum: n }; else if (e.event === "refuse_change") asked = undefined;
    else if (e.event === "agree" && asked) { if (asked.sum > sum) at.push(asked.ts); sum = asked.sum; asked = undefined; }
  }
  return asked && asked.sum > sum ? [...at, asked.ts] : at;
}
/** Cancelled with nothing owed, and nothing left that could still make it owed. */
const overForNothing = (s: JobState): boolean => s.status === "cancelled" && !s.pay?.amount && !s.closing && s.pay?.status !== "not_yet" && !Object.values(s.steps).some((x) => x.status === "to_check");
/** The most the buyer may still owe for an agreement, or has owed. */
function promised(s: JobState): number {
  if (s.status === "declined") return 0;
  if (s.closed) return s.closed.amount;
  if (s.status === "confirmed") return s.reserved;
  if (s.cancelledBy.length) return Math.max(s.reserved, s.closing?.by === "buyer" ? s.closing.amount : 0);
  return Math.max(s.terms.max_total, s.change?.max_total ?? 0);
}
export type { Agreements };
export const agreements = (o: AgreementsOptions): Agreements => new Agreements(o);

/** `held`: the key id of the invite this side holds to an open offer. `lent`: an agent signs with a key that came in a private link. */
/** What a step asks for: the whole text where there is one, since a title can leave the rest out. */
const says = (x: JobTerms["steps"][number]): string => (x.kind === TASK_KIND && typeof (x.input as { what?: unknown } | undefined)?.what === "string" ? (x.input as { what: string }).what : x.title ?? x.id);
/** Everything a change does to work both already agreed to. The buyer's own code can change any step that has not started. */
function rewritten(t: JobTerms, c: JobTerms): string[] {
  const out: string[] = [], same = (a: unknown, b: unknown) => jcs(JSON.parse(JSON.stringify(a ?? null))) === jcs(JSON.parse(JSON.stringify(b ?? null))), cash = (n?: number) => (n ? amountText(n, c.currency) : "nothing");
  for (const was of t.steps) {
    const x = c.steps.find((y) => y.id === was.id), name = `"${says(was)}"`;
    if (!x) { out.push(`${name} is taken out`); continue; }
    if (same(was, x)) continue;
    if (says(x) !== says(was)) out.push(`${name} becomes "${says(x)}"`);
    if (x.max_amount !== was.max_amount) out.push(`${name} pays ${cash(x.max_amount)}, not ${cash(was.max_amount)}`);
    if (!same(x.proof, was.proof)) out.push(`${name} needs other proof`);
    const rest = ({ title: _, max_amount: __, proof: ___, input: ____, ...r }: JobTerms["steps"][number]) => r;
    if (!same(rest(x), rest(was)) || (!same(x.input, was.input) && says(x) === says(was)) || (x.title !== was.title && says(x) === says(was))) out.push(`${name} has other details`);
  }
  if (!same(t.limits, c.limits)) out.push("The limits are different");
  return out;
}
const added = (t: JobTerms, c: JobTerms) => c.steps.filter((x) => !t.steps.some((y) => y.id === x.id));
/** A change in one line for a person. The added steps are in full in `asked.added`. */
function changed(t: JobTerms, c: JobTerms): string {
  const cash = (n: number) => (c.currency ? amountText(n, c.currency) : "no money");
  return [
    ...(c.title !== t.title ? [`it is called "${c.title}"`] : []), ...(c.max_total !== t.max_total ? [`it costs at most ${cash(c.max_total)}, not ${cash(t.max_total)}`] : []), ...(c.finish_by !== t.finish_by ? [`the finish time is ${c.finish_by}, not ${t.finish_by}`] : []),
    ...added(t, c).map((x) => `a new step ${x.id}, "${says(x)}"${x.max_amount ? `, for up to ${cash(x.max_amount)}` : ""}${x.proof?.files?.length ? `, with files: ${x.proof.files.join(", ")}` : ""}`), ...rewritten(t, c),
  ].join("; ") || "nothing you can see differs";
}
/** What answer() says when the question it was given is no longer the one that waits. */
export const ASKED_ELSE = "they asked for something else meanwhile. Read it again before you answer";
export const askedId = (s: Pick<JobState, "change" | "closing">): string => sha256Text(jcs({ change: s.change ?? null, closing: s.closing ?? null }));
/** The other side says it confirmed a work email, and VERNOT Cloud does not. */
const unshown = (s: JobState, emailAt?: string): boolean => !!s.terms.worker.work_email && !!s.checks && !emailAt;
function describe(was: JobState, me: string, { link, site, siteAt, emailAt, barred, stolen, copy, invite, held, lent, hidden, wrongKey }: { wrongKey?: boolean; lent?: boolean; hidden?: boolean; barred?: string; stolen?: boolean; copy?: string; link?: string; site?: string; siteAt?: string; emailAt?: string; invite?: Invite; held?: string }): AgreementView {
  // An agent handed the buyer's key in a link can't tell whose bill it is, and no limit was ever checked for it.
  const s = lent && was.terms.buyer.key_id === me && was.pay?.status === "okay" ? { ...was, pay: { ...was.pay, status: "held" as const, why: "this agreement came with a private link, so a person looks whether it is theirs before anything is paid" } }
    : was.terms.buyer.key_id === me && was.pay?.status === "okay" && unshown(was, emailAt) ? { ...was, pay: { ...was.pay, status: "held" as const, why: `VERNOT Cloud has no record of the work email at ${was.terms.worker.work_email} that this agreement asked for` } }
    : was.terms.buyer.key_id === me && was.pay?.status === "okay" && copy && copy !== COPY_ASK ? { ...was, pay: { ...was.pay, status: "held" as const, why: copy } }
    : was.terms.buyer.key_id === me && was.pay?.status === "okay" && barred ? { ...was, pay: { ...was.pay, status: "held" as const, why: barred } }
    : was.terms.buyer.key_id === me && was.pay?.status === "okay" && stolen ? { ...was, pay: { ...was.pay, status: "held" as const, why: "the other company's key was reported lost or stolen. Ask that company, another way than through this agreement, before anything is paid" } }
    : was.terms.buyer.key_id === me && was.pay?.status === "okay" && wrongKey ? { ...was, pay: { ...was.pay, status: "held" as const, why: WRONG_KEY } }
    // Its own two answers disagree, so a person decides. The other company still reads what stood before.
    : was.terms.buyer.key_id === me && was.pay?.status === "okay" && was.forkedBy === "buyer" ? { ...was, pay: { ...was.pay, status: "held" as const, why: "your own company signed two different entries at once, so a person has to look at it" } } : was;
  const t = s.terms, open = isOpen(t), you = t.buyer.key_id === me ? "buyer" : t.worker.key_id === me || (open && held === t.worker.key_id) ? "worker" : "neither", nothing = overForNothing(s), money = (n: number) => (t.currency ? amountText(n, t.currency) : null), other = you === "buyer" ? t.worker : t.buyer;
  const bare = (x: JobTerms["steps"][number]): StepTerms => ({ id: x.id, what: says(x), by: x.by, ...(x.after?.length ? { after: x.after } : {}), ...(x.max_amount ? { most: money(x.max_amount)! } : {}), ...(x.proof ? { needs: x.proof } : {}), ...(x.input !== undefined ? { input: x.input } : {}), ...(x.rules?.length ? { rules: x.rules } : {}) });
  const steps = t.steps.map((x) => { const n = s.steps[x.id]; return {
    ...bare(x), status: n.status,
    ...(n.out !== undefined ? { result: n.out } : {}), ...(n.confirmedBy?.length ? { backed_by: n.confirmedBy } : {}), ...(n.files?.length ? { files: n.files } : {}), ...(n.refusedCheck ? { refused: n.refusedCheck } : {}) }; });
  return {
    id: s.id, ...(link ? { link: open && invite ? `${link}.i${invite.seed}` : link } : {}), title: t.title, status: s.status, you, ...(you === "buyer" ? { your_key_id: me, ...(s.status === "offered" ? { your_code: keyCode(me) } : {}) } : {}), payment_rules: payRules(t.pay), other: { ...(open && you === "buyer" ? { key_id: "" } : { key_id: other.key_id, code: keyCode(other.key_id) }), ...(other.name ? { name: other.name } : {}), ...(site ? { website: site, ...(siteAt ? { website_checked_at: siteAt } : {}) } : {}) }, finish_by: t.finish_by, most: money(t.max_total), used: money(s.reserved), steps,
    ...(open && you === "buyer" ? { open: true as const, ...(invite?.code ? { code: invite.code } : {}) } : {}), ...(open && you === "worker" && t.worker.code ? { needs_code: true as const } : {}),
    ...(s.invited && !["offered", "expired", "declined"].includes(s.status) ? { accepted: { by: s.invited.by, ...(s.invited.name ? { name: s.invited.name } : {}), ...(s.invited.meant ? { meant: s.invited.meant } : {}), ...(s.invited.code ? { with_code: true as const } : {}) } } : {}),
    ...(t.worker.work_email && s.status === "offered" ? { work_email: { site: t.worker.work_email, ...(emailAt && you === "worker" ? { confirmed_at: emailAt } : {}), ...(hidden && you === "buyer" ? { hides_terms: true as const } : {}) } } : {}), ...(s.checks ? { checks: s.checks } : {}),
    ...(t.private ? { extra_private: { ...(s.private_since ? { since: s.private_since } : {}), ...(wrongKey ? { wrong_key: true as const } : {}) } } : {}),
    ...(s.cancelledBy.length ? { cancelled_by: s.cancelledBy } : {}),
    ...(s.pay && !nothing ? { payment: { status: s.pay.status, amount: money(s.pay.amount) ?? "0", ...(s.pay.why ? { why: payWhy(s.pay, t.currency) } : {}), ...(s.pay.stray ? { already_signed: money(s.pay.stray) ?? "0" } : {}), ...(s.pay.owed ? { owed: money(s.pay.owed) ?? "0" } : {}), idempotencyKey: `vernot-job-${s.id}` } } : {}),
    ...(s.change || s.closing ? { asks: [...(s.change ? [`The buyer offers changed terms: ${changed(t, s.change)}`] : []), ...(s.closing ? [`The ${s.closing.by} offers to end it here for ${money(s.closing.amount) ?? "no money"}${s.closing.reason ? `. ${s.closing.by === you ? "You" : "They"} say: "${s.closing.reason.replace(/["\u201c\u201d]/g, "'")}"` : ""}`] : [])] } : {}),
    // With one question from each side, the one this side has to answer.
    ...(s.change && !(you === "buyer" && s.closing?.by === "worker") ? { asked: { id: askedId(s), by: "buyer" as const, what: "change" as const, ...(s.change.title !== t.title ? { title: s.change.title } : {}), ...(s.change.max_total !== t.max_total ? { price: money(s.change.max_total)! } : {}), ...(s.change.finish_by !== t.finish_by ? { finish_by: s.change.finish_by } : {}), steps: added(t, s.change).map(says), ...((more) => (more.length ? { added: more } : {}))(added(t, s.change).map(bare)), ...((also) => (also.length ? { also } : {}))(rewritten(t, s.change)) } }
      : s.closing ? { asked: { id: askedId(s), by: s.closing.by, what: "end" as const, price: money(s.closing.amount) ?? "0", ...(s.closing.reason ? { reason: s.closing.reason } : {}) } } : {}),
    ...(s.status === "offered" ? { open_until: t.accept_by } : {}),
    ...(s.forkedBy ? { two_stories_by: s.forkedBy } : {}),
    next: you === "neither" ? [] : nextFor(s, you, { emailAt, hidden }),
  };
}
/** What a reader without either company's key may be told: the terms both signed, and nothing about how it stands. Some entries may be readable, and a part of them would mislead. */
function closed(v: AgreementView): void {
  v.status = "private"; v.used = null;
  v.steps = v.steps.map(({ result: _, backed_by: __, files: ___, refused: ____, ...s }) => ({ ...s, status: "private" }));
  for (const k of ["payment", "asks", "asked", "cancelled_by", "two_stories_by", "notes", "history", "negotiation"] as const) delete v[k];
  v.next = [...(v.taken ? [`${TAKEN}.`] : []), SHUT];
}
const SHUT = "This agreement is Extra private. Since both companies signed, only they can read how it goes on. If one of them is yours, open it where you signed, or with your private link.";
const CANT_READ = "Your acceptance holds a wrong key, so we can't read your entries.";
/** Letters that draw nothing go before anybody reads it: an agent must not be told something the person beside it can't see. What was signed stays as it is. */
function asRead<T>(v: T): T {
  if (typeof v === "string") return stripInvisible(v) as T;
  if (Array.isArray(v)) return v.map(asRead) as T;
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [stripInvisible(k), asRead(x)])) as T : v;
}
const PAST = "The finish time has passed, so it can't start again.";
const WAYS_OUT = "Ask the buyer in a note for a later finish time, or offer to end it early for a price you both accept";
const LATE_BUYER = "The finish time has passed and the work is not finished. You can wait for work that was started, offer a later finish time, or offer to end it early for a price you both accept.";
/** Why check() has nothing to sign, and what is left to do. */
function notToCheck(s: JobState, step: string, me: string): string {
  const n = s.steps[step], x = s.terms.steps.find((y) => y.id === step);
  if (!n || !x) return `there is no step ${step}`;
  if (x.by === me) return `${step} is your own step, so the other company checks it`;
  if (n.confirmedBy?.some((c) => c.what === "other_company")) return `you already signed that ${step} is right, and that can't be taken back. If it is wrong after all, open a dispute and say why`;
  if (n.refusedCheck !== undefined) return `you already signed that ${step} is not right`;
  return n.status === "ok" ? `${step} does not wait for your check. If it is wrong, open a dispute and say why` : `nothing was handed in for ${step} that you could check`;
}
function nextFor(s: JobState, me: "buyer" | "worker", { emailAt, hidden }: { emailAt?: string; hidden?: boolean } = {}): string[] {
  const t = s.terms, out: string[] = [], late = s.status === "late", open = s.status === "working" || late, mail = t.worker.work_email;
  if (s.status === "offered") return [me === "worker" ? `Read the terms, then accept or decline, or say what you would change.${isOpen(t) && t.worker.code ? " It needs the code that goes with it: ask the company that sent it." : ""}${!mail ? "" : emailAt ? ` Your work email at ${mail} is confirmed, so accepting needs no other code.` : ` Accepting needs a work email at ${mail}: VERNOT Cloud sends a code there.`}`
    : `${isOpen(t) ? `Send the link to the one company you mean: the first to use it has the work.${t.worker.code ? " Pass the code on another way, such as by phone." : ""}` : "Wait for the other company to answer."} To accept, its agent has to know it is really you. Tell them your code (your_code, short for your_key_id) by phone or another way than the link, or your website if it lists your key.${mail ? ` Whoever accepts also types a code sent to a work email at ${mail}.${hidden ? " Until then the link shows them nothing of the terms." : ""}` : ""}`];
  if (overForNothing(s)) return ["It was cancelled, and nothing is owed."];
  if (s.status === "forked") return [s.forkedBy === me ? "Your own key signed two different entries for the same place, so nothing more can be signed here. That happens when two programs or two copies of the folder use one key. Talk to the other company and make a new agreement for what is left."
    : `The ${s.forkedBy} signed two different entries for the same place, so this record can't go on. Save it to a file: it holds both entries. You can still sign a dispute, a note${me === "worker" ? " or received" : ""}.`];
  if (s.closing) out.push(me !== s.closing.by ? `The ${s.closing.by} offers to end it early for ${t.currency ? amountText(s.closing.amount, t.currency) : "no money"}. Agree or refuse.` : "Wait for the answer to ending it early.");
  if (s.change) out.push(me === "worker" ? (["sent", "received"].includes(s.pay?.status ?? "") ? "Refuse the changed terms: it is paid, so more work needs a new agreement." : "Agree to or refuse the changed terms.") : "Wait for the answer to the changed terms.");
  if (me === "buyer" && s.settling) out.push(`Settling your dispute now approves ${s.settling.steps.join(", ")}${t.currency && s.settling.amount ? `, and ${amountText(s.settling.amount, t.currency)} is then owed` : ""}: the time to answer ran out while it was open. If the work is wrong, say no to it with check before you settle.`);
  if (s.status === "disputed" && !s.pay?.stray && s.pay?.status !== "okay" && s.pay?.status !== "sent" && s.pay?.status !== "received") return [...out, `There is a dispute${s.cancelledBy.length ? ` and the ${s.cancelledBy.join(" and the ")} cancelled` : ""}, so nothing is owed for now. Whoever opened it can settle it, or either side can offer an amount to end it.`];
  if (s.status === "disputed") out.push("There is a dispute. Whoever opened it can settle it. It doesn't hold back the money.");
  let stuck = false;
  for (const x of t.steps) {
    const n = s.steps[x.id], ready = (x.after ?? []).every((a) => s.steps[a]?.status === "ok");
    if (open && n.status === "failed" && n.refusedCheck) out.push(x.by === me ? `The other company says ${x.id} is not right: see refused under steps. ${late ? "Open" : "Hand it in again, or open"} a dispute if you don't agree.` : `You said ${x.id} is not right. ${late ? "The finish time has passed, so the other company can hand it in again only if you both agree on a later one." : "The other company can hand it in again."} You can also offer to end it early for a price you both accept.`);
    else if (n.status === "to_check") out.push(x.by === me ? `Wait: the other company still has to check ${x.id}.` : `Look at the result of ${x.id} and check it.`);
    else if ((open || s.status === "cancelled") && x.by === me && n.status === "started") out.push(late ? `Submit the result of ${x.id} at the price it was started at. It is late, so the buyer has to say yes to it. Only say it failed if it did: after the finish time it can't start again.` : `Submit the result of ${x.id}, or say it failed.`);
    else if (open && x.by === me && (n.status === "waiting" || n.status === "failed") && ready && !late) out.push(`Do step ${x.id}. What it asks for is under steps, in the buyer's words.${x.max_amount && t.currency ? ` Say its price when you start it or hand it in: up to ${amountText(x.max_amount, t.currency)}.` : ""}`);
  }
  if (late && !s.change && !s.closing) for (const x of t.steps) if (!x.optional && ["waiting", "failed"].includes(s.steps[x.id].status)) stuck = true;
  if (stuck) out.push(me === "worker" ? `The finish time has passed, so no step can start any more. ${WAYS_OUT}.` : LATE_BUYER);
  else if (late && me === "buyer" && !out.length) out.push(LATE_BUYER);
  if (open && me === "worker" && !s.change && t.steps.every((x) => s.steps[x.id].status === "ok")) out.push("Finish: every step is done.");
  if (s.status === "done" && me === "buyer") out.push("Confirm that the work arrived as agreed, or dispute it.");
  if (me === "buyer" && s.pay?.stray) out.push(`Pay nothing before a person has looked: you already signed that you paid, see payment. They pay only what is missing, then sign paid, in the dashboard they sent it from or with: npx @vernotprotocol/mcp agreement paid ${s.id}`);
  if (s.pay?.status === "okay") out.push(me === "buyer" ? `The money is owed${open ? " now: every step is right, so there is nothing to wait for" : ""}. A person or your payment system pays it; then sign paid.` : `The money is owed to you.${s.pay.amount ? " Look for it at your bank. Once it has arrived, sign received." : ""}`);
  if (s.pay?.status === "sent") out.push(me === "worker" ? "Once the money has arrived, sign received." : "You signed paid. Now the other company signs received once the money has arrived.");
  return out.length ? out : [NOTHING];
}
