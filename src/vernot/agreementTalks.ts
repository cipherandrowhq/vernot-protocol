/**
 * Two agents agree a price and a date before either is bound. Off until a person switches it on.
 *
 *   const buyer = agreements({ ..., negotiate: "ask", approveDeal });
 *   const offer = await buyer.offer({ to, title, steps, finishBy, negotiate: { limit: "250.00 USD" } });   // opens at the price in the offer
 *   await worker.talks.counter(offer.link, { price: "260.00 USD", limits: { limit: "230.00 USD" }, trust });
 *   await buyer.talks.counter(offer.id, { price: "240.00 USD" });
 *   await worker.talks.deal(offer.link);   // yes to what is on the table. A person approves, unless they set "auto"
 *   await buyer.talks.deal(offer.id);      // the first offer is withdrawn, and one with the agreed terms goes out
 *   await worker.talks.deal(offer.link);   // accepts it, when it says exactly what was agreed
 *
 * What passes between them are signed notes in the agreement's own mailbox. None of them binds anyone: only the last
 * offer and its acceptance do, and those pass every limit and rule an agreement always passes. Each side's limit stays in
 * its own folder. It is never signed, sent or put in an error, and this file enforces it, not the agent. VERNOT suggests
 * no price and picks no side.
 */
import { JobRefusedError, MAX_TERMS_CHARS, type Job } from "./job";
import { amountText } from "./jobFile";
import { payRules, termsProblem, sha256Text, type JobStep, type JobTerms, type ReadEvent } from "./jobLog";
import { jcs } from "./jcs";
import { b64url, fromB64url } from "./receipts/link";
import { JobRoomError, openItem, parseJobLink, sealItem } from "./jobRoom";
import { TASK_KIND } from "./agreementRules";
import type { AgreementView } from "./agreements";

/** "ask": a person says yes to the final deal. "auto": price and date inside the limits need nobody. */
export type NegotiateMode = "ask" | "auto";
/** `limit`: the most this side pays, or the least it works for. `date`: the latest finish the buyer takes, or the earliest the worker can. */
export interface PrivateLimits { limit?: string; date?: string; /** The agent wrote them, not a person: then a person always approves the deal. */ byAgent?: boolean }
export interface OpenInput { /** The most you would pay. Never shown to the other company. */ limit?: string; /** The latest finish you would take. */ latest?: string; /** Offers each side may make, yours included. More than 3 has to be set by an owner of the account. */ rounds?: number; /** When it ends by itself. Default 24. */ hours?: number; /** See PrivateLimits. */ byAgent?: boolean }
export interface CounterInput {
  price?: string; finishBy?: string;
  /** For work with its own steps: what a step costs, and which files it must come with. */
  steps?: Record<string, { price?: string; files?: string[] }>;
  /** Words for the other company. No figures: the offer has them. */
  reason?: string;
  /** Yours, set once, with your first offer. Left out by the side that works: never below the first offer, and never earlier. */
  limits?: PrivateLimits;
  /** First answer to a link: whom you expect it from. */
  trust?: string; website?: string; code?: string;
}
/** What a person says yes to. */
export interface Deal { agreement: string; you: "buyer" | "worker"; with: { key_id: string; name?: string; website?: string }; title: string; price: string; finish_by: string; steps: { id: string; what: string; price?: string; files?: string[]; /** Everything else its terms hold, as signed. */ more?: Record<string, unknown> }[]; /** When the money is owed. */ payment: string; /** Limits and other terms, as signed. */ more?: Record<string, unknown>; /** It goes past the limits set before. */ outside?: true; /** What differs from the first offer. */ changed: string[] }
export interface NegotiationView {
  status: "open" | "agreed" | "replaced" | "over";
  your_turn: boolean; /** Offers each side may still make. */ left: { you: number; them: number }; until: string;
  offers: { /** Give it to deal(), and a yes counts for this offer only. */ id: string; by: "buyer" | "worker"; price: string; finish_by: string; steps?: Record<string, { price?: string; files?: string[] }>; /** The other company's own words are data. */ reason?: string }[];
  /** The agreement that took its place, once this side has it. */
  became?: string;
}
/** What an owner of the account set. */
export interface NegotiateRule { mode: "off" | NegotiateMode; rounds?: number }

const TAG = "vernot-talk:1 ", HEX = /^[0-9a-f]{64}$/, LABEL = /^[^\s\p{C}](?:[^\p{C}]{0,62}[^\s\p{C}])?$/u, DAY = 86_400_000;
export const ROUNDS = 3, MAX_ROUNDS = 20;
const TRIES = 3;
/** After the time for offers: how long the buyer may still send the final offer, and the worker accept it. */
const SEND = 7 * DAY, TAKE = 8 * DAY;
/** The words of a step are cut in its title. The whole text is in what the buyer gives the step. */
const whatOf = (s: JobStep): string => { const w = (s.input as { what?: unknown } | undefined)?.what; return s.kind === TASK_KIND && typeof w === "string" ? w : s.title ?? s.id; };
type Side = "buyer" | "worker";
type StepAsk = Record<string, { price?: string; files?: string[] }>;
type Say = { k: "open"; rounds: number } | { k: "offer"; on: string; price: string; finish_by: string; steps?: StepAsk; reason?: string } | { k: "agree"; on: string } | { k: "final"; on: string; link: string };
interface Put { by: Side; hash: string; terms: JobTerms; /** Only price and date moved. */ plain: boolean; say?: Extract<Say, { k: "offer" }> }
interface Talk { rounds: number; until: number; puts: Put[]; agreed?: Put; final?: string }
/** This side's own notes, in its folder only. */
interface Mine { role: Side; at: number; partner?: string; currency: string; limit: number; date: number; tries: number; until: number; byAgent?: true; /** Somebody gave limits. Without them the first offer is the limit. */ set?: true; /** Its first offer was signed, or was about to be. */ live?: true; yes?: string; closing?: string; /** The agreement that took its place. */ done?: string; /** By this side's own clock: when it saw both agree, the first offer accepted, or the end without a deal. */ agreed?: true; signed?: number; over?: number; clear?: true; /** One side signed two entries for one place before anybody was bound, so it can't go on. */ split?: true; /** The final offer was taken back before this side signed it. */ back?: true }
/** How a yes or an offer that comes from a negotiation goes through the usual ones. */
export interface FromTalk { /** A person said yes to exactly this, so no automatic yes rule is needed for it. */ byPerson: boolean; /** Runs when nothing but the signature is left. */ last?(c: { key: string; site?: string }): Promise<void>; /** Kept with the agreement. */ notes?: Record<string, unknown> }

/** What agreements() lends. Everything that signs an offer or a yes goes through it, so its limits hold here too. */
export interface TalkHost {
  me: string; person: boolean; approve?: (d: Deal) => Promise<boolean>;
  now(): number; mode(): Promise<{ mode: "off" | NegotiateMode; rounds: number; /** Set by an owner, so it holds for this side whoever opened. */ set: boolean; /** Off because an owner of the account said so. */ byOwner?: boolean }>;
  idOf(ref: string): string | undefined; ids(): string[]; /** Something in it is signed. */ started(id: string): boolean; read(id: string): Record<string, unknown> | undefined; keep(id: string, notes: Record<string, unknown>): void;
  with<T>(f: () => Promise<T>): Promise<T>;
  /** Opens it, fetches the news, and gives how to send. */
  one<T>(id: string, f: (job: Job, x: { link?: string; site?: string; mailbox?: string; named(o: { trust?: string; website?: string }): Promise<boolean>; send(): Promise<AgreementView> }) => Promise<T>): Promise<T>;
  /** Who took an open offer of this side, from its mailbox. Nothing is kept. */
  took(id: string): Promise<string | undefined>;
  look(link: string): Promise<{ id: string; terms: JobTerms; events: ReadEvent[]; status: string; open: boolean }>;
  /** Signs the final offer, or with `check` only goes through everything that could refuse it. */
  place(terms: JobTerms, x: { instead: string; site?: string; check?: "limits" | "all"; acceptBy: string }): Promise<AgreementView | null>;
  answer(ref: string, a: "accept" | "ask", o: { reason?: string; trust?: string; website?: string; code?: string; id?: string }, talk: FromTalk): Promise<AgreementView>;
  /** Refuses what this side's own rules would not let it accept. */
  may(id: string, terms: JobTerms, c: { key: string; site?: string }, byPerson: boolean): Promise<void>;
  money(text: string): { amount: number; currency: string };
}

