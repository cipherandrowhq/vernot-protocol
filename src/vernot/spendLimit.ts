// SPDX-License-Identifier: Apache-2.0
/**
 * A spending limit for one agent on one machine. A call over the limit is refused before the tool runs.
 *
 *   const limit = spendLimit({ name: "refund-agent", tools: { refund_order: "amount" }, perCall: 100, perDay: 500 });
 *   const refund = limit.tool("refund_order", refundOrder);     // checks, then runs your function
 *   const trail = new Trail(v, { limit });                      // or: every wrapper that takes a trail checks it
 *
 * Use one of the two for a tool, or it is counted twice. `tools` names the argument that holds the amount. Days and
 * months are UTC. What was spent is kept in ~/.vernot/spend (or $VERNOT_HOME/spend), one readable line per call, so a
 * restart does not reset it; the Python SpendLimit reads and writes the same file. An amount is counted before the
 * tool runs and stays counted if the tool fails, because the money may have gone out.
 *
 * This runs inside the agent's own process: it stops a model that asks for too much, not an agent that can edit its
 * own code or files.
 */
import { ToolRefusedError } from "./toolRefused";
import type * as Fs from "node:fs";
import type * as Os from "node:os";
import type * as Path from "node:path";

/** Where a tool's amount is: an argument name, a dotted path ("order.total"), or a function of the arguments. */
export type SpendAmount = string | ((args: any) => unknown);
export type SpendReason = "over_call" | "over_day" | "over_month" | "amount_unreadable" | "state_unreadable";

export interface SpendLimitOptions {
  /** The tools that spend, and where each one's amount is. Other tools are not limited. */
  tools: Record<string, SpendAmount>;
  /** Most for one call. */
  perCall?: number;
  /** Most in one UTC day. */
  perDay?: number;
  /** Most in one UTC month. */
  perMonth?: number;
  /** Names the running total. Needed for perDay and perMonth. Agents that use the same name share one total. */
  name?: string;
  /** Keep the total in this process only, not in a file: it starts again at 0 on every restart. */
  memory?: boolean;
  now?: () => number;
  /** Told once per tool that looks like it spends but is not in `tools`, and when a refusal could not be recorded. Default: console.warn. */
  onWarn?: (message: string) => void;
}

export interface SpendStatus { spent: number; limit: number; left: number }

export class SpendLimitError extends ToolRefusedError {
  constructor(readonly reason: SpendReason, readonly tool: string, detail: string) {
    super("spend_limit", detail);
    this.name = "SpendLimitError";
  }
}

const OPTIONS = ["tools", "perCall", "perDay", "perMonth", "name", "memory", "now", "onWarn"];
const NAME = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const NUMBER = /^[0-9]+(\.[0-9]+)?$/;
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MONEY = /^(amount|price|total|cost)$/i;
const MAX = 1e9;

/** Counted in millionths, as whole numbers, so 0.1 three times is exactly 0.3. */
const micros = (x: number) => (x > 0 ? Math.max(1, Math.floor(x * 1e6 + 0.5)) : 0);
const own = (o: unknown, k: string) => (o !== null && typeof o === "object" && Object.hasOwn(o, k) ? (o as Record<string, unknown>)[k] : undefined);

function amountOf(x: unknown): number | undefined {
  const n = typeof x === "number" ? x : typeof x === "string" && NUMBER.test(x) ? Number(x) : NaN;
  return n >= 0 && n <= MAX ? micros(n) : undefined;
}

