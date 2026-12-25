/**
 * What VERNOT Cloud last said about Stop, for each Stamper and signing key. Every stamp answers it: a stopped agent's
 * receipt is refused with `agent_stopped`, and one that lands says the agent may work. Jobs that share a Stamper share this.
 */
import type { Stamper, StampOutcome } from "./stampQueue";

/** The longest a tool call waits for Cloud to say whether the agent was stopped. */
export const STOP_WAIT_MS = 2_000;
/** After Cloud was too slow or down, calls go on without waiting for this long. */
export const STOP_SKIP_MS = 30_000;

export class StopState {
  stopped = false;
  /** Number of the newest stamp that said so, because answers can arrive out of order. */
  private heard = 0;
  private sent = 0;
  private skipUntil = 0;

  next(): number { return ++this.sent; }

  /** `ms`: how long the answer took. A late one says nothing good about the next, so calls still go on without waiting. */
  heardFrom(n: number, out: StampOutcome, ms: number): void {
    const says = out.status === "stamped" ? false : out.status === "rejected" && out.reason === "agent_stopped" ? true : null;
    if (says === null || n < this.heard) return;
    this.heard = n;
    this.stopped = says;
    if (ms < STOP_WAIT_MS) this.skipUntil = 0;
  }

  /** Waits for one stamp's answer, but never long: an agent nobody stopped keeps working while Cloud is slow or down. */
  async wait(answer: Promise<unknown> | undefined): Promise<boolean> {
    // When it is known to be stopped, always ask: this may be the first call after Start.
    if (answer && (this.stopped || Date.now() >= this.skipUntil)) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const slow = new Promise<"slow">((r) => { timer = setTimeout(() => r("slow"), STOP_WAIT_MS); });
      const first = await Promise.race([answer.then(() => {}, () => {}), slow]);
      clearTimeout(timer);
      if (first === "slow") this.skipUntil = Date.now() + STOP_SKIP_MS;
    }
    return this.stopped;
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