const other = (s: Side): Side => (s === "buyer" ? "worker" : "buyer");
const iso = (x: unknown): string | null => { if (typeof x !== "string") return null; const d = new Date(x); return Number.isFinite(d.getTime()) ? d.toISOString() : null; };
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const only = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));

export function readNegotiate(x: unknown): NegotiateRule {
  if (!obj(x) || !only(x, ["mode", "rounds"]) || !["off", "ask", "auto"].includes(x.mode as string) || (x.rounds !== undefined && !roundsOk(x.rounds))) throw new TypeError("an owner's negotiation rule can't be read");
  return x as unknown as NegotiateRule;
}
const roundsOk = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_ROUNDS;

/** The words a person reads are made from the values, so they can't say something else. */
export function render(s: Say): string {
  const words = s.k === "open" ? `Open to offers: each side may make ${s.rounds}.`
    : s.k === "offer" ? `Offers ${s.price}, finished by ${s.finish_by}${s.steps ? `, with ${Object.entries(s.steps).map(([id, x]) => `${id}${x.price ? ` for ${x.price}` : ""}${x.files ? ` with ${x.files.join(", ") || "no files"}` : ""}`).join("; ")}` : ""}.${s.reason ? ` "${s.reason}"` : ""} Nobody is bound yet.`
    : s.k === "agree" ? "Agrees to that offer. The buyer now signs it as a new one." : "The agreed terms, signed as a new offer.";
  return `${words}\n${TAG}${JSON.stringify(s)}`;
}
/** Strict: the whole text has to be what render() makes of it. Anything else is an ordinary note. */
export function readSay(text: unknown): Say | null {
  if (typeof text !== "string") return null;
  const at = text.lastIndexOf(`\n${TAG}`);
  if (at < 0) return null;
  try {
    const s = JSON.parse(text.slice(at + 1 + TAG.length)) as Record<string, unknown>;
    if (!obj(s)) return null;
    const on = typeof s.on === "string" && HEX.test(s.on);
    const ok = s.k === "open" ? only(s, ["k", "rounds"]) && roundsOk(s.rounds)
      : s.k === "agree" ? only(s, ["k", "on"]) && on
      : s.k === "final" ? only(s, ["k", "on", "link"]) && on && typeof s.link === "string"
      : s.k === "offer" && only(s, ["k", "on", "price", "finish_by", "steps", "reason"]) && on && typeof s.price === "string" && iso(s.finish_by) === s.finish_by && (s.steps === undefined || (obj(s.steps) && Object.keys(s.steps).length > 0 && Object.values(s.steps).every((x) => obj(x) && only(x, ["price", "files"]) && (x.price === undefined || typeof x.price === "string") && (x.files === undefined || (Array.isArray(x.files) && x.files.length <= 16 && new Set(x.files).size === x.files.length && x.files.every((f) => typeof f === "string" && LABEL.test(f)))))))
        && (s.reason === undefined || (typeof s.reason === "string" && s.reason.length > 0 && s.reason.length <= 300 && !/\p{C}/u.test(s.reason)));
    return ok && render(s as Say) === text ? (s as Say) : null;
  } catch { return null; }
}
/** For a list of notes: only the readable line. */
export const talkWords = (text: string): string => (readSay(text) ? text.slice(0, text.lastIndexOf(`\n${TAG}`)) : text);

/** A new total over the paid steps in the same shares as before, in whole units. The last one takes the rest. */
function share(steps: JobStep[], was: number, total: number): JobStep[] {
  const paid = steps.filter((s) => s.max_amount), last = paid[paid.length - 1];
  let left = total;
  return steps.map((s) => {
    if (!s.max_amount) return s;
    const n = s === last ? left : Number((BigInt(s.max_amount) * BigInt(total)) / BigInt(was));
    left -= n;
    return { ...s, max_amount: n };
  });
}
/** The first offer with these changes, or why that can't be. Both sides work it out the same way. */
function change(base: JobTerms, s: { price: string; finish_by: string; steps?: StepAsk }, money: TalkHost["money"]): JobTerms | string {
  let m: { amount: number; currency: string };
  try { m = money(s.price); } catch (e) { return (e as Error).message; }
  if (m.currency !== base.currency) return `this agreement is in ${base.currency}`;
  if (amountText(m.amount, m.currency) !== s.price) return "write the price in full, like 48.00 USD";
  if (m.amount < 1) return "the price has to be more than nothing";
  let steps = share(base.steps, base.max_total, m.amount);
  for (const [id, x] of Object.entries(s.steps ?? {})) {
    const i = steps.findIndex((y) => y.id === id), was = base.steps[i];
    if (!was) return `there is no step ${id}`;
    if (was.kind !== TASK_KIND) return "this kind of work has fixed steps: only the price and the date can change";
    let now = steps[i];
    if (x.price !== undefined) {
      if (!was.max_amount) return `${id} has no price to change`;
      try { const p = money(x.price); if (p.currency !== m.currency || !p.amount || amountText(p.amount, p.currency) !== x.price) return `the price of ${id} can't be read`; now = { ...now, max_amount: p.amount }; } catch (e) { return (e as Error).message; }
    }
    if (x.files) { const { files: _, ...proof } = now.proof ?? {}; now = { ...now, proof: { ...proof, ...(x.files.length ? { files: x.files } : {}) } }; }
    steps = steps.map((y, k) => (k === i ? now : y));
  }
  const sum = steps.reduce((n, y) => n + (y.max_amount ?? 0), 0);
  if (sum !== m.amount) return `the prices of the steps add up to ${amountText(sum, m.currency)}, not ${s.price}`;
  if (steps.some((y) => y.max_amount === 0)) return "a paid step would cost nothing";
  const t: JobTerms = { ...base, max_total: m.amount, finish_by: s.finish_by, steps };
  const p = termsProblem({ ...t, accept_by: t.accept_by < t.finish_by ? t.accept_by : t.finish_by });
  return p ? `these terms can't be used: ${p}` : t;
}
/** Everything two companies are bound to, without what a new offer changes by itself. */
const core = (t: JobTerms): string => { const { accept_by: _, buyer, worker, ...rest } = t; return jcs(JSON.parse(JSON.stringify({ ...rest, buyer: buyer.key_id, worker: { ...worker, key_id: worker.key_id, name: undefined, invite: undefined, code: undefined } }))); };
const termsKey = (t: JobTerms): string => sha256Text(core(t));

/**
 * The negotiation both signed records hold, the same for both companies. Every offer names the one it answers, so an
 * entry that comes late, twice, out of turn, after the end or over the number of rounds changes nothing.
 */
export function readTalk(id: string, base: JobTerms, events: Pick<ReadEvent, "event" | "by" | "n" | "hash" | "ts" | "body">[], money: TalkHost["money"]): Talk | null {
  const said = (by: Side) => events.filter((e) => e.event === "note" && e.by === by).sort((a, b) => a.n - b.n).flatMap((e) => { const s = readSay(e.body.text); return s ? [{ s, e }] : []; });
  const all = { buyer: said("buyer"), worker: said("worker") }, open = all.buyer.find((x) => x.s.k === "open")?.s, until = Date.parse(base.accept_by);
  if (open?.k !== "open" || !base.max_total || !base.currency) return null;
  const t: Talk = { rounds: open.rounds, until, puts: [{ by: "buyer", hash: id, terms: base, plain: true }] };
  while (!t.agreed) {
    const last = t.puts[t.puts.length - 1], by = other(last.by), made = t.puts.filter((p) => p.by === by).length;
    let next: Put | undefined;
    for (const { s, e } of all[by]) {
      if (e.ts > until || !("on" in s) || s.on !== last.hash) continue;
      // The first offer is taken by accepting it.
      if (s.k === "agree" && last.hash !== id) { t.agreed = last; break; }
      if (s.k !== "offer" || made >= t.rounds) continue;
      const terms = change(base, s, money);
      if (typeof terms === "string" || core(terms) === core(last.terms)) continue;
      next = { by, hash: e.hash, terms, plain: !s.steps, say: s };
      break;
    }
    if (t.agreed || !next) break;
    t.puts.push(next);
  }
  const f = t.agreed && all.buyer.find((x) => x.s.k === "final" && x.s.on === t.agreed!.hash)?.s;
  if (f?.k === "final") t.final = f.link;
  return t;
}