/** Cloudflare Workers have node:fs, but what they write is gone after each request, so a total there would never add up. */
const onWorkers = () => (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent === "Cloudflare-Workers";

function files(): { fs: typeof Fs; dir: string; join: (...p: string[]) => string } {
  const get = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule;
  if (!get || onWorkers()) throw new TypeError("spendLimit: perDay and perMonth need Node.js 20.16 or later to keep the total; pass memory: true to count in this process only");
  const os = get("node:os") as typeof Os, path = get("node:path") as typeof Path;
  return { fs: get("node:fs") as typeof Fs, dir: path.join(process.env.VERNOT_HOME || path.join(os.homedir(), ".vernot"), "spend"), join: path.join };
}

interface Entry { id: string; at: string; amount: number }

export class SpendLimit {
  private readonly tools: Map<string, SpendAmount>;
  private readonly caps: { call?: number; day?: number; month?: number };
  private readonly now: () => number;
  private readonly mem = new Map<string, string>();
  private readonly warned = new Set<string>();

  constructor(private readonly o: SpendLimitOptions) {
    for (const k of Object.keys(o)) if (!OPTIONS.includes(k)) throw new TypeError(`spendLimit: unknown option ${k}`);
    this.tools = new Map(Object.entries(o.tools ?? {}));
    if (!this.tools.size) throw new TypeError('spendLimit: name the tools that spend, for example tools: { refund_order: "amount" }');
    for (const [t, a] of this.tools) if (typeof a !== "function" && (typeof a !== "string" || !a)) throw new TypeError(`spendLimit: tools.${t} must be an argument name or a function`);
    const cap = (k: "perCall" | "perDay" | "perMonth") => {
      const v = o[k];
      if (v === undefined) return undefined;
      if (typeof v !== "number" || !(v >= 0 && v <= MAX)) throw new TypeError(`spendLimit: ${k} must be a number from 0 to ${MAX}`);
      return micros(v);
    };
    this.caps = { call: cap("perCall"), day: cap("perDay"), month: cap("perMonth") };
    if (this.caps.call === undefined && !this.keepsTotal) throw new TypeError("spendLimit: set perCall, perDay or perMonth");
    if (o.name !== undefined && !NAME.test(o.name)) throw new TypeError("spendLimit: name takes lowercase letters, digits, - _ and ., up to 64");
    if (this.keepsTotal && !o.name) throw new TypeError("spendLimit: perDay and perMonth need a name for the running total, for example the agent's name");
    if (this.keepsTotal && !o.memory) files();
    this.now = o.now ?? Date.now;
  }

  private get keepsTotal(): boolean { return this.caps.day !== undefined || this.caps.month !== undefined; }

  /** The name in `tools` that limits this tool, if any. An MCP tool, mcp__shop__buy, is also found as buy. */
  covers(tool: string): string | undefined {
    if (this.tools.has(tool)) return tool;
    if (!tool.startsWith("mcp__")) return undefined;
    return [...this.tools.keys()].filter((t) => tool.endsWith(`__${t}`)).sort((a, b) => b.length - a.length)[0];
  }

  /**
   * Counts the call and returns, or throws SpendLimitError. A tool that is not in `tools` passes. Returns a function
   * that takes the amount back: call it only when you know the tool never ran.
   */
  check(tool: string, args: unknown): () => void {
    const where = this.tools.get(this.covers(tool) ?? "");
    if (where === undefined) { this.warn(tool, args); return () => {}; }
    let raw: unknown;
    try { raw = typeof where === "function" ? where(args) : where.split(".").reduce(own, args); } catch { raw = undefined; }
    const amount = amountOf(raw);
    if (amount === undefined) {
      throw new SpendLimitError("amount_unreadable", tool, `${tool} has no plain number from 0 to ${MAX} ${typeof where === "string" ? `in "${where}"` : "for its amount"}, so its limit cannot be checked.`);
    }
    const over = (reason: SpendReason, cap: number, spent: number, period: string) => new SpendLimitError(reason, tool, spent < 0
      ? `${tool} for ${amount / 1e6} is over the limit of ${cap / 1e6} for one call.`
      : `${tool} for ${amount / 1e6} is over the limit of ${cap / 1e6} a ${period} (UTC): ${spent / 1e6} is already counted.`);
    if (this.caps.call !== undefined && amount > this.caps.call) throw over("over_call", this.caps.call, -1, "");
    if (!this.keepsTotal) return () => {};

    const at = new Date(this.now()).toISOString(), id = crypto.randomUUID();
    const room = (before?: string) => {
      const { day, month } = this.spent(tool, at, before);
      if (this.caps.day !== undefined && day + amount > this.caps.day) throw over("over_day", this.caps.day, day, "day");
      if (this.caps.month !== undefined && month + amount > this.caps.month) throw over("over_month", this.caps.month, month, "month");
    };
    room();
    this.append(tool, at, { id, at, tool, amount: amount / 1e6 });
    const undo = () => this.append(tool, at, { undo: id });
    // Another process may have added a line since: only what stands before ours counts against us.
    try { room(id); } catch (e) { undo(); throw e; }
    let undone = false;
    return () => { if (!undone) { undone = true; undo(); } };
  }

  /** Your function with the check in front. The function's first argument is the tool's arguments object. */
  tool<A extends unknown[], R>(name: string, fn: (...args: A) => R): (...args: A) => Promise<Awaited<R>> {
    if (!this.tools.has(name)) throw new TypeError(`spendLimit: ${name} is not in tools`);
    return async (...args: A): Promise<Awaited<R>> => {
      this.check(name, args[0]);
      return await fn(...args);
    };
  }

  /** What is counted so far today and this month (UTC), for the limits you set. */
  status(): { day?: SpendStatus; month?: SpendStatus } {
    if (!this.keepsTotal) return {};
    const s = this.spent("status", new Date(this.now()).toISOString());
    const one = (spent: number, cap: number): SpendStatus => ({ spent: spent / 1e6, limit: cap / 1e6, left: Math.max(0, cap - spent) / 1e6 });
    return {
      ...(this.caps.day !== undefined ? { day: one(s.day, this.caps.day) } : {}),
      ...(this.caps.month !== undefined ? { month: one(s.month, this.caps.month) } : {}),
    };
  }

  /** Counted amounts in the day and month of `at`; with `before`, only lines that stand before that entry. */
  private spent(tool: string, at: string, before?: string): { day: number; month: number } {
    const file = `${this.o.name}-${at.slice(0, 7)}.jsonl`;
    const bad = (why: string) => new SpendLimitError("state_unreadable", tool, `The running total in ${this.where(file)} cannot be used (${why}). Fix that file, or delete it to start from 0.`);
    let text: string;
    try { text = this.read(file); } catch (e) { throw bad((e as Error).message); }
    const entries: Entry[] = [], undone = new Set<string>();
    let found = before === undefined;
    // Up to the last line break: what follows it is still being written by another process.
    for (const line of text.slice(0, text.lastIndexOf("\n") + 1).split("\n")) {
      if (!line.trim()) continue;
      let l: unknown;
      try { l = JSON.parse(line); } catch {
        // Cut short while it was written: that call was refused, so it spent nothing.
        if (line.startsWith("{") && !line.trimEnd().endsWith("}")) continue;
        throw bad("a line is damaged");
      }
      const undo = own(l, "undo"), id = own(l, "id"), when = own(l, "at"), raw = own(l, "amount");
      if (typeof undo === "string") { undone.add(undo); continue; }
      const amount = typeof raw === "number" ? amountOf(raw) : undefined;
      if (typeof id !== "string" || typeof when !== "string" || !AT.test(when) || amount === undefined) throw bad("a line is damaged");
      if (id === before) found = true;
      else if (before === undefined || !found) entries.push({ id, at: when, amount });
    }
    if (!found) throw bad("this call could not be saved");
    let day = 0, month = 0;
    for (const e of entries) {
      if (undone.has(e.id)) continue;
      month += e.amount;
      if (e.at.slice(0, 10) === at.slice(0, 10)) day += e.amount;
    }
    return { day, month };
  }

  private where(file: string): string {
    if (this.o.memory) return "memory";
    const { dir, join } = files();
    return join(dir, file);
  }

  private read(file: string): string {
    if (this.o.memory) return this.mem.get(file) ?? "";
    try { return files().fs.readFileSync(this.where(file), "utf8"); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw e;
    }
  }

  private append(tool: string, at: string, line: object): void {
    const file = `${this.o.name}-${at.slice(0, 7)}.jsonl`, text = `${JSON.stringify(line)}\n`;
    if (this.o.memory) { this.mem.set(file, (this.mem.get(file) ?? "") + text); return; }
    try {
      const { fs, dir } = files();
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const fd = fs.openSync(this.where(file), "a+", 0o600);
      try {
        const { size } = fs.fstatSync(fd), last = new Uint8Array(1);
        if (size) fs.readSync(fd, last, 0, 1, size - 1);
        // A line cut short may stand there: do not join it.
        fs.appendFileSync(fd, size && last[0] !== 10 ? `\n${text}` : text);
      } finally { fs.closeSync(fd); }
    } catch (e) {
      throw new SpendLimitError("state_unreadable", tool, `The running total in ${this.where(file)} cannot be written (${(e as Error).message}).`);
    }
  }

  /** @internal Trail reports here too, so an app that never sets a limit bundles no console call (n8n refuses one). */
  tell(message: string): void { (this.o.onWarn ?? console.warn)(message); }

  private warn(tool: string, args: unknown): void {
    if (this.warned.has(tool) || !args || typeof args !== "object") return;
    const field = Object.keys(args).find((k) => MONEY.test(k));
    if (!field) return;
    this.warned.add(tool);
    this.tell(`VERNOT spending limit: ${tool} has "${field}" but no limit. If it spends, add it to tools.`);
  }
}

export function spendLimit(o: SpendLimitOptions): SpendLimit { return new SpendLimit(o); }
