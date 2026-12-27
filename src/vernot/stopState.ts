/**
 * What VERNOT Cloud last said about Stop, for each Stamper and signing key. Each tool call asks Cloud, which answers at once
 * (Stamper.agentStopped). A Cloud that does not know the question says it with the receipts: a stopped agent's is refused with
 * `agent_stopped`, and one that lands says the agent may work. Jobs that share a Stamper share this.
 */
import type { Stamper, StampOutcome } from "./stampQueue";

/** The longest a tool call waits for Cloud to say whether the agent was stopped. */
export const STOP_WAIT_MS = 2_000;
/** After Cloud was too slow or down, calls go on without waiting for this long. */
export const STOP_SKIP_MS = 30_000;
/** The longest a call waits when it may only run once Cloud said that the agent may work (`blockIfUnsure`). */
export const SURE_WAIT_MS = 6_000;
/** Receipts go by a copy of the account that can be this old. The question reads the newest one. */
const COPY_AGE_MS = 60_000;

/** What Cloud says to the question. `"unknown"`: this Cloud does not know the question. Null: no answer. */
export type StopAnswer = boolean | "unknown" | null;

const TOO_LATE = Symbol("too late");
async function within<T>(p: Promise<T>, ms: number): Promise<T | typeof TOO_LATE> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof TOO_LATE>((r) => { timer = setTimeout(() => r(TOO_LATE), Math.max(0, ms)); });
  try { return await Promise.race([p, late]); } finally { clearTimeout(timer); }
}

export class StopState {
  stopped = false;
  /** Number of the newest stamp that said so, because answers can arrive out of order. */
  private heard = 0;
  private sent = 0;
  /** Until when calls don't wait for a receipt, and for an answer. */
  private skipUntil = 0;
  private askSkipUntil = 0;
  /** The same for questions, and when Cloud last answered one with "stopped". */
  private answered = 0;
  private asked = 0;
  private toldStoppedAt = -Infinity;
  private open?: { at: number; says: Promise<StopAnswer> };

  next(): number { return ++this.sent; }

  /** `ms`: how long the answer took. A late one says nothing good about the next, so calls still go on without waiting. */
  heardFrom(n: number, out: StampOutcome, ms: number): void {
    const says = out.status === "stamped" ? false : out.status === "rejected" && out.reason === "agent_stopped" ? true : null;
    if (says === null || n < this.heard) return;
    // A receipt made from an old copy is no sign that someone pressed Start.
    if (!says && this.stopped && Date.now() - this.toldStoppedAt < COPY_AGE_MS) return;
    this.heard = n;
    this.stopped = says;
    if (ms < STOP_WAIT_MS) this.skipUntil = 0;
  }

  /**
   * Asks Cloud whether the agent was stopped. Each call asks for itself: an answer to an older question can be from before
   * someone pressed Stop. While Cloud is slow and calls don't wait, they share one.
   */
  ask(question: () => Promise<StopAnswer> | StopAnswer, sure = false): Promise<StopAnswer> {
    const at = Date.now();
    if (!sure && this.open && at < this.askSkipUntil && at - this.open.at < STOP_WAIT_MS) return this.open.says;
    const n = ++this.asked;
    const says = (async (): Promise<StopAnswer> => {
      let a: StopAnswer = null;
      try { a = await question(); } catch { /* no answer */ }
      if (typeof a !== "boolean") return a;
      if (Date.now() - at < STOP_WAIT_MS) this.askSkipUntil = 0;
      if (n < this.answered) return this.toldStoppedAt !== -Infinity; // a newer question was answered first
      this.answered = n;
      this.heard = this.sent; // newer than every stamp sent so far
      this.stopped = a;
      this.toldStoppedAt = a ? Date.now() : -Infinity;
      return a;
    })();
    this.open = { at, says };
    return says;
  }

  /**
   * Waits to hear whether the agent was stopped, but never long: an agent nobody stopped keeps working while Cloud is slow or down.
   * `asked` is the question. Without an answer the call's own `stamp` decides. `sure`: the call may not run without an answer, so
   * it always waits, and longer. False: Cloud said that the agent may work.
   */
  async wait(stamp: Promise<unknown> | undefined, sure = false, asked?: Promise<StopAnswer>): Promise<StopAnswer> {
    const end = Date.now() + (sure ? SURE_WAIT_MS : STOP_WAIT_MS);
    // When it is known to be stopped, always wait: this may be the first call after Start.
    const waits = (skip: number) => sure || this.stopped || Date.now() >= skip;
    let says: StopAnswer = asked ? null : "unknown";
    if (asked && waits(this.askSkipUntil)) {
      const a = await within(asked, end - Date.now());
      if (a === TOO_LATE) this.askSkipUntil = Date.now() + STOP_SKIP_MS;
      else if (typeof a === "boolean") return a;
      else says = a;
    }
    if (stamp && waits(this.skipUntil) && (await within(stamp.then(() => {}, () => {}), end - Date.now())) === TOO_LATE) this.skipUntil = Date.now() + STOP_SKIP_MS;
    return this.stopped || says;
  }
}

const states = new WeakMap<Stamper, Map<string, StopState>>();
export function stopState(stamper: Stamper, keyId: string): StopState {
  let byKey = states.get(stamper);
  if (!byKey) states.set(stamper, byKey = new Map());
  let s = byKey.get(keyId);
  if (!s) byKey.set(keyId, s = new StopState());
  return s;
}