const offersOf = (t: Talk): NegotiationView["offers"] => t.puts.map((p) => ({ id: p.hash, by: p.by, price: amountText(p.terms.max_total, p.terms.currency), finish_by: p.terms.finish_by, ...(p.say?.steps ? { steps: p.say.steps } : {}), ...(p.say?.reason ? { reason: p.say.reason } : {}) }));
const REPLACES = "Both agreed on other terms. A new offer takes its place.";
/** The buyer ended the first offer, and not to send the final one. */
const takenBack = (events: Pick<ReadEvent, "event" | "by" | "body">[]): boolean => events.some((e) => e.event === "cancel" && e.by === "buyer" && e.body.reason !== REPLACES);
/** What anyone who can read the agreement sees of its negotiation, from the signed record alone. */
export interface TalkView { status: NegotiationView["status"]; last: Side; left: Record<Side, number>; until: string; offers: NegotiationView["offers"] }
export function talkOf(id: string, terms: JobTerms, status: string, events: Parameters<typeof readTalk>[2], money: TalkHost["money"]): TalkView | null {
  const t = readTalk(id, terms, events, money);
  if (!t) return null;
  const left = (by: Side) => Math.max(0, t.rounds - t.puts.filter((p) => p.by === by).length), taken = events.some((e) => e.event === "accept");
  return { status: taken ? "over" : t.final ? "replaced" : t.agreed && !takenBack(events) && ["offered", "expired", "cancelled"].includes(status) ? "agreed" : status === "offered" ? "open" : "over", last: t.puts[t.puts.length - 1].by, left: { buyer: left("buyer"), worker: left("worker") }, until: new Date(t.until).toISOString(), offers: offersOf(t) };
}

/** The link of the final offer is locked with a key from the first mailbox's own, so a saved file doesn't give it away. */
const finalKey = (link: string): { room: string; key: string } => { const p = parseJobLink(link)!; return { room: p.id, key: b64url(Uint8Array.from(sha256Text(`vernot talk final ${p.key}`).match(/../g)!, (h) => parseInt(h, 16))) }; };
const lockLink = async (old: string, link: string): Promise<string> => { const k = finalKey(old); return sealItem(k.room, k.key, { v: 1, sub: { step: "final", link } }); };
const openLink = async (old: string, sealed: string): Promise<string | null> => { try { fromB64url(sealed); const k = finalKey(old), x = await openItem(k.room, k.key, sealed) as { sub?: { link?: unknown } } | null; return typeof x?.sub?.link === "string" ? x.sub.link : null; } catch { return null; } };

const OUTSIDE = "that is outside what a person allowed for this negotiation. Offer something else, or let a person decide";
const STOPPED = "this negotiation is stopped here: too many offers were outside what a person allowed. A person has to take over";
const OFF = "negotiating is off. A person switches it on where this agent is set up";
const OFF_OWNER = "negotiating is off. An owner of this account switched it off in the dashboard, so this agent makes no offers and agrees to none. Nobody is bound by what was said so far. To go on, an owner switches it on again";
const BACK = "The offer was taken back. Nobody is bound, and nothing is owed.";
const CHANGED = "the other company changed something meanwhile. Read it again, then decide";
const split = (by: string | undefined, me: Side) => `${by === me ? "this side" : "the other company"} answered twice at the same moment, from two places with one key, so the record split and can't go on. Nobody is bound. ${me === "buyer" ? "Make a new offer" : "Ask the buyer for a new offer"}, and answer it from one place`;
/** Figures, also written out: a limit could go out in them. */
const FIGURE = /(?<![\p{N}.,])[\p{N}.,]*\p{N}|\b(zero|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|dozen)\b/iu;

export class Talks {
  constructor(private readonly h: TalkHost) {}
  /** Why the last look at the rules said no. */
  private off?: string;

  private mine(id: string): Mine | undefined { return this.h.read(id)?.talk as Mine | undefined; }
  /** Of any saved agreement: one that can't be read is no reason to stop this one. */
  private of(id: string): Mine | undefined { try { return this.mine(id); } catch { return undefined; } }
  private save(id: string, m: Mine): Mine { this.h.keep(id, { talk: m }); return m; }
  private async on(): Promise<{ mode: NegotiateMode | "person"; rounds: number; set: boolean }> {
    const m = await this.h.mode();
    if (this.h.person) return { mode: "person", rounds: m.rounds, set: m.set };
    this.off = m.mode !== "off" ? undefined : m.byOwner ? OFF_OWNER : OFF;
    if (m.mode === "off") throw new JobRefusedError(this.off!);
    return { mode: m.mode, rounds: m.rounds, set: m.set };
  }
  private talk(job: Job): Talk | null { return readTalk(job.id, job.state().terms, job.log.events(), (x) => this.h.money(x)); }

  /** What goes in the opening offer, checked before anything is signed. */
  async opening(o: OpenInput, price: { amount: number; currency?: string }, finishBy: string): Promise<{ rounds: number; acceptBy: string; /** The time was asked for, not the usual one. */ timed: boolean; mine: Mine }> {
    const { mode, rounds: may } = await this.on(), rounds = o.rounds ?? may, hours = o.hours ?? 24, now = this.h.now();
    if (!roundsOk(rounds)) throw new TypeError(`rounds is a whole number from 1 to ${MAX_ROUNDS}`);
    if (rounds > may) throw new JobRefusedError(`each side may make up to ${may} offers. An owner of an Enterprise account can set more`);
    if (!(hours > 0 && hours <= 24 * 30)) throw new TypeError("hours is a number up to 720");
    if (!price.amount || !price.currency) throw new TypeError("there is no price to negotiate");
    if (mode !== "person" && !o.limit) throw new JobRefusedError("a person sets the most this agent may agree to first: limit");
    const acceptBy = new Date(Math.min(now + hours * 3_600_000, Date.parse(finishBy))).toISOString();
    return { rounds, acceptBy, timed: o.hours !== undefined, mine: this.bounds("buyer", { limit: o.limit, date: o.latest, byAgent: o.byAgent }, { max_total: price.amount, currency: price.currency, finish_by: finishBy, accept_by: acceptBy }) };
  }
  private bounds(role: Side, l: PrivateLimits, t: Pick<JobTerms, "max_total" | "currency" | "finish_by" | "accept_by">): Mine {
    let m: { amount: number; currency: string } | undefined;
    // Without what was typed: the agent sees this error.
    try { m = l.limit === undefined ? undefined : this.h.money(l.limit); } catch { throw new TypeError("the limit can't be read. Write it like 250.00 USD, with no more decimals than that currency has"); }
    const d = l.date === undefined ? t.finish_by : iso(l.date);
    if (m && m.currency !== t.currency) throw new TypeError(`the limit has to be in ${t.currency}`);
    if (!d) throw new TypeError("the date in a limit looks like 2027-01-05T17:00:00Z");
    if (role === "buyer" && ((m && m.amount < t.max_total) || d < t.finish_by)) throw new JobRefusedError("the first offer is already outside what a person allowed");
    return { role, at: this.h.now(), currency: t.currency!, limit: m?.amount ?? t.max_total, date: Date.parse(d), tries: 0, until: Date.parse(t.accept_by), ...(role === "buyer" ? { live: true as const } : {}), ...(l.limit !== undefined || l.date !== undefined ? { set: true as const } : {}), ...(l.byAgent ? { byAgent: true as const } : {}) };
  }
  private inside(m: Mine, t: Pick<JobTerms, "max_total" | "finish_by" | "currency">): boolean {
    const d = Date.parse(t.finish_by);
    return t.currency === m.currency && (m.role === "buyer" ? t.max_total <= m.limit && d <= m.date : t.max_total >= m.limit && d >= m.date);
  }
  /** Refuses without saying where the limit is, and stops an agent that keeps feeling for it. */
  private hold(id: string, t: JobTerms): void {
    if (this.h.person) return;
    const m = this.mine(id);
    if (!m) throw new JobRefusedError("no person has set limits for this negotiation");
    // A person who saw exactly this deal and said yes stands above the limit they set before.
    if (m.yes === termsKey(this.finalTerms(t))) return;
    if (m.tries >= TRIES) throw new JobRefusedError(STOPPED);
    if (this.inside(m, t)) return;
    this.save(id, { ...m, tries: m.tries + 1 });
    throw new JobRefusedError(m.tries + 1 >= TRIES ? STOPPED : OUTSIDE);
  }
  /** Whether this side's limits are set, for an offer it has or a link it got. */
  async limited(ref: string): Promise<boolean> { return !!this.mine(this.h.idOf(ref) ?? (await this.h.look(ref)).id); }
  /** A person changes the limits, and a stopped negotiation goes on. Never call it for an agent. */
  async setLimits(ref: string, l: PrivateLimits): Promise<void> {
    const id = this.must(ref), set = (t: Parameters<Talks["bounds"]>[2]) => {
      const m = this.mine(id);
      if (!m) throw new JobRefusedError("there is no negotiation here");
      const now = this.bounds(m.role, { limit: l.limit ?? amountText(m.limit, m.currency), date: l.date ?? new Date(m.date).toISOString() }, t);
      this.save(id, { ...m, limit: now.limit, date: now.date, tries: 0, yes: undefined, byAgent: undefined, set: true });
    }, was = this.mine(id);
    // An offer whose first answer was refused: nothing of it is here yet but the limits.
    if (was && !this.h.started(id)) return set({ max_total: was.limit, currency: was.currency, finish_by: new Date(was.date).toISOString(), accept_by: new Date(was.until).toISOString() });
    await this.h.one(id, async (job) => set(job.state().terms));
  }

