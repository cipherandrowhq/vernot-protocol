// SPDX-License-Identifier: Apache-2.0
/**
 * Puts an agent under the rules its owner sets in the VERNOT Cloud dashboard: ask me first, at most so much a day, at most
 * so many times a day, never, and Stop. Wire it once, then everything is a switch in the dashboard.
 *
 *   export const vernot = connect();                                    // reads VERNOT_KEY
 *   const refund = vernot.tool("refund_guest", refundGuest, { amount: "amount", says: (a) => `Refund ${a.amount} dollars on ${a.booking}` });
 *
 * Before the tool runs, Cloud is asked, so every copy of the agent shares one set of rules and one day's total. It needs no
 * disk, so it works on hosts such as Vercel, Lovable and Replit. When Cloud can't be reached the tool does not run, unless
 * it only reads, or Cloud said in the last 10 minutes that it has no rule (`blockIfUnsure` turns both off). It runs inside
 * your own program, so it holds an agent that follows its code, not someone who can change it.
 *
 * Make each tool once, at the top of a file, with everything it needs in its arguments: a yes is for one tool with one set
 * of arguments. A tool that knows who is signed in some other way needs `who`. Without it, a yes counts only for the very
 * function that asked, so one visitor's yes never runs for another.
 *
 * What Cloud gets: the tool's name, the amount, where the program runs, and with `per` the customer, shop or account it is for. The words of a call go there only when it waits
 * for a person, or when an owner turned on readable summaries.
 */
import { createIdentity, vernot as makeVernot, type VernotIdentity } from "./sdk";
import { Stamper, memoryStampStore, wireBytes } from "./stampQueue";
import { lateTrailId, Trail, type TrailRecord } from "./trail";
import { cleanSummary, stampDigest } from "./receipts/summaryLine";
import { lateKeeper } from "./trailFile";
import { fileStampStore } from "./stampFiles";
import { b64url, carried, envOf, Extra, fingerprint, keyInFile, lateContext, nameOk, open, parseSecret, perOf, placeOf, plain, readAmount, readPer, seal, sealKeys, seesMore, split, wordsOf, type Env, type Place } from "./askWire";

export type NotDoneCode = "waiting" | "over_day" | "too_big" | /** More than one call may be. */ "over_most" | /** The owner blocked this customer. */ "blocked" | "over_times" | "never" | "no_amount" | "stopped" | "said_no" | "expired" | "too_many" | "unreachable" | "not_set_up"
  | /** A person said yes to this same call earlier, and it ran. */ "already_done" | /** The same, and it runs now. */ "being_done" | /** Approved, and it failed. */ "failed" | /** The amount was another one after the yes. */ "changed";
/** The tool did not run now. `message` is written for the model to read. */
export class NotDoneError extends Error {
  constructor(readonly code: NotDoneCode, message: string, readonly id?: string) { super(message); this.name = "NotDoneError"; }
}

/** A call that ran after a person said yes. */
export interface ApprovedCall { tool: string; args: unknown[]; result?: unknown; error?: unknown; by?: string }
export interface ConnectOptions {
  /** The secret from the dashboard. Default: VERNOT_KEY. */
  key?: string;
  /** The agent's name, for a key that holds none. */
  name?: string;
  apiUrl?: string;
  /** Where this program answers `wake`, such as "/api/vernot" or a full https address. Then an approved call runs right after the yes. */
  wake?: string;
  /** What the dashboard calls the host this runs on, such as "Lovable". For a host it can't recognize by itself. */
  place?: string;
  /** Seconds a call waits for a person before it returns. Default 0: the agent says it is waiting, and the call runs after the yes. */
  wait?: number;
  /** Called when a call ran after a person's yes: tell your customer here. */
  after?: (call: ApprovedCall) => unknown;
  /** Keeps each signed record, such as in your database. Default: the trails folder, where there is a disk to keep. */
  save?: (record: TrailRecord) => unknown;
  /**
   * Which person or program asked the agent, such as the signed in user's email, or a function that returns it when a call is
   * made. It is signed into your own record beside each call, and is not sent to VERNOT. It is what your program says, so take it from your own sign in.
   */
  askedBy?: string | (() => unknown);
  /** Signed receipts of each call. Default true. */
  receipts?: boolean;
  /**
   * Keeps what goes into and comes out of each tool beside the signed record instead of inside it, so it can be taken out
   * later and the rest still checks out (`redactTrail`). For personal details. Only records made from then on. Default false.
   */
  redactable?: boolean;
  /** For every tool, unless it says otherwise: see `ToolOptions.blockIfUnsure`. */
  blockIfUnsure?: boolean;
  env?: Env;
  fetch?: typeof fetch;
}
export interface ToolOptions<A extends unknown[] = unknown[]> {
  /** The argument that holds the amount, or a function that returns it. */
  amount?: string | ((...args: A) => unknown);
  /** What the amount is counted in, such as "dollars", up to 20 characters. The dashboard shows it after the number. */
  unit?: string;
  /**
   * What the owner may count and block by: the argument that names the customer, shop or account, such as "customer_id". Then
   * the dashboard offers "at most 100 dollars a day for each customer" and "never for these". Somewhere deeper in the
   * arguments? Give it a name and a function: { customer: (a) => a.order.customer }.
   */
  per?: string | Record<string, (...args: A) => unknown>;
  /** One line a person reads before saying yes, such as "Refund 40 dollars on PB-91". Leave out passwords and card numbers. */
  says?: (...args: A) => string;
  /** The tool only reads, so it goes on when Cloud can't be reached. */
  reads?: boolean;
  /**
   * For a risky tool, such as a payment: it never runs unless Cloud allowed this very call. Without it, a tool with no rule
   * goes on while Cloud can't be reached if Cloud answered this program in the last 10 minutes. One that has just started waits for Cloud. Default false.
   */
  blockIfUnsure?: boolean;
  /** Who the call is for, such as the signed in user's id, or a function that gets what the tool gets and returns it. For a tool that knows its visitor some other way than by its arguments: a person sees it, and a yes for one never runs for another. */
  who?: string | ((...args: any[]) => unknown);
  /** Which person or program asked for this call, in place of the one for the whole agent: see `ConnectOptions.askedBy`. The function gets what the tool gets. */
  askedBy?: string | ((...args: any[]) => unknown);
  wait?: number;
  after?: (call: ApprovedCall) => unknown;
}
export interface CheckResult { ok: boolean; agent?: string; place: string; tools: string[]; problem?: string }