  /** Right after the opening offer is signed. Again for the same offer: nothing. */
  async begin(id: string, x: { rounds: number; acceptBy: string; timed: boolean; mine: Mine }): Promise<AgreementView> {
    return this.h.one(id, async (job, h) => {
      // The same offer again after the deal gives the agreement it became.
      if (this.h.read(id)?.from) return h.send();
      const m = this.mine(id), a = x.mine, had = this.talk(job), again = m && had, { terms, status } = job.state();
      if (!had && status !== "offered") return { ...(await h.send()), notice: "The other company answered this offer already, so it was not opened to negotiation." };
      // How long an offer stands is signed with it.
      if (x.timed && Date.parse(terms.accept_by) > Date.parse(x.acceptBy) + 60_000) throw new JobRefusedError(`this offer is out already and stands until ${terms.accept_by}, longer than you ask for now. Cancel it first, then make it again`);
      // A repeat can only tighten the limits, and says so whatever they are, or it would tell where they were.
      this.save(id, !m ? a : this.h.person ? { ...m, limit: a.limit, date: a.date } : { ...m, limit: Math.min(m.limit, a.limit), date: Math.min(m.date, a.date) });
      if (!had) await job.note(render({ k: "open", rounds: x.rounds }));
      const v = await h.send();
      return again && !this.h.person ? { ...v, notice: v.notice ?? `This offer was out already. Of the limits given then and now, the tighter ones count. A person can set others: npx @vernotprotocol/mcp agreement limit ${id}` } : v;
    });
  }

  /** Puts another offer on the table. It binds nobody. */
  async counter(ref: string, i: CounterInput): Promise<AgreementView> {
    const { mode, rounds, set } = await this.on(), strict = mode !== "person";
    if (i.reason !== undefined) this.words(undefined, i.reason, strict);
    for (const f of Object.values(i.steps ?? {}).flatMap((x) => x.files ?? [])) this.words(undefined, f, strict);
    if (i.price === undefined && i.finishBy === undefined && !i.steps) throw new TypeError("say what you would change: price, finishBy or steps");
    const id = this.h.idOf(ref);
    if (!id) return this.h.with(() => this.first(ref, i, mode));
    return this.h.with(async () => {
      await this.alone(id);
      const a = await this.h.one(id, async (job, h) => {
        const t = this.live(job), role = job.role as Side;
        if (!(await h.named(i))) throw new JobRefusedError(WHOM);
        const made = this.make(t, role, i, set ? rounds : MAX_ROUNDS);
        return { ...made, on: t.puts[t.puts.length - 1].hash, role, site: h.site, partner: job.partner };
      });
      // Said now, not after both have agreed. The limit comes last: whatever else is refused then says nothing about it.
      if (a.role === "buyer") await this.h.place(this.finalTerms(a.terms), { instead: id, site: a.site, check: "limits", acceptBy: a.terms.finish_by });
      else if (strict) await this.h.may(id, a.terms, { key: a.partner, ...(a.site ? { site: a.site } : {}) }, this.asks(mode, a.plain, i.limits ?? this.mine(id)));
      return this.h.one(id, async (job, h) => {
        const t = this.live(job);
        if (t.puts[t.puts.length - 1].hash !== a.on) throw new JobRefusedError("the other company wrote meanwhile. Read it again");
        this.limits(id, a.role, t.puts[0].terms, i.limits, a.partner);
        this.hold(id, a.terms);
        this.goLive(id);
        // What can't be signed counts as a try, or a full record would tell which amounts are inside.
        try { await job.note(render(a.say)); } catch (e) { const m = this.mine(id)!; this.save(id, { ...m, tries: m.tries + 1 }); throw e; }
        return h.send();
      });
    });
  }
  /** Kept before anything is signed, so a stop in between can't lose them. The first ones stand. */
  private limits(id: string, role: Side, t: JobTerms, l: PrivateLimits | undefined, partner: string): void {
    const m = this.mine(id), given = l?.limit !== undefined || l?.date !== undefined;
    if (!m || (given && this.h.person)) { this.save(id, { ...m, ...this.bounds(role, l ?? {}, t), partner }); return; }
    // Always the same answer, or it would tell where the limit is.
    if (given) throw new JobRefusedError(`limits are set once, with the first offer, and this one has them. Leave them out. A person can change them: npx @vernotprotocol/mcp agreement limit ${id}`);
  }
  /** From its first signed offer on it is in the way of others, and older than the ones after it. */
  private goLive(id: string): void { const m = this.mine(id)!; if (!m.live) this.save(id, { ...m, live: true, at: this.h.now() }); }
  /** Whether a person will look at a deal like this. */
  private asks(mode: string, plain: boolean, l: { byAgent?: boolean } | undefined): boolean { return mode !== "auto" || !plain || !!l?.byAgent; }
  /** The first answer to a link. */
  private async first(link: string, i: CounterInput, mode: string): Promise<AgreementView> {
    const strict = mode !== "person", x = await this.h.look(link), t = readTalk(x.id, x.terms, x.events, (m) => this.h.money(m)), partner = x.terms.buyer.key_id;
    if (x.status !== "offered" || !t) throw new JobRefusedError(t ? `this offer is ${x.status}` : NOT_OPEN);
    if (strict && !i.trust && !i.website) throw new JobRefusedError(WHOM);
    if (t.puts.length !== 1) throw new JobRefusedError("this offer is already being negotiated from another folder");
    await this.apart(partner, x.id, true);
    const made = this.make(t, "worker", i, MAX_ROUNDS);
    return this.h.answer(link, "ask", { reason: render(made.say), id: x.id, ...(i.trust ? { trust: i.trust } : {}), ...(i.website ? { website: i.website } : {}), ...(i.code ? { code: i.code } : {}) }, { byPerson: false, last: async (c) => {
      if (strict) await this.h.may(x.id, made.terms, c, this.asks(mode, made.plain, i.limits ?? this.mine(x.id)));
      this.limits(x.id, "worker", x.terms, i.limits, partner);
      this.hold(x.id, made.terms);
      this.goLive(x.id);
    } });
  }
  private make(t: Talk, role: Side, i: CounterInput, most: number): { say: Extract<Say, { k: "offer" }>; terms: JobTerms; plain: boolean } {
    const last = t.puts[t.puts.length - 1], base = t.puts[0].terms;
    if (last.by === role) throw new JobRefusedError("wait for the other company's answer first");
    const may = Math.min(t.rounds, most);
    if (t.puts.filter((p) => p.by === role).length >= may) throw new JobRefusedError(`you made all ${may} of your offers. Agree to theirs, or end it`);
    const say = (price: string, finish: string, steps?: StepAsk) => ({ k: "offer" as const, on: last.hash, price, finish_by: finish, ...(steps && Object.keys(steps).length ? { steps } : {}), ...(i.reason?.trim() ? { reason: i.reason.trim() } : {}) });
    const m = i.price === undefined ? undefined : this.h.money(i.price), was = amountText(last.terms.max_total, base.currency), price = m ? amountText(m.amount, m.currency) : was, finish = i.finishBy === undefined ? last.terms.finish_by : iso(i.finishBy);
    if (!finish) throw new TypeError("finishBy is a date and time, like 2027-01-05T17:00:00Z");
    if (Date.parse(finish) <= this.h.now()) throw new TypeError("finishBy has passed");
    // Their steps stay as they are when only something else moves.
    const kept = price === was ? last.say?.steps : last.say?.steps && Object.fromEntries(Object.entries(last.say.steps).flatMap(([k, x]) => (x.files ? [[k, { files: x.files }]] : [])));
    const steps: StepAsk = { ...kept };
    for (const [k, x] of Object.entries(i.steps ?? {})) steps[k] = { ...steps[k], ...(x.price !== undefined ? { price: (() => { const p = this.h.money(x.price); return amountText(p.amount, p.currency); })() } : {}), ...(x.files ? { files: x.files } : {}) };
    const s = say(price, finish, steps), terms = change(base, s, (x) => this.h.money(x));
    if (typeof terms === "string") throw new JobRefusedError(terms);
    if (core(terms) === core(last.terms)) throw new JobRefusedError("that is what is on the table already. Agree to it instead");
    this.fits(terms);
    if (!readSay(render(s)) || render(s).length > 4000) throw new JobRefusedError("that can't be written down as an offer. Use shorter names and words");
    return { say: s, terms, plain: !s.steps };
  }
  private must(ref: string): string { const id = this.h.idOf(ref); if (!id) throw new JobRefusedError("no such negotiation here. Answer its link first"); return id; }
  private live(job: Job): Talk {
    const t = this.talk(job), s = job.state().status;
    if (!t) throw new JobRefusedError(NOT_OPEN);
    if (s === "forked") throw new JobRefusedError(split(job.state().forkedBy, job.role as Side));
    if (t.agreed) throw new JobRefusedError("both have agreed already. Finish it: agree to the deal");
    if (s === "expired" || this.h.now() > t.until) throw new JobRefusedError("the time for this negotiation is over. Nothing is owed. The buyer can make a new offer");
    if (s !== "offered") throw new JobRefusedError(`this offer is ${s}, so there is nothing left to negotiate`);
    return t;
  }
  /** Refused while it is still only talk: once both agreed, terms too long to send as the final offer would leave them stuck. */
  private fits(t: JobTerms): void {
    if (jcs(JSON.parse(JSON.stringify({ ...t, worker: { key_id: t.worker.key_id } }))).length > MAX_TERMS_CHARS) throw new JobRefusedError("these terms are too long to send as an offer. Ask for fewer files, or use shorter names");
  }
  /** What the final offer says: the agreed terms, to the key that agreed. Its name is left out where the terms would get too long to send. */
  private finalTerms(t: JobTerms): JobTerms {
    const bare = { ...t, worker: { key_id: t.worker.key_id } }, name = t.worker.name;
    return name && jcs(JSON.parse(JSON.stringify(bare))).length + JSON.stringify(name).length + 100 <= MAX_TERMS_CHARS ? { ...bare, worker: { ...bare.worker, name } } : bare;
  }

  /**
   * Yes to what the other company put on the table, and everything after it: the buyer sends the agreed terms as a new
   * offer, the worker accepts that one. Call it again when something was in the way; it goes on where it stopped.
   */
  async deal(ref: string, o: Parameters<Talks["settleDeal"]>[1] = {}): Promise<AgreementView> {
    const v = await this.settleDeal(ref, o);
    if (this.h.person) return v;
    const id = this.h.idOf(ref) ?? "", by = this.saidYes.get(id);
    return by === undefined ? v : { ...v, notice: v.notice ?? (by ? "A person here said yes to exactly these terms." : this.mine(id)?.set ? "The deal is inside the limits a person here set, so nobody was asked again." : "The deal is no worse than the first offer. Nobody here set limits, and negotiating is set to automatic, so nobody was asked.") };
  }
  /** Whether a person said yes to the deal just agreed to here, or the limits covered it. */
  private readonly saidYes = new Map<string, boolean>();
  private async settleDeal(ref: string, o: { trust?: string; website?: string; /** The id of the offer you read. Another one is refused. */ offer?: string } = {}): Promise<AgreementView> {
    const { mode } = await this.on(), id = this.must(ref);
    const a = await this.h.one(id, async (job, h) => {
      const t = this.talk(job), role = job.role as Side, state = job.state(), m = this.mine(id);
      if (!t) throw new JobRefusedError(NOT_OPEN);
      if (!t.agreed || state.status === "forked") this.live(job);
      const put = t.agreed ?? t.puts[t.puts.length - 1];
      if (o.offer !== undefined && put.hash !== o.offer) throw new JobRefusedError(CHANGED);
      if (!m?.done && !t.final && t.agreed && (h.mailbox === "gone" || this.ending(id) || takenBack(job.log.events()))) throw new JobRefusedError(BACK);
      if (!t.agreed && put.by === role) throw new JobRefusedError("the last offer is yours. Wait for the other company's answer");
      if (!t.agreed && put.hash === id) throw new JobRefusedError("nothing has changed yet. Accept the offer itself, or make another");
      if (m?.done) return { done: m.done };
      if (!(await h.named(o))) throw new JobRefusedError(WHOM);
      if (!m) { this.limits(id, role, t.puts[0].terms, undefined, job.partner); this.goLive(id); }
      if (Date.parse(put.terms.finish_by) <= this.h.now()) throw new JobRefusedError(`the finish both spoke of has passed. ${t.agreed ? "Make a new offer" : "Offer a later one"}`);
      // An agent's clock can lie about when it agreed, so an old yes is not picked up long after the end.
      if (this.h.now() > t.until + (role === "buyer" ? SEND : TAKE)) throw new JobRefusedError("both agreed too long ago to go on from here. Make a new offer");
      if (t.agreed && state.status !== "offered" && state.status !== "expired" && !(state.status === "cancelled" && (role === "worker" || m?.closing === termsKey(put.terms)))) throw new JobRefusedError(state.status === "working" ? "the other company accepted the first offer meanwhile, so that one stands" : `the first offer is ${state.status}, so this negotiation is over`);
      this.fits(put.terms);
      this.hold(id, put.terms);
      return { put, role, t, link: h.link, site: h.site, partner: job.partner };
    });
    if ("done" in a) return this.h.one(a.done!, async (_j, h) => h.send());
    const { put, role } = a, terms = this.finalTerms(put.terms), key = termsKey(terms);
    let link: string | undefined, seen: string | undefined;
    if (role === "worker" && a.t.agreed) {
      if (!a.t.final) throw new JobRefusedError("both have agreed. Wait for the buyer to send the agreed terms as a new offer, then agree again to accept it");
      link = (await openLink(a.link!, a.t.final)) ?? undefined;
      if (!link) throw new JobRefusedError("the link to the final offer can't be read. Ask the company for it");
      const final = link, x = await this.h.look(final).catch(async (e) => {
        if (!(e instanceof JobRoomError && e.status === 404) || this.h.idOf(final)) throw e;
        await this.h.one(id, async () => { this.save(id, { ...this.mine(id)!, back: true }); });
        throw new JobRefusedError(BACK);
      });
      if (x.open || x.terms.worker.key_id !== this.h.me || x.terms.buyer.key_id !== a.partner || core(x.terms) !== core(terms)) throw new JobRefusedError("the final offer does not say what both agreed, so it was not accepted. Tell a person");
      if (x.status !== "offered" && x.status !== "working") throw new JobRefusedError(`the final offer is ${x.status}`);
      seen = x.id;
    }
    if (!link) await this.h.with(async () => {
      await this.alone(id);
      // Said before a yes, not once the first offer is gone.
      if (role === "worker" && mode !== "person") await this.h.may(id, terms, { key: a.partner, ...(a.site ? { site: a.site } : {}) }, this.asks(mode, put.plain, this.mine(id)) || this.mine(id)?.yes === key);
    });
    const byPerson = await this.person(id, mode, put, key, role, a);
    this.saidYes.set(id, byPerson);
    if (role === "worker") {
      if (link) {
        const v = await this.h.answer(link, "accept", { trust: a.partner, ...(a.site ? { website: a.site } : {}), id: seen }, { byPerson, notes: { from: id, ...(mode !== "person" ? { talk_cap: true } : {}) } });
        return this.h.one(id, async () => { this.save(id, { ...this.mine(id)!, done: v.id }); return v; });
      }
      return this.h.with(() => this.agree(id, put));
    }
    return this.h.with(async () => {
      await this.alone(id);
      const acceptBy = new Date(Math.min(Date.parse(terms.finish_by), a.t.until + TAKE)).toISOString(), x = { instead: id, site: a.site, acceptBy };
      // Everything that could refuse the new offer comes first, so the old one is not given up for nothing.
      await this.h.place(terms, { ...x, check: "all" });
      if (!a.t.agreed) await this.agree(id, put);
      const v = await this.h.one(id, async (job, h) => {
        const t = this.talk(job), yes = () => job.log.events().some((e) => e.event === "accept");
        if (t?.agreed?.hash !== put.hash) throw new JobRefusedError("the other company wrote meanwhile. Read it again");
        if (yes()) throw new JobRefusedError("the other company accepted the first offer meanwhile. Read it");
        if (!job.state().cancelledBy.includes("buyer")) { this.save(id, { ...this.mine(id)!, closing: termsKey(put.terms) }); await job.cancel(REPLACES); }
        const v = await h.send();
        if (v.mailbox) throw new JobRefusedError("the first offer is withdrawn here, but the other company's mailbox could not be reached. Agree again in a moment to send the new one");
        if (yes()) throw new JobRefusedError("the other company accepted the first offer in the same moment, and it was withdrawn. Nothing is owed. Speak to them, then make a new offer");
        return v;
      });
      if (!v) throw new Error("unreachable");
      const made = (await this.h.place(terms, x))!;
      await this.h.one(id, async (job, h) => {
        const m = this.mine(id)!;
        if (!this.talk(job)?.final) await job.note(render({ k: "final", on: put.hash, link: await lockLink(h.link!, made.link!) }));
        await h.send();
        this.save(id, { ...m, done: made.id });
      });
      return made;
    });
  }
  private agree(id: string, put: Put): Promise<AgreementView> {
    return this.h.one(id, async (job, h) => {
      const t = this.talk(job);
      if (t?.agreed?.hash === put.hash) return h.send();
      if (this.live(job).puts.at(-1)?.hash !== put.hash) throw new JobRefusedError("the other company wrote meanwhile. Read it again");
      await job.note(render({ k: "agree", on: put.hash }));
      return h.send();
    });
  }