type Fn = (...args: any[]) => unknown;
interface Tool { fn: Fn; o: ToolOptions<any[]>; /** What it was made from, to tell a second one from the same one again. */ from: unknown; /** Made while the program served visitors. */ late: boolean }
interface Ready { name: string; apiKey: string; identity: VernotIdentity; keys: Awaited<ReturnType<typeof sealKeys>> }
interface Answer { do: "go" | "words" | "wait" | "no" | "done"; why?: NotDoneCode; id?: string; until?: number; state?: string; at?: number; again?: number }
interface Reply { answer: Answer; ready?: number; lines?: boolean; ruled?: boolean; id?: string; by?: string }
/** One call of a tool. */
interface Job {
  id: string; name: string; o: ToolOptions<any[]>; per?: string;
  /** Its own arguments: a copy when they are plain data, so nothing changes them while a person decides. */
  args: unknown[]; data: unknown[] | null; ctx: unknown[]; amount?: number;
  run(args: unknown[]): unknown;
  who?: string;
  /** Who asked the agent, for its own record only. */
  asked?: string;
  /** The one function, object or signed in user this call belongs to: never joined with another's. */
  mark?: string;
  /** Places left out in its arguments. */
  gaps: number[];
  /** Only the program that asked can run it. */
  stays: boolean;
  /** Made with `call`: no other program holds its function. */
  mine: boolean;
}