  /** Whether a person has said yes to exactly this. Throws while one has to. */
  private async person(id: string, mode: string, put: Put, key: string, role: Side, a: { partner: string; site?: string }): Promise<boolean> {
    if (mode === "person" || this.mine(id)?.yes === key) return true;
    // Whether a person looks at another split of the money, or at other proof, is not left to a price limit.
    if (!this.asks(mode, put.plain, this.mine(id))) return false;
    const ok = await this.h.approve?.(this.describe(id, put.terms, role, a));
    if (ok === undefined) throw new JobRefusedError(`a person has to say yes to this deal first. They run: npx @vernotprotocol/mcp agreement yes ${id} . Then agree again`);
    if (!ok) throw new JobRefusedError("a person said no to this deal");
    await this.h.one(id, async () => { this.save(id, { ...this.mine(id)!, yes: key }); });
    return true;
  }
  private describe(id: string, t: JobTerms, you: Side, a: { partner: string; site?: string }): Deal {
    const them = you === "buyer" ? t.worker : t.buyer, first = this.firstTerms.get(id), money = (n: number) => amountText(n, t.currency);
    const changed = first ? [...(first.max_total !== t.max_total ? [`price ${money(first.max_total)} to ${money(t.max_total)}`] : []), ...(first.finish_by !== t.finish_by ? [`finish ${first.finish_by} to ${t.finish_by}`] : []), ...t.steps.flatMap((s, i) => { const f = first.steps[i], x = (s.proof?.files ?? []).join(", ") || "none", y = (f?.proof?.files ?? []).join(", ") || "none"; return x === y ? [] : [`files for ${s.id}: ${y} to ${x}`]; })] : [];
    const proof = (s: JobStep) => { const { files: _, other_side: __, ...x } = s.proof ?? {}; return Object.keys(x).length ? x : undefined; };
    const more = (s: JobStep) => { const x = Object.fromEntries(Object.entries({ title: s.title !== undefined && !same(s.title, whatOf(s)) ? s.title : undefined, by: s.by === "worker" ? undefined : s.by, input: s.kind === TASK_KIND && Object.keys((s.input ?? {}) as object).join() === "what" ? undefined : s.input, rules: s.rules?.length ? s.rules : undefined, optional: s.optional, unchecked: s.max_amount && !s.proof?.other_side ? true : undefined, proof: proof(s) }).filter(([, v]) => v !== undefined)); return Object.keys(x).length ? { more: x } : {}; };
    const rest = Object.fromEntries(Object.entries({ limits: t.limits, people: t.people, track: t.track, parent: t.parent }).filter(([, v]) => v !== undefined)), m = this.mine(id);
    const payment = payRules(t.pay).join(" ");
    return { ...(Object.keys(rest).length ? { more: rest } : {}), payment, ...(m && !this.inside(m, t) ? { outside: true as const } : {}), agreement: id, you, with: { key_id: a.partner, ...(them.name ? { name: them.name } : {}), ...(a.site ? { website: a.site } : {}) }, title: t.title, price: money(t.max_total), finish_by: t.finish_by, steps: t.steps.map((s) => ({ id: s.id, what: whatOf(s), ...(s.max_amount ? { price: money(s.max_amount) } : {}), ...(s.proof?.files ? { files: s.proof.files } : {}), ...more(s) })), changed };
  }
  private readonly firstTerms = new Map<string, JobTerms>();
  /** For a person: the deal that waits for their yes. It says when that is past the limit, so never call it for an agent. */
  waiting(ref: string): Promise<Deal> { return this.settle(ref); }
  /** A person's yes to that deal, kept for exactly those terms. Never call it for an agent. */
  yes(ref: string, d: Deal): Promise<Deal> { return this.settle(ref, d); }
  private settle(ref: string, d?: Deal): Promise<Deal> {
    const id = this.must(ref);
    return this.h.one(id, async (job, h) => {
      const t = this.talk(job), role = job.role as Side, put = t?.agreed ?? t?.puts.at(-1), m = this.mine(id);
      if (!t || !put || m?.done || put.hash === id || (!t.agreed && put.by === role)) throw new JobRefusedError("no deal waits for a yes here");
      const now = this.describe(id, put.terms, role, { partner: job.partner, site: h.site });
      if (!d) return now;
      if (jcs(JSON.parse(JSON.stringify(d))) !== jcs(JSON.parse(JSON.stringify(now)))) throw new JobRefusedError("the deal changed since you read it. Read it again");
      this.limits(id, role, t.puts[0].terms, undefined, job.partner);
      this.save(id, { ...this.mine(id)!, yes: termsKey(this.finalTerms(put.terms)) });
      return now;
    });
  }

  /** Words an agent sends while it negotiates. */
  words(id: string | undefined, text: string | undefined, strict = false, partner = id && this.partnerOf(id)): void {
    if (text === undefined) return;
    if (text.includes(TAG.trim())) throw new JobRefusedError("that text looks like part of a negotiation. Use your own words");
    if (this.h.person) return;
    const plain = text.normalize("NFKC"), figures = [...new Set(plain.match(new RegExp(FIGURE, "giu")) ?? [])].slice(0, 5);
    const busy = (m: Mine | undefined) => !!m && !m.done && !m.clear && this.h.now() < this.end(m);
    // Also on another agreement with that company.
    if ((strict || busy(id ? this.of(id) : undefined) || (partner && this.h.ids().some((x) => busy(this.near(x, partner))))) && figures.length) throw new JobRefusedError(`while you negotiate, leave figures out of what you write, also as words. Leave out: ${figures.join(", ")}. An offer has its price and its date already`);
  }
  /** The other company in a saved agreement, from the short copy kept with it. */
  private partnerOf(id: string): string | undefined {
    try { const t = (this.h.read(id)?.brief as { state?: { terms?: JobTerms } } | undefined)?.state?.terms; return t && (t.buyer.key_id === this.h.me ? t.worker : t.buyer).key_id; } catch { return undefined; }
  }
  /**
   * One negotiation at a time with a company, and nothing else signed with it on the side, as buyer or worker: a plain
   * offer, a yes, more work on an older agreement, money for ending one. Those would get round the limits and the person's
   * yes. It holds until the deal is signed, or for a day after it ended without one. `itself`: the agreement it is about.
   * `talks`: that is a negotiation too, with a limit of its own, so it may take the place of one whose record split.
   */
  async apart(partner: string, itself?: string, talks = !!itself && !!this.of(itself)?.live): Promise<void> {
    if (this.h.person) return;
    for (const id of this.h.ids()) {
      const x = this.of(id);
      // Who took an open one is known once its mailbox was read.
      if (x?.live && !x.partner && !x.clear && id !== itself && this.h.now() < this.end(x)) await this.h.one(id, async () => undefined);
      const m = this.near(id, partner);
      if (!m || !this.goesFirst(id, m, itself)) continue;
      // Its news can show that it is over.
      const now = await this.h.one(id, async () => this.near(id, partner));
      if (!now || (talks && now.split)) continue;
      if (now.done) {
        const is = await this.h.one(now.done, async (job) => { const s = job.state(); return s.status === "offered" ? "open" : bound(job) ? "signed" : "ended"; });
        if (is === "signed" || (is === "ended" && this.h.now() > now.until + DAY)) continue;
      }
      throw new JobRefusedError(busy(id));
    }
  }
  /** Whether negotiation `id` goes before what `itself` is about: only an older one is in the way of a negotiation. */
  private goesFirst(id: string, m: Mine, itself: string | undefined): boolean {
    if (!itself) return true;
    if (id === itself || m.done === itself) return false;
    const me = this.of(itself);
    return !me?.live || m.at < me.at || (m.at === me.at && id < itself);
  }
  /**
   * Why whoever took an open offer needs a person's eye. `made`: when this side signed that
   * offer. One made while it negotiated with that company stays held, however late it is seen; so does one seen in time.
   * null: not known yet, because nobody has answered an open negotiation that was out at the time.
   */
  async taker(partner: string, itself: string, made: number): Promise<string | null | undefined> {
    const n = this.h.read(itself), now = this.h.now();
    let unsure = false;
    if (this.h.person || n?.from || n?.talk_ok) return undefined;
    for (const x of this.h.ids()) {
      const m = this.of(x), during = m && (now < this.end(m) || (made >= m.at && made < this.end(m)));
      if (!m?.live || m.clear || (m.partner ?? partner) !== partner || !this.goesFirst(x, m, itself) || (m.split && this.of(itself)?.live) || !(during || n?.talk_meanwhile === x)) continue;
      // Only looked at: this one is open already, and two at a time could wait for each other.
      const p = m.partner ?? await this.h.took(x).catch(() => partner);
      if (p !== partner) { unsure ||= !p && now < this.end(m); continue; }
      if (m.partner && n?.talk_meanwhile !== x) this.h.keep(itself, { talk_meanwhile: x });
      return `${MEANWHILE} ${x}, which this link is no part of`;
    }
    return unsure ? null : undefined;
  }
  /** Until when it is in the way, by this side's clock. A date the other company signed never makes it earlier. */
  private end(m: Mine): number {
    const signed = m.signed ?? (m.done ? this.signedAt(m.done) : undefined);
    return signed ?? (m.done || (m.agreed && m.over === undefined) ? m.until + TAKE : Math.min(m.until, m.over ?? Infinity) + DAY);
  }
  private signedAt(id: string): number | undefined { try { return this.h.read(id)?.talk_signed as number | undefined; } catch { return undefined; } }
  private near(id: string, partner: string): Mine | undefined {
    const m = this.of(id);
    // Kept for an offer that was never answered.
    return m?.live && !m.clear && m.partner === partner && this.h.started(id) && this.h.now() < this.end(m) ? m : undefined;
  }
  /** Inside with(): this negotiation gives way to an older one with the same company. */
  private async alone(id: string): Promise<void> {
    const partner = this.mine(id)?.partner ?? await this.h.one(id, async (job) => (job.log.open ? undefined : job.partner));
    if (partner) await this.apart(partner, id);
  }
  /** The first offer, after this side made its own. Refuses unless a person or "auto" and the limits allow it. */
  async firstOffer(id: string, t: JobTerms, job?: Job, seen: ReadEvent[] = []): Promise<void> {
    if (job && job.role !== "worker") return;
    // For a person too, or both could end up signed.
    if (readTalk(id, t, job?.log.events() ?? seen, (x) => this.h.money(x))?.agreed) throw new JobRefusedError("both agreed on other terms. Finish that deal");
    if (this.h.person || !this.mine(id)) return;
    const { mode } = await this.on(), m = this.mine(id)!;
    this.hold(id, t);
    if (mode !== "auto" || m.byAgent) throw new JobRefusedError("you are negotiating this one, so a person accepts the first offer. Or wait for their answer and agree to that");
  }
  /** An offer that ran out but that both agreed to replace: its room under the monthly limit is still needed. */
  pending(id: string): boolean { const m = this.of(id); return !!m?.agreed && !m.done && m.signed === undefined && m.over === undefined && this.h.now() <= m.until + SEND; }
  /** What was negotiated is only changed by a person, or the limits would mean nothing a minute later. */
  capped(id: string): void {
    const n = this.h.read(id), m = n?.talk as Mine | undefined;
    // The first offer, taken as it was, has a limit too.
    if (!this.h.person && !n?.talk_ok && (n?.talk_cap || (m && !m.clear))) throw new JobRefusedError(`these terms were negotiated inside what a person allowed, so a person decides about a change. They can let the agent do it: npx @vernotprotocol/mcp agreement clear ${id}`);
  }
  /** The worker's agent takes the price both agreed, not less. While it negotiates, less on an older agreement would be money on the side. */
  async priced(id: string, step: JobStep | undefined, amount: number, partner: string): Promise<void> { if (step?.max_amount && amount < step.max_amount) { this.capped(id); await this.apart(partner, id); } }
  /** The buyer's first offer, once the final one took its place. A yes to it that turns up later counts for nothing, unless a person says so. */
  replaced(id: string): boolean { const n = this.h.read(id), m = n?.talk as Mine | undefined; return m?.role === "buyer" && !!m.done && !n?.talk_ok; }
  /** Refuses to go on with it. */
  gone(id: string): void { if (!this.h.person && this.replaced(id)) throw new JobRefusedError(`${LATE} A person decides what happens with it`); }
  /** Its mailbox holds the link to the final offer, so it is not over while that one waits for its answer. */
  waits(id: string): boolean {
    const m = this.of(id);
    return m?.role === "buyer" && !!(m.closing || m.done) && !(m.done && this.signedAt(m.done)) && this.h.now() <= m.until + TAKE;
  }
  /**
   * Refuses to delete the first mailbox while the other company needs it to find the final offer. Gives the final offer that
   * is over. One that never went out needs nothing: whoever sent the link may end it.
   */
  async needed(id: string | undefined): Promise<string | undefined> {
    const done = id && this.waits(id) ? this.of(id)!.done : undefined;
    if (done && (await this.h.one(done, async (job) => job.state().status)) === "offered") throw new JobRefusedError(finds(done));
    return done;
  }
  /** Again with the lock held, right before the delete. `over`: what needed() gave. */
  stillNeeded(id: string, over: string | undefined): void { const done = this.waits(id) ? this.of(id)!.done : undefined; if (done && done !== over) throw new JobRefusedError(finds(done)); }
  /** This side took the link back, and VERNOT has not deleted it yet. No final offer goes out any more. */
  private ending(id: string): boolean { return this.h.read(id)?.unlink === true; }
  /** Its record split before anybody was bound, so the same offer can be made again. */
  split(id: string): boolean { return !!this.of(id)?.split; }
  /** And its mailbox was deleted, so no yes can come any more: it takes no room under the monthly limit. */
  dropped(id: string): boolean { const m = this.of(id); return !!m?.split && !!m.back; }
  /** A person lets the agent do other business with that company again, or change a negotiated deal. Never call it for an agent. */
  async clear(ref: string): Promise<void> {
    const id = this.must(ref), go = async () => { const m = this.mine(id); if (m) this.save(id, { ...m, clear: true }); this.h.keep(id, { talk_ok: true }); };
    await (this.h.started(id) ? this.h.one(id, go) : go());
  }