const API = "https://api.vernot.dev", TIMEOUT_MS = 6_000, SLEEPY_WAIT_MS = 2_000, FREE_FOR_MS = 10 * 60_000, TRAIL_MAX = 400;
const NEW_KEY = "Open Agents in the VERNOT Cloud dashboard and press New key beside this agent";
const HOW = "Do not try another way and do not split it up.";
const SAYS: Record<NotDoneCode, string> = {
  waiting: "NOT DONE YET. A person has to say yes to this first, and they have been asked. Say that it is waiting for approval. After a yes it runs while this program is running, or the next time it starts, so do not call this again.",
  over_day: `NOT DONE. This would go over today's limit. Say that this would go over today's limit, so it can't be done today. ${HOW}`,
  too_big: `NOT DONE. This is more than this agent may do in a whole day. Say that it is over the limit, so it can't be done here. ${HOW}`,
  over_most: `NOT DONE. This is more than this agent may do in one call. Say that it is over the limit, so it can't be done here. ${HOW}`,
  blocked: `NOT DONE. This agent is not allowed to do this for this one. Say that you can't do it here. ${HOW}`,
  over_times: `NOT DONE. This was already done as many times as allowed today. Say that today's limit is reached, so it can't be done today. ${HOW}`,
  never: `NOT DONE. This agent is not allowed to do this. Say that you can't do it. ${HOW}`,
  no_amount: `NOT DONE. This has a daily limit, and the amount could not be read. ${HOW}`,
  stopped: "NOT DONE. This agent was stopped by the people who run it. Say that this can't be done right now. Do not call any more tools.",
  said_no: `NOT DONE. A person looked at this and said no. Say that it was not approved. ${HOW}`,
  expired: "NOT DONE. Nobody answered in time, so it did not run. Say that it was not approved in time.",
  too_many: "NOT DONE. Too many requests already wait for a person. Say that it can't be done right now.",
  unreachable: "NOT DONE. The rules for this could not be checked just now, so it did not run. Say that it can't be done right now and to try again in a few minutes.",
  not_set_up: "NOT DONE. This agent is not fully set up yet, so it did not run. Say that it can't be done right now.",
  already_done: "DONE ALREADY. A person said yes to this same call, and it ran$AT. It was not done a second time. Say that it is done. Only if they want it done once more, call this again.",
  being_done: "NOT DONE AGAIN. A person said yes to this same call, and it is being done right now. Say that it was approved and is on its way. Do not call this again.",
  failed: "NOT DONE. A person said yes to this, but it failed. Say that it did not work.",
  changed: "NOT DONE. The amount changed after a person said yes, so it did not run. Say that it needs approval again.",
};
/** The same for the person who reads the program's log. */
const NOTES: Record<NotDoneCode, string> = {
  waiting: "waits for your yes: dash.vernot.dev/account/#approvals. After a yes it runs while this program is up, or the next time it starts.",
  over_day: "was not done: it would go over today's limit.", too_big: "was not done: it is more than a whole day's limit.", over_most: "was not done: it is more than one call may be.",
  blocked: "was not done: it is for one you blocked, or it didn't say who it is for.", over_times: "was not done: it was done as often as allowed today.", never: "was not done: your rule says never.",
  no_amount: "was not done: it has a limit, and no amount could be read.", stopped: "was not done: this agent is stopped.", said_no: "was not done: a person said no.", expired: "was not done: nobody answered in time.",
  too_many: "was not done: too many calls already wait for an answer.", unreachable: "was not run, because its rules could not be checked.", not_set_up: "was not done: this agent is not set up yet.",
  already_done: "got your yes and was done already, once.", being_done: "got your yes and is being done now, once.", failed: "failed after a yes.", changed: "was not done: the amount changed after the yes.",
};
const when = (at?: number) => (at ? ` at ${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC` : "");
const wrong = (code: NotDoneCode, id?: string, a: { at?: number; again?: number; mine?: boolean } = {}) => new NotDoneError(code, [
  code === "waiting" && a.mine ? "NOT DONE YET. A person has to say yes to this first, and they have been asked. After a yes it runs on its own while this program is up. If it has ended by then, make the same call again." : (SAYS[code] ?? SAYS.unreachable).replace("$AT", when(a.at)),
  ...(a.again ? [`The same call already ran${when(a.again)}, after a person said yes. If they mean that one, say that it is done.`] : []),
].join(" "), id);
/** How a call that gave no answer reads on its receipt. */
const endOf = (said: string) => said.startsWith("NOT DONE YET") ? "Waits for a yes" : said.startsWith("DONE ALREADY") ? "Already done, not done twice" : said.startsWith("NOT DONE AGAIN") ? "Being done, not done twice" : said.startsWith("NOT DONE") ? "Not done" : "Failed";
const unitOf = (o: { unit?: string }): { unit?: string } => { const unit = o.unit === undefined ? "" : nameOk(o.unit, 20, ""); return unit ? { unit } : {}; };
const labelOf = (o: { per?: string | Record<string, unknown> }) => { const p = perOf(o.per); return p ? p[0] : ""; };
const doneAs = (a: Answer): NotDoneCode => (a.state === "ran" ? "already_done" : a.state === "failed" ? "failed" : "being_done");
/** A function that uses the object it is called on, so a call can't be done without that object. */
const needsThis = (fn: Fn) => { const s = Function.prototype.toString.call(fn); return /\bthis\b|\bsuper\b/.test(s) && !/^(async\s*)?(\([^)]*\)|[\w$]+)\s*=>/.test(s); };
let loading = true;
void Promise.resolve().then(() => { loading = false; });
/** Whether a file of the program is being loaded now. Later on, a visitor may be served. */
function atTop(): boolean {
  if (loading) return true;
  const E = Error as { stackTraceLimit?: number }, was = E.stackTraceLimit;
  try { E.stackTraceLimit = 200; return /^\s+at (?!async )[^\n]*node:internal\/modules\//m.test(new Error().stack ?? ""); } catch { return false; } finally { try { E.stackTraceLimit = was; } catch { /* frozen */ } }
}
/** For tests: what a file does at its top. */
export function atTheTop<T>(make: () => T): T { const was = loading; loading = true; try { return make(); } finally { loading = was; } }
const marks = new WeakMap<object, string>();
const markOf = (x: object) => { let m = marks.get(x); if (!m) marks.set(x, m = newId()); return m; };
/** `p`, or undefined after `ms`. Leaves no timer behind. */
const within = async <T>(p: Promise<T>, ms: number): Promise<T | undefined> => { let t: ReturnType<typeof setTimeout> | undefined; try { return await Promise.race([p, new Promise<undefined>((r) => { t = setTimeout(() => r(undefined), ms); })]); } finally { clearTimeout(t); } };
/** A generator someone has to read before anything happens. */
const streams = (x: unknown): x is AsyncGenerator<unknown> => !!x && typeof (x as { next?: unknown }).next === "function" && (typeof (x as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function" || typeof (x as Iterable<unknown>)[Symbol.iterator] === "function");
const makesStream = (fn: Fn) => /^(Async)?GeneratorFunction$/.test(fn.constructor?.name ?? "");
/** A tool that streams still does. Every other one answers with a promise. */
export type Wrapped<R> = R extends AsyncGenerator<infer T> | Generator<infer T> ? AsyncGenerator<T | string> : Promise<Awaited<R> | string>;
/** Cloud could not be asked. `problem` is for the developer's log. */
class Unreachable extends Error { constructor(readonly problem: string, readonly setup = false, /** Cloud said this key may do nothing. */ readonly refused = false) { super(problem); } }
/** One object of arguments is recorded as it is, like every other trail. */
const asRecord = (j: Job) => { const p = j.data ?? []; return p.length === 1 && p[0] && typeof p[0] === "object" && !Array.isArray(p[0]) ? p[0] : { positional: p }; };
const askedIn = (j: Job): Record<string, string> => (j.asked ? { asked_by: j.asked } : {});
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const newId = () => b64url(crypto.getRandomValues(new Uint8Array(18)));

const NO_KEY_FILE = "trails/not-signed.log", safe = (name: string) => name.replace(/[^\w.-]+/g, "_");
const nodeFs = () => (globalThis as { process?: { getBuiltinModule?: (id: string) => any } }).process?.getBuiltinModule?.("node:fs");

export class Connection {
  private readonly env: Env;
  readonly place: Place;
  private readonly tools_ = new Map<string, Tool>();
  private ready_?: Promise<Ready>;
  private trail_?: Trail;
  private stamper_?: Stamper;
  /** An approved call that an earlier run of this program asked for gets a small record of its own, which the report joins to the request. */
  private late_ = new Map<string, Trail>();
  /** An owner keeps readable lines: Cloud says so in each answer. */
  private lines = false;
  /** The list of tools Cloud has. */
  private told = "";
  /** Tools with no rule on them, and when Cloud said so. */
  private free = new Map<string, number>();
  /** Tools that Cloud last said may not run at all, or "*" for a stopped agent. */
  private shut = new Set<string>();
  /** Names under which a visitor may have a function of their own, with no word on who it is for. */
  private many = new Set<string>();
  /** Tools that got who is signed in from a framework. */
  private seen = new Set<string>();
  /** The newest function for each tool and person. */
  private forWho = new Map<string, Tool>();
  /** Calls of this program that wait. */
  private held = new Map<string, Job>();
  /** Yeses this program set out to run, until Cloud's answer is here. */
  private takes = new Map<string, { id: string; tool: string; box: string | null; token: string }>();
  /** Calls whose answer never came, by fingerprint: the same call asks again under the same id, so nothing counts twice. */
  private lost = new Map<string, { id: string; at: number }>();
  /** What still has to reach Cloud. */
  private pending = new Set<Promise<unknown>>();
  private watching = false;
  private watchUntil = 0;
  private running?: Promise<number>;
  private said = new Set<string>();
  private noted = new Map<string, number>();

  constructor(private readonly o: ConnectOptions = {}) { this.env = o.env ?? envOf(); this.place = placeOf(this.env, o.place); }

  /**
   * Wraps one tool. The wrapped tool takes the same arguments. When it may not run, it returns a sentence for the model
   * instead of the result; use `call` in code that should get an error.
   */
  tool<A extends any[], R>(name: string, fn: (...args: A) => R, o: ToolOptions<A> = {}): (...args: A) => Wrapped<R> {
    return this.wrap(name, fn as Fn, o as ToolOptions<any[]>, fn) as (...args: A) => Wrapped<R>;
  }

  private wrap(name: string, fn: Fn, o: ToolOptions<any[]>, from: unknown, raw = fn): Fn {
    const n = nameOk(name, 100), t: Tool = { fn, o, from, late: o.who === undefined && this.place.visits && !atTop() }, had = this.tools_.get(n), c = this;
    if (typeof o.who === "string") {
      const k = `${n}\n${o.who}`; this.forWho.delete(k); this.forWho.set(k, t);
      if (this.forWho.size > 1_000) this.forWho.delete(this.forWho.keys().next().value!);
    } else if (t.late) {
      this.many.add(n);
      this.warn(`${n} is made while a visitor is served, so it may hold who that is. After a yes it can only run while that visitor's request is open. Make it once, at the top of a file, or say who it is for: { who: userId }.`);
    } else if (had && had.from !== from) {
      this.many.add(n);
      this.warn(`${n} is made more than once. If those are two tools, give each its own name. If your code makes it for each visitor, a yes can only run it while that visitor's request is open. Make each tool once, or say who it is for: { who: userId }.`);
    }
    this.tools_.set(n, t);
    const job = (self: unknown, args: unknown[]) => {
      const bound = self !== undefined && self !== null && self !== globalThis && needsThis(fn) ? markOf(Object(self) as object) : "";
      return this.job(n, o, args, (a) => fn.apply(self, a), { own: this.many.has(n) ? markOf(Object(from) as object) : "", bound, raw });
    };
    const wrapped = makesStream(fn)
      ? async function* (this: unknown, ...args: unknown[]) {
        let out: unknown;
        try { out = await c.go(job(this, args)); } catch (e) { if (!(e instanceof NotDoneError)) throw e; out = e.message; }
        if (streams(out)) yield* out; else yield out;
      }
      : async function (this: unknown, ...args: unknown[]) {
        try { return await c.go(job(this, args)); } catch (e) { if (e instanceof NotDoneError) return e.message; throw e; }
      };
    Object.defineProperty(wrapped, "name", { value: fn.name || n, configurable: true });
    return wrapped;
  }

  /** Wraps a whole set or list: functions, or tool objects that hold one as `execute`, `handler`, `func`, `run` or `invoke`. */
  tools<T extends Record<string, any> | readonly any[]>(set: T, o: { [K in keyof T]?: ToolOptions<any[]> } | Record<string, ToolOptions<any[]>> = {}): T {
    const one = (name: string | undefined, t: unknown): unknown => {
      if (!name) { this.warn("a tool in the list has no name, so it is not wrapped."); return t; }
      const opts = (o as Record<string, ToolOptions<any[]> | undefined>)[name] ?? {}, x = t as Record<string, Fn>;
      if (typeof t === "function") return this.tool(name, t as Fn, opts);
      const k = t && typeof t === "object" ? ["execute", "handler", "func", "_call", "run", "invoke"].find((y) => typeof x[y] === "function") : undefined;
      if (!k) { this.warn(`the tool ${name} has nothing to run here, so it is not wrapped.`); return t; }
      // A method shared by all objects of a class says nothing about which one this is.
      const from = Object.prototype.hasOwnProperty.call(t, k) && !needsThis(x[k]) ? x[k] : t;
      const made = (fn: Fn) => Object.assign(Object.create(Object.getPrototypeOf(t)), t, { [k]: fn }) as unknown;
      if (k !== "invoke" || (x as unknown as { type?: string }).type !== "function") return made(this.wrap(name, x[k].bind(t), opts, from, x[k]));
      // OpenAI's agent tools take (context, arguments as text, details). The context is the program's own and stays here.
      const inner = x.invoke.bind(t), w = this.wrap(name, (a: unknown, e?: Extra) => inner(e?.run, typeof a === "string" ? a : JSON.stringify(a), e?.details), opts, from, x.invoke);
      return made((run: unknown, input: unknown, details: unknown) => { let a = input; try { a = JSON.parse(String(input)); } catch { /* as it came */ } return w(a, new Extra(run, details)); });
    };
    if (Array.isArray(set)) return set.map((t: { name?: string } | undefined) => one(t?.name, t)) as unknown as T;
    return Object.fromEntries(Object.entries(set).map(([name, t]) => [name, one(name, t)])) as T;
  }

  /**
   * Runs one action of your own code under the rules. Throws NotDoneError when it may not run. `args` has to say everything
   * that matters: a yes also counts when the same call is made again, such as by a script that starts anew.
   */
  async call<R>(name: string, args: unknown, fn: () => R, o: ToolOptions<any[]> = {}): Promise<Awaited<R>> {
    return await this.go(this.job(nameOk(name, 100), o, [args], fn, null)) as Awaited<R>;
  }

  /** `of`: the wrapped function it is a call of. Null: made with `call`. */
  private job(name: string, o: ToolOptions<any[]>, args: unknown[], run: (a: unknown[]) => unknown, of: { own: string; bound: string; raw: Fn } | null): Job {
    const { own, ctx } = split(args), data = plain(own), amount = this.amountOf(name, o, own), per = this.perFor(name, o, own), who = this.whoOf(name, o, own, ctx);
    // Who is signed in can come with a framework's context. Only a function that can see it needs to be told apart by it.
    const user = of && seesMore(of.raw, own.length) ? carried(ctx) : [];
    if (user.length) this.seen.add(name);
    const mark = [of?.bound ?? "", ...(who === undefined ? [of?.own ?? "", ...user.map((x) => { const p = plain([x]); return p ? JSON.stringify(p) : typeof x === "object" ? markOf(x as object) : newId(); })] : [])].filter(Boolean).join("\n");
    const gaps = own.flatMap((x, i) => (x === undefined ? [i] : []));
    return { id: newId(), name, o, args: data ? data.map((x, i) => (gaps.includes(i) ? undefined : x)) : own, data, gaps, ctx, run, stays: !data || !of || Boolean(mark) || user.length > 0, mine: !of, ...(per === undefined ? {} : { per }), ...(who === undefined ? {} : { who }), ...(mark ? { mark } : {}), ...(amount === undefined ? {} : { amount }), ...this.askedOf(name, o, own, ctx) };
  }
  private askedOf(name: string, o: ToolOptions<any[]>, own: unknown[], ctx: unknown[]): { asked?: string } {
    try {
      const mine = typeof o.askedBy === "function" ? o.askedBy(...own, ...ctx.map((x) => (x instanceof Extra ? x.run : x))) : o.askedBy, all = this.o.askedBy;
      const x = mine ?? (typeof all === "function" ? all() : all), asked = x === undefined || x === null ? null : cleanSummary(String(x));
      return asked ? { asked } : {};
    } catch (e) { this.warn(`"askedBy" of ${name} failed (${e instanceof Error ? e.message : String(e)}), so its record does not say who asked.`); return {}; }
  }
  private whoOf(name: string, o: ToolOptions<any[]>, own: unknown[], ctx: unknown[]): string | undefined {
    if (typeof o.who !== "function") return o.who === undefined ? undefined : String(o.who);
    try { const w = o.who(...own, ...ctx.map((x) => (x instanceof Extra ? x.run : x))); if (w !== undefined && w !== null && w !== "") return String(w); } catch { /* said below */ }
    this.warn(`"who" of ${name} gave nothing, so after a yes it can only run in the program that asked.`);
    return undefined;
  }

  /**
   * For a web route, such as `export const GET = vernot.wake, POST = vernot.wake`. Cloud calls it when a person says yes,
   * and the approved calls run. Anyone may call it: it can only run what a person already approved.
   */
  wake = async (req?: unknown, res?: unknown): Promise<Response> => {
    // Some frameworks hand over { request }, others the request itself.
    const q = req as { method?: string; request?: { method?: string } } | undefined, get = (q?.request ?? q)?.method === "GET";
    let status = 200, body: Record<string, unknown>;
    if (get) { const c = await this.check(); status = c.ok ? 200 : 503; body = c.ok ? { vernot: "connected", on: c.place } : { vernot: "not connected", problem: c.problem }; }
    else body = { ran: await this.runApproved() };
    const r = res as { statusCode?: number; setHeader?(k: string, v: string): void; end?(b: string): void } | undefined;
    if (typeof r?.end === "function") { r.statusCode = status; r.setHeader?.("Content-Type", "application/json"); r.end(JSON.stringify(body)); }
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };

  /** Says hello to Cloud, so the agent and its tools show up in the dashboard. Never throws. */
  async check(): Promise<CheckResult> {
    const base = { place: this.place.label, tools: [...this.tools_.keys()] };
    try {
      const r = await this.setUp(), list = this.list(); this.wakeUrl();
      await this.post({ op: "hello", tools: list }); this.told = JSON.stringify(list);
      return { ok: true, agent: r.name, ...base };
    } catch (e) { return { ok: false, ...base, problem: e instanceof Unreachable ? e.problem : "Something went wrong here." }; }
  }

  /** Runs what a person approved since. Returns how many ran. Never throws. */
  async runApproved(): Promise<number> {
    return this.running ??= this.runReady().catch((e) => { this.report(e); return 0; }).finally(() => { this.running = undefined; });
  }

  /**
   * Waits for the receipts, and for word on how each call went, on their way. For the end of a script or a job. Where there is a
   * disk to keep, a receipt that could not be sent waits in trails/unsent, and the next run sends it.
   */
  async flush(timeoutMs = 8_000): Promise<void> {
    await within(Promise.allSettled([...this.pending]).then(() => this.stamps()).then(() => this.stamper_?.flush()), timeoutMs);
    const left = await this.stamper_?.stats().then((x) => x.pending, () => 0) ?? 0;
    if (left) this.warn(`${left} ${left === 1 ? "receipt is" : "receipts are"} not sent yet. ${this.folder() ? "They wait in trails/unsent, and the next run sends them." : "They are kept in memory, so they are lost if this program ends now."}`);
  }
  private async stamps(): Promise<void> { await within(Promise.all([this.trail_, ...this.late_.values()].map((t) => t?.flush())), 8_000); }

  private async go(j: Job): Promise<unknown> {
    let r: Reply;
    try { r = await this.ask(j); } catch (e) {
      if (!(e instanceof Unreachable)) throw e;
      this.report(e);
      const known = this.free.get(j.name), shut = this.shut.has("*") || this.shut.has(j.name);
      if (!(j.o.blockIfUnsure ?? this.o.blockIfUnsure) && ((j.o.reads && !e.refused && !shut) || (!e.setup && known !== undefined && Date.now() - known < FREE_FOR_MS))) { if (e.setup) this.unsigned(j, true); return this.run(null, j, j.ctx); }
      if (e.setup) { this.unsigned(j, false); throw wrong("not_set_up"); }
      // Signed here and now. Its receipts go out once Cloud answers.
      return this.refuse(j, wrong("unreachable"));
    }
    // On a host that sleeps, this visit may be the only chance to run them.
    // One that is running now may be what made this call, so it isn't waited for.
    if ((r.ready || this.takes.size) && !this.running) await this.later(this.runApproved(), 10_000);
    const a = r.answer;
    if (a.do === "go") return this.run(r.id ?? j.id, j, j.ctx, r.by);
    if (a.do === "done") return this.refuse(j, wrong(doneAs(a), j.id, a));
    if (a.do === "wait" && a.id) {
      this.held.set(a.id, j);
      const got = (await this.waitFor(a.id, j, (j.o.wait ?? this.o.wait ?? 0) * 1000));
      if (got) this.held.delete(a.id);
      if (got?.answer.do === "go") return this.run(a.id, j, j.ctx, got.by);
      if (got?.answer.do === "done") return this.refuse(j, wrong(doneAs(got.answer), a.id, got.answer));
      if (got) return this.refuse(j, wrong(got.answer.why ?? "said_no", a.id), a.id, got.by ? { denied_by: got.by } : {});
      this.watch(a.until ?? Date.now());
      // The id is signed too, so a report can join this request to its run.
      return this.refuse(j, wrong("waiting", a.id, { again: a.again, mine: j.mine }), undefined, { approval_asked: a.id });
    }
    return this.refuse(j, wrong(a.why ?? "unreachable", j.id, { again: a.again }), j.id);
  }

  private async ask(j: Job): Promise<Reply> {
    const { keys } = await this.setUp(), { who, mark, gaps } = j, list = this.list(), told = JSON.stringify(list);
    const fp = await fingerprint(keys.mac, j.name, j.data, j.id, { who, mark, gaps }), was = this.lost.get(fp);
    this.lost.delete(fp);
    if (was && Date.now() - was.at < FREE_FOR_MS) j.id = was.id;
    const body = { op: "call", id: j.id, tool: j.name, fp, ...(j.amount === undefined ? {} : { amount: j.amount }), ...(j.per === undefined ? {} : { per: j.per }), ...(j.mine ? { ...unitOf(j.o), ...(labelOf(j.o) ? { by: labelOf(j.o) } : {}), ...(j.o.reads === undefined && this.tools_.has(j.name) ? {} : { reads: j.o.reads === true }) } : {}), ...(who === undefined && mark === undefined && (this.many.has(j.name) || !this.seen.has(j.name)) ? {} : { who: true }), ...(told === this.told ? {} : { tools: list }) };
    let r: Reply;
    try { r = await this.post<Reply>(body); } catch (e) { if (this.lost.size < 200) this.lost.set(fp, { id: j.id, at: Date.now() }); throw e; }
    this.told = told;
    const { why } = r.answer; this.shut.delete("*"); this.shut.delete(j.name);
    if (why === "stopped" || why === "never") this.shut.add(why === "never" ? j.name : "*");
    if (why === "stopped") this.free.clear();
    else if (r.answer.do === "go" && r.ruled === false) this.free.set(j.name, Date.now()); else this.free.delete(j.name);
    if (r.answer.do !== "words") return r;
    const box = j.data && !j.stays ? await seal(keys.box, j.id, j.name, { args: j.data, ...(j.ctx.length ? { ctx: true } : {}), ...(who === undefined ? {} : { who }), ...(j.asked ? { asked: j.asked } : {}), ...(gaps.length ? { gaps } : {}) }).catch(() => "") : "", wake = this.wakeUrl(), fits = box.length <= 100_000;
    if (!j.data && !j.mine) this.warn(`${j.name} gets something that is not plain data, so after a yes it can only run in the program that asked.`);
    if (!fits) this.warn(`a call to ${j.name} is too long to keep, so after a yes it can only run in the program that asked. Give the tool an id or a link in place of the whole text.`);
    if (this.seen.has(j.name) && who === undefined) this.warn(`${j.name} can see who is signed in, and the person who says yes can't. After a yes it can only run in the program that asked. Give the tool what it needs in its arguments, or say who it is for: { who: (args, context) => ... }.`);
    return this.post<Reply>({ ...body, words: wordsOf(j.args, this.title(j.name, j.o, j.args), who), ...(box && fits ? { box } : {}), ...(wake ? { wake } : {}) });
  }

  /** `late`: an earlier run of the program asked for it. */
  private async run(id: string | null, j: Job, ctx: unknown[], by?: string, late = false): Promise<unknown> {
    const own = late && id ? id : undefined, key = {}, trail = await this.record((x) => x.call(key, j.name, asRecord(j), { ...askedIn(j), ...(id && by ? { approved_by: by, approval: id } : {}) }), own);
    const end = (ok: boolean, out: unknown) => {
      const line = this.lines ? this.lineOf(j) : null;
      const jobs: Promise<unknown>[] = [];
      const res = trail ? this.record((x) => x.result(key, out ?? null, !ok), own) : null;
      if (res) jobs.push(res.then(() => this.stamps()).finally(() => { if (own) this.late_.delete(own); }));
      if (id) jobs.push(this.digests(trail, res).catch(() => ({})).then((d) => this.post({ op: "done", id, ok, ...(line ? { line } : {}), ...d })).catch(() => undefined));
      return this.later(Promise.all(jobs));
    };
    const failed = (e: unknown) => end(false, e instanceof Error ? e.message : String(e)), good = (out: unknown) => end(true, plain([out])?.[0] ?? null);
    let out: unknown;
    try { out = await j.run([...j.args, ...ctx]); } catch (e) { await failed(e); throw e; }
    if (!streams(out)) { await good(out); return out; }
    // A stream is over when it was read to its end, or left.
    const from = out;
    return (async function* () {
      let last: unknown, over = false;
      try { for await (const x of from) { last = x; yield x; } } catch (e) { over = true; await failed(e); throw e; } finally { if (!over) await good(last); }
    })();
  }

  /** Signs the refusal too, so the record shows what the agent tried. */
  /** `tell`: the call at Cloud that these receipts belong to. */
  private async refuse(j: Job, e: NotDoneError, tell?: string, meta: Record<string, string> = {}): Promise<never> {
    this.note(j.name, e.code);
    const key = {}, line = tell && this.lines ? this.lineOf(j) : null;
    const both = this.record(async (x) => [await x.call(key, j.name, asRecord(j), { ...askedIn(j), ...meta }), await x.result(key, e.message, true)]), jobs: Promise<unknown>[] = [both.then(() => this.stamps())];
    if (tell) jobs.push(this.digests(both.then((r) => r?.[0]), both.then((r) => r?.[1])).then((d) => (line || d.receipts ? this.post({ op: "done", id: tell, ok: false, ...(line ? { line } : {}), ...d }) : undefined)).catch(() => undefined));
    await this.later(Promise.all(jobs));
    throw e;
  }

  /** What the receipts of a call will attest, so the dashboard can find them. Cloud hears how it went without them when signing takes long. */
  private async digests(asked: TrailRecord | null | Promise<TrailRecord | null | undefined>, done: Promise<TrailRecord | null | undefined> | null): Promise<{ receipts?: string[] }> {
    // The first record of a program makes the trail, so it is read after.
    const got = done && await within(Promise.all([asked, done]), 2_000), t = this.stamper_;
    if (!t || !got?.[0] || !got[1]) return {};
    const { identity } = await this.setUp();
    return { receipts: await Promise.all(got.map((r) => stampDigest(wireBytes(r!.envelope), t.blindDefault, identity.publicKey))) };
  }

  private async waitFor(id: string, j: Job, ms: number): Promise<Reply | null> {
    const take = newId(); let lost = false;
    for (const end = Date.now() + ms; ms > 0 && Date.now() < end;) {
      await sleep(Math.min(2_000, Math.max(50, end - Date.now())));
      // The same token each time: when an answer gets lost, the next one is the same.
      const r = await this.post<Reply>({ op: "look", id, take, heard: true, amount: j.amount ?? null }).catch(() => null);
      if (r && r.answer.do !== "wait" && r.answer.why !== "stopped") return r;
      lost = !r;
    }
    // The last answer never came. It may have been a yes, so it is asked again with the same token.
    if (lost) this.takes.set(id, { id, tool: j.name, box: null, token: take });
    return null;
  }

  /** While this program lives, it looks for the yes itself. It never keeps the program alive. */
  private watch(until: number): void {
    this.watchUntil = Math.max(this.watchUntil, Math.min(until, Date.now() + 86_400_000));
    if (this.watching || this.place.sleeps) return;
    this.watching = true;
    const from = Date.now();
    const next = () => {
      if (Date.now() > this.watchUntil || !(this.held.size + this.takes.size)) { this.watching = false; return; }
      const timer = setTimeout(() => void this.runApproved().then(next), Date.now() - from < 15 * 60_000 ? 4_000 : 60_000);
      (timer as { unref?: () => void }).unref?.();
    };
    next();
  }

  private async runReady(): Promise<number> {
    const { keys } = await this.setUp(), before = [...this.held.keys()];
    const { calls, waiting } = await this.post<{ calls: { id: string; tool: string; box: string | null }[]; waiting: string[] }>({ op: "ready" });
    const todo = [...calls, ...[...this.takes.values()].filter((x) => !calls.some((c) => c.id === x.id))];
    // Answered with a no, run elsewhere, or out of time.
    for (const id of before) if (!waiting.includes(id) && !todo.some((c) => c.id === id)) this.held.delete(id);
    let ran = 0;
    for (const c of todo) {
      let j = this.held.get(c.id);
      const late = !j;
      if (!j) {
        if (!c.box) { this.warn(`a person approved ${c.tool}, but only the program that asked can run it.`); continue; }
        const b = await open(keys.box, c.id, c.tool, c.box).catch(() => undefined);
        if (b === undefined) this.warn(`an approved call to ${c.tool} was not made by this agent, so it did not run.`);
        if (!b) continue;
        const now = this.tools_.get(c.tool), t = b.who === undefined ? (this.many.has(c.tool) ? undefined : now) : this.forWho.get(`${c.tool}\n${b.who}`) ?? (now && typeof now.o.who === "function" && this.whoOf(c.tool, now.o, b.args, []) === b.who ? now : undefined);
        if (!t) { this.warn(`a person approved ${c.tool}, but this program does not hold ${b.who === undefined ? "that tool" : "it for that person"}, so it did not run here.`); continue; }
        const gaps = b.gaps ?? [], args = b.args.map((x, i) => (gaps.includes(i) ? undefined : x)), amount = this.amountOf(c.tool, t.o, args);
        j = { id: c.id, name: c.tool, o: t.o, args, data: b.args, gaps, ctx: b.ctx ? [{}] : [], run: (a) => t.fn(...a), stays: false, mine: false, ...(b.who === undefined ? {} : { who: b.who }), ...(typeof b.asked === "string" ? { asked: b.asked } : {}), ...(amount === undefined ? {} : { amount }) };
      } else { const now = this.amountOf(j.name, j.o, j.args); j = { ...j, amount: now }; }
      const token = this.takes.get(c.id)?.token ?? newId(); this.takes.set(c.id, { id: c.id, tool: c.tool, box: c.box, token });
      const got = await this.post<Reply>({ op: "look", id: c.id, take: token, amount: j.amount ?? null }).catch(() => null);
      if (!got) continue; // asked again with the same token the next time
      this.takes.delete(c.id);
      if (got.answer.do !== "go") { if (got.answer.why === "changed") this.warn(`${c.tool} was approved, but its amount is another one now, so it did not run.`); continue; }
      this.held.delete(c.id); ran++;
      const done: ApprovedCall = { tool: c.tool, args: j.args, ...(got.by ? { by: got.by } : {}) };
      try {
        const out = await this.run(c.id, j, lateContext(j.ctx), got.by, late);
        if (streams(out)) { for await (const x of out) done.result = x; } else done.result = out;
      } catch (e) { done.error = e; this.warn(`${c.tool} was approved but failed: ${e instanceof Error ? e.message : String(e)}`); }
      try { await (j.o.after ?? this.o.after)?.(done); } catch (e) { this.warn(`"after" failed for ${c.tool}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    return ran;
  }

  /** On a host that freezes the program after its answer, waits a moment. Elsewhere the work goes on beside the agent. */
  private async later(p: Promise<unknown>, most = SLEEPY_WAIT_MS): Promise<void> {
    const done = p.then(() => undefined, (e) => this.report(e));
    this.pending.add(done); void done.then(() => this.pending.delete(done));
    if (!this.place.sleeps) return;
    const vercel = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined } | undefined>)[Symbol.for("@vercel/request-context")]?.get?.()?.waitUntil;
    const edge = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
    if (vercel) vercel(done); else if (typeof edge?.waitUntil === "function") edge.waitUntil(done); else await within(done, most);
  }

  private setUp(): Promise<Ready> {
    // A failure is not kept: a key that is set later is picked up.
    return this.ready_ ??= (async () => {
      const raw = this.o.key ?? this.env.VERNOT_KEY, where = this.place.hosted ? `in ${this.place.label}'s settings` : "in your .env file";
      const s = raw?.trim() ? parseSecret(raw) : this.fromSetup() ?? this.fromFile();
      if (!s) throw new Unreachable(raw?.trim() ? `${/^\W*vn_(live|test)_[^.]*$/.test(raw) ? "VERNOT_KEY holds an API key, and that is only a part of it" : "VERNOT_KEY is not a whole key"}. ${NEW_KEY}, and set the whole line it gives you ${where}.` : `VERNOT_KEY is not set here. Set it ${where}. Don't have it any more? ${NEW_KEY}.`, true);
      const name = this.o.name && !s.name ? this.o.name : s.name;
      if (!name) throw new Unreachable('This key holds no name. Give one: connect({ name: "my-agent" }).', true);
      return { name: nameOk(name, 64), apiKey: s.apiKey, identity: await createIdentity({ seed: s.seed }), keys: await sealKeys(s.seed) };
    })().catch((e) => { this.ready_ = undefined; throw e; });
  }

  /** The two values the setup command stores. */
  private fromSetup(): ReturnType<typeof parseSecret> {
    const file = this.env.VERNOT_AGENT_KEY, api = this.env.VERNOT_AGENT_API_KEY ?? this.env.VERNOT_API_KEY;
    if (!file || !api) return null;
    try {
      const f = JSON.parse(file) as { alg?: string; seed?: string }, seed = Uint8Array.from(atob(String(f.seed).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
      return f.alg === "ML-DSA-44" && seed.length === 32 ? { apiKey: api.trim(), seed } : null;
    } catch { return null; }
  }

  /** On a person's own computer, the .env file next to the program, when nothing loaded it. */
  private fromFile(): ReturnType<typeof parseSecret> {
    if (this.place.hosted) return null;
    for (const f of [".env.local", ".env"]) try { const line = keyInFile(nodeFs()!.readFileSync(f, "utf8") as string); if (line) return parseSecret(line); } catch { /* no such file here */ }
    return null;
  }

  private async post<T = { ok: true }>(body: Record<string, unknown>): Promise<T> {
    const { name, apiKey, identity } = await this.setUp(), f = this.o.fetch ?? fetch;
    const url = `${(this.o.apiUrl ?? this.env.VERNOT_API_URL ?? API).replace(/\/+$/, "")}/api/vernot/agent/calls`;
    let why = "";
    for (let i = 0; i < 2; i++) {
      if (i) await sleep(300);
      let r: Response, b: Record<string, unknown> | null;
      try {
        r = await f(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ agent: name, key: identity.keyId, place: this.place.label, ...body }), signal: AbortSignal.timeout(TIMEOUT_MS) });
        b = await r.json().catch(() => null) as Record<string, unknown> | null;
      } catch (e) { why = `VERNOT Cloud can't be reached from here (${(e as Error).message}).`; continue; }
      if (r.ok && b) { if (typeof b.lines === "boolean") this.lines = b.lines; return b as T; }
      why = typeof b?.message === "string" ? b.message : `VERNOT Cloud answered ${r.status}.`;
      if (r.status === 401 || r.status === 403) throw new Unreachable(`${/[.!?]$/.test(why) ? why : `${why}.`} Check VERNOT_KEY.`, true, true);
      if (r.status < 500 && r.status !== 429) break;
    }
    throw new Unreachable(why);
  }

  /** Signs into this program's record. A receipt that fails never stops the agent: the rules already said yes. */
  private async record<T>(step: (t: Trail) => Promise<T>, own?: string): Promise<T | null> {
    if (this.o.receipts === false) return null;
    try {
      const { apiKey, identity, name } = await this.setUp(), had = own ? this.late_.get(own) : undefined;
      this.stamper_ ??= this.newStamper(apiKey, identity, name);
      if (own) { const t = had ?? this.newTrail(identity, name, own); this.late_.set(own, t); return await step(t); }
      if (this.trail_ && this.trail_.records.length > TRAIL_MAX) { const old = this.trail_; this.trail_ = undefined; void old.seal().then(() => old.flush()).catch(() => undefined); }
      return await step(this.trail_ ??= this.newTrail(identity, name));
    } catch (e) { if (!(e instanceof Unreachable)) this.warn(`a call was not recorded (${(e as Error).message}).`); return null; }
  }

  private newTrail(identity: VernotIdentity, name: string, own?: string): Trail {
    const save = this.o.save ?? this.toDisk(name, own);
    return new Trail(makeVernot({ identity, peers: [] }), {
      // Stop was already checked with the rules.
      stamper: this.stamper_!, stopCheck: false, ...(this.o.redactable ? { redactable: true } : {}), ...(own ? { trailId: lateTrailId(own) } : {}), ...(save ? { onRecord: async (r: TrailRecord) => { try { await save(r); } catch (e) { this.warn(`a signed record could not be saved (${(e as Error).message}).`); } } } : {}),
      // Beside the files it writes itself, so the report finds a receipt that came after an outage.
      ...(save && save !== this.o.save ? { onLateReceipt: lateKeeper("trails/_") } : {}),
      summary: (s) => {
        const t = this.lines && s.name ? this.tools_.get(s.name) : undefined;
        if (!t) return null;
        const a = s.arguments as { positional?: unknown[] } | undefined, args = Array.isArray(a?.positional) ? a.positional : [a], line = this.lineOf({ name: s.name!, o: t.o, args, amount: this.amountOf(s.name!, t.o, args) });
        return `${s.kind === "tool_call" ? "Asked for" : s.isError ? endOf(String(s.output)) : "Done"}: ${line}`;
      },
    });
  }
  private newStamper(apiKey: string, identity: VernotIdentity, name: string): Stamper {
    const stamper = new Stamper({ apiUrl: this.o.apiUrl ?? this.env.VERNOT_API_URL ?? API, apiKey, signerPublicKey: identity.publicKey, mode: "background", store: this.unsent(apiKey, name) ?? memoryStampStore(), ...(this.o.fetch ? { fetch: this.o.fetch } : {}), onError: (_: unknown, reason: string) => this.warn(`a receipt was refused (${reason}).`) });
    // The rules hold every call here, Stop included, though the trail does not ask again.
    const note = stamper.noteCall.bind(stamper);
    stamper.noteCall = () => note(true);
    return stamper;
  }

  private folder_?: any;
  /** Node's file functions when this machine keeps its files and the trails folder can be made. Git leaves the folder out. */
  private folder(): any {
    if (this.place.hosted || this.o.save) return undefined;
    if (this.folder_) return this.folder_;
    try {
      const fs = nodeFs(); if (!fs) return undefined;
      if (fs.mkdirSync("trails", { recursive: true })) fs.writeFileSync("trails/.gitignore", "*\n");
      return this.folder_ = fs;
    } catch { return undefined; }
  }
  /** Where receipts wait until they are sent, for one agent in Live or in Test. */
  private unsent(apiKey: string, name: string): ReturnType<typeof fileStampStore> | undefined {
    if (!this.folder()) return undefined;
    try { return fileStampStore(`trails/unsent/${/^vn_test_/.test(apiKey) ? "test" : "live"}-${safe(name)}`); } catch { return undefined; }
  }
  /** Without a key nothing can be signed. What was tried is noted, so there is no silent gap. */
  private unsigned(j: Job, ran: boolean): void {
    if (this.o.receipts === false) return;
    try {
      const fs = this.folder(); if (!fs) return;
      fs.appendFileSync(NO_KEY_FILE, JSON.stringify({ at: new Date().toISOString(), tool: j.name, ran, ...(this.o.redactable ? {} : { arguments: asRecord(j) }), ...askedIn(j), note: "Not signed: this program had no working key." }) + "\n", { mode: 0o600 });
      this.warn(`without a key nothing can be signed. What the agent tried is noted in ${NO_KEY_FILE}.`);
    } catch { /* a disk that keeps nothing */ }
  }

  /** The trails folder, on a machine that keeps its files. */
  private toDisk(name: string, own?: string): ((r: TrailRecord) => void) | undefined {
    try {
      const fs = this.folder(); if (!fs) return undefined;
      const file = `trails/${safe(name)}-${new Date().toISOString().slice(0, 10)}-${own ? "approved-" : ""}${newId().slice(0, 6).replace(/[^\w]/g, "0")}.jsonl`;
      return (r) => fs.appendFileSync(file, JSON.stringify(r) + "\n");
    } catch { return undefined; }
  }

  private wakeUrl(): string | null {
    const w = this.o.wake;
    if (!w) return null;
    const at = /^https:\/\//.test(w) ? w : this.place.url && w.startsWith("/") ? this.place.url + w : null;
    if (!at && this.place.sleeps) this.warn(`${this.place.label} doesn't say its own address, so nothing can wake this program after a yes. Give the whole one: connect({ wake: "https://your-app.com/api/vernot" }).`);
    return at;
  }
  private list() {
    if (this.tools_.size > 60) this.warn("only the first 60 tools are listed in the dashboard. Others show up once they are used.");
    return [...this.tools_].slice(0, 60).map(([name, t]) => ({ name, amount: t.o.amount !== undefined, ...unitOf(t.o), ...(labelOf(t.o) ? { per: labelOf(t.o) } : {}), ...(t.o.reads ? { reads: true } : {}), ...((this.many.has(name) || this.seen.has(name)) && t.o.who === undefined && !this.place.dev ? { many: true } : {}) }));
  }
  private amountOf(name: string, o: ToolOptions<any[]>, args: unknown[]): number | undefined {
    const a = o.amount;
    if (a === undefined) return undefined;
    try {
      const first = args[0] as Record<string, unknown> | undefined;
      if (typeof a !== "function" && !(first && typeof first === "object" && a in first)) { this.warn(`${name} has no argument called "${a}", so its amount can't be read.`); return undefined; }
      return readAmount(typeof a === "function" ? a(...args) : first?.[a]);
    } catch (e) { this.warn(`the amount of ${name} can't be read (${e instanceof Error ? e.message : String(e)}).`); return undefined; }
  }
  private perFor(name: string, o: ToolOptions<any[]>, args: unknown[]): string | undefined {
    const p = perOf(o.per);
    if (!p) return undefined;
    try { const first = args[0] as Record<string, unknown> | undefined, v = readPer(typeof p[1] === "function" ? p[1](...args) : first?.[String(p[1])]); if (v !== undefined) return v; } catch { /* said below */ }
    this.warn(`"per" of ${name} gave no name or number, so this call counts with the others that name none.`);
    return undefined;
  }
  private title(name: string, o: ToolOptions<any[]>, args: unknown[]): string | null { try { return o.says ? cleanSummary(o.says(...args)) : null; } catch (e) { this.warn(`"says" of ${name} failed (${e instanceof Error ? e.message : String(e)}).`); return null; } }
  private lineOf(j: Pick<Job, "name" | "o" | "args" | "amount">): string | null { return this.title(j.name, j.o, j.args) ?? cleanSummary([j.name, ...(j.amount === undefined ? [] : [j.amount, unitOf(j.o).unit])].filter((x) => x !== undefined).join(" ")); }

  /** Each problem once, in the program's own log. Never the key. */
  /** One line in the program's own log for a call that did not run, at most once a minute for the same one. Nothing of the call itself. */
  private note(tool: string, code: NotDoneCode): void {
    const text = `${tool} ${NOTES[code]}`, now = Date.now();
    if (now - (this.noted.get(text) ?? 0) < 60_000) return;
    if (this.noted.size > 200) this.noted.clear();
    this.noted.set(text, now); console.error(`VERNOT: ${text}`);
  }
  private warn(text: string): void { if (this.said.has(text) || this.said.size > 50) return; this.said.add(text); console.error(`VERNOT: ${text}`); }
  private report(e: unknown): void { this.warn(e instanceof Unreachable ? e.problem + (e.setup ? " Until then, tools that act do not run." : "") : `something went wrong (${e instanceof Error ? e.message : String(e)}).`); }
}

/** Connects this program's agent to VERNOT Cloud. Never throws: a missing key is said when a tool is used, and by `check()`. */
export function connect(o: ConnectOptions = {}): Connection { return new Connection(o); }