  /** An offer from a link that nobody here has answered: whether other prices and dates are welcome. */
  look(s: { id: string; terms: JobTerms; status: string }, events: ReadEvent[], v: AgreementView): void {
    const t = talkOf(s.id, s.terms, s.status, events, (x) => this.h.money(x));
    if (!t) return;
    v.negotiation = { status: t.status, your_turn: t.status === "open" && t.last === "buyer", left: { you: t.left.worker, them: t.left.buyer }, until: t.until, offers: t.offers };
    if (t.status === "open" && t.offers.length === 1) v.next = [...v.next, `This company takes other offers: you can suggest another price or date (counter) until ${t.until}. That binds nobody.`];
  }
  /** How it stands, for the agreement's own view. */
  view(job: Job, v: AgreementView): void {
    const t = this.talk(job), note = this.h.read(job.id);
    if (note?.from && note.talk_signed === undefined && bound(job)) this.h.keep(job.id, { talk_signed: this.h.now() });
    if (v.notes) v.notes = v.notes.map((n) => ({ ...n, text: talkWords(n.text) }));
    if (v.history) v.history = v.history.map((n) => (n.text ? { ...n, text: talkWords(n.text) } : n));
    if (typeof note?.from === "string") {
      v.came_from = note.from;
      if (v.status === "offered" && !v.notes?.some((n) => n.by === "worker")) v.next = [v.you === "buyer" ? `This is the final offer, with the terms both agreed in ${note.from}. Wait for the other company to agree to the deal once more: it finds this offer from there.` : `This is the final offer, with the terms both agreed in ${note.from}. Accept it to be bound.`];
    }
    if (!t || v.you === "neither") return;
    this.firstTerms.set(job.id, t.puts[0].terms);
    const role = v.you, last = t.puts[t.puts.length - 1], m = this.mine(job.id), s = v.status, made = (by: Side) => t.puts.filter((p) => p.by === by).length;
    const events = job.log.events(), accepted = events.some((e) => e.event === "accept"), back = !m?.done && !accepted && ((!!t.final && !!m?.back) || (!t.final && (s === "offered" || s === "cancelled" || (!!t.agreed && s === "expired")) && (v.mailbox === "gone" || this.ending(job.id) || takenBack(events)))), torn = s === "forked" && !accepted;
    const status = back || torn ? "over" : m?.done || t.final ? "replaced" : t.agreed && ["offered", "expired"].includes(s) || s === "cancelled" && (m?.closing || (t.agreed && role === "worker" && this.h.now() <= t.until + TAKE)) ? "agreed" : s === "offered" ? "open" : "over";
    if (m) {
      const ended = back || torn || events.some((e) => e.event === "cancel" || e.event === "decline"), partner = job.log.open ? m.partner : job.partner;
      const { split: _, ...rest } = m, now: Mine = { ...rest, ...(partner ? { partner } : {}), ...(t.agreed ? { agreed: true as const } : {}), ...(m.signed === undefined && bound(job) ? { signed: this.h.now() } : {}), ...(status === "over" && ended && m.over === undefined ? { over: this.h.now() } : {}), ...(torn ? { split: true as const, ...(v.mailbox === "gone" ? { back: true as const } : {}) } : {}) };
      if (jcs(now as never) !== jcs(m as never)) this.save(job.id, now);
    }
    const turn = status === "open" && last.by !== role, left = Math.max(0, t.rounds - made(role));
    v.negotiation = {
      status, your_turn: turn, left: { you: left, them: Math.max(0, t.rounds - made(other(role))) }, until: new Date(t.until).toISOString(),
      offers: offersOf(t),
      ...(m?.done ? { became: m.done } : {}),
    };
    if (this.replaced(job.id)) {
      v.used = amountText(0, m!.currency);
      if (v.payment && v.payment.status === "okay") v.payment = { ...v.payment, status: "held", why: LATE };
    }
    if (this.replaced(job.id) && accepted) { v.notice = `${LATE} Tell a person. The agreement is ${m!.done}.`; v.next = [v.notice]; }
    else if (status === "replaced") v.next = m?.done ? [`Both agreed. The agreement is now ${m.done}.`] : [t.agreed?.by === role ? "The buyer agreed to your offer and sent those terms as a new offer. Agree to the deal to accept it. You are not bound before that." : "Both agreed, and the buyer sent the agreed terms as a new offer. Agree to the deal once more to accept it."];
    else if (back) { if (role === "worker") v.notice = BACK; v.next = [BACK]; }
    else if (torn) { const x = split(job.state().forkedBy, role); v.next = [`${x[0].toUpperCase()}${x.slice(1)}.`]; }
    else if (this.off && !this.h.person && ["open", "agreed"].includes(status)) v.next = [`${this.off[0].toUpperCase()}${this.off.slice(1)}.`];
    else if (status === "agreed") v.next = [role === "buyer" ? (t.agreed?.by === role ? "The other company agreed to your offer. Agree to the deal to send it as the final offer. Nobody is bound yet." : "Both agreed. Agree to the deal once more to send it as the final offer.") : "Both agreed. Wait for the buyer to send the final offer. Nobody is bound yet."];
    else if (status === "open") v.next = m && m.tries >= TRIES ? [`${STOPPED[0].toUpperCase()}${STOPPED.slice(1)}.`] : !turn ? ["Wait for the other company's answer."]
      : t.puts.length === 1 ? ["Accept the offer, make another one, or decline."] : [`Agree to the deal on the table, ${left ? "make another offer" : "it was their answer to your last offer"}, or end it. Nobody is bound yet.`];
    else if (s === "expired") v.next = ["The time to agree ran out. Nothing is owed."];
  }
}
/** Both are bound: accepted, and nobody took it back. */
const bound = (job: Job): boolean => job.log.events().some((e) => e.event === "accept") && !job.state().cancelledBy.length;
const LATE = "The other company also signed a yes to the first offer, which the agreed one replaced. Nothing counts for it.";
/** How a hold on an open link that was taken meanwhile begins. */
export const MEANWHILE = "this agent was negotiating with that company in";
const same = (title: string, what: string) => title === what || (title.endsWith("…") && what.startsWith(title.slice(0, -1)));
const finds = (done: string) => `both agreed on other terms, and the other company finds the final offer through this link. To take that back, cancel the final offer: ${done}`;
const busy = (id: string) => `this agent is negotiating with that company (${id}), so it signs nothing else with it until that is agreed, or for a day after it ended. A person can do this one, or let the agent: npx @vernotprotocol/mcp agreement clear ${id}`;
const WHOM = "say whom you expect this offer from: website, or trust with the key id that company gave you";
const NOT_OPEN = "the company that sent this offer did not open it to negotiation. You can say what you would change: ask";
