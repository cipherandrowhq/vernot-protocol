/**
 * Stamping for short-lived containers (serverless functions, CI jobs, ephemeral sandboxes, zero-data-retention
 * runtimes). A background Stamper that sends blind requests (spec 10.4.1: only the signature and a digest leave
 * the process, never the message) and flushes what is still queued when the process is told to stop.
 *
 *   const { stamper } = ephemeralStamper({ apiUrl: "https://api.vernot.dev", apiKey, signerPublicKey: id.publicKey });
 *   await stamper.stamp(envelope);   // queues at once, no network wait
 *   // SIGTERM or a normal exit flushes the queue (up to timeoutMs) before the process ends
 *
 * Where there is no process to signal (a runtime that freezes after the handler returns), call
 * `await dispose()` as the last thing the handler does. Nothing here keeps a disk or sees message text:
 * the queue is in memory, so a container killed without warning (SIGKILL, power loss) loses what was not
 * yet sent. The signed messages themselves are not lost; stamp them again later, a retry is billed once.
 */
import { Stamper, memoryStampStore, type StamperConfig } from "./stampQueue";

/** The part of Node's `process` this uses; injectable for tests and for runtimes that differ. */
export interface ProcLike {
  pid?: number;
  once(event: string, fn: (...a: unknown[]) => void): unknown;
  removeListener(event: string, fn: (...a: unknown[]) => void): unknown;
  listenerCount?(event: string): number;
  kill?(pid: number, signal: string): unknown;
}

export interface EphemeralOptions {
  /** Longest wait for the queue to empty at shutdown. Default 8 s (most platforms give 10 s after SIGTERM). */
  timeoutMs?: number;
  /** Signals that trigger the flush. Default SIGTERM and SIGINT. */
  signals?: string[];
  /** Flush on a normal end of the event loop too (`beforeExit`). Default true. */
  onBeforeExit?: boolean;
  /** Called with the number of stamps still unsent when the flush gives up. */
  onUnsent?: (left: number) => void;
  /** For tests. Default: the global `process`, if there is one. */
  proc?: ProcLike | null;
}

export interface Ephemeral {
  stamper: Stamper;
  /** Flushes the queue now (up to timeoutMs), removes the hooks and returns how many stamps are left unsent. Safe to call twice. */
  dispose(): Promise<number>;
}

export function ephemeralStamper(cfg: Omit<StamperConfig, "mode" | "store">, opts: EphemeralOptions = {}): Ephemeral {
  const stamper = new Stamper({ blind: true, ...cfg, mode: "background", store: memoryStampStore() });
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const proc = opts.proc === undefined ? (globalThis as { process?: ProcLike }).process ?? null : opts.proc;
  const signals = opts.signals ?? ["SIGTERM", "SIGINT"];
  let done: Promise<number> | null = null;
  const handlers: Array<[string, (...a: unknown[]) => void]> = [];

  const dispose = (): Promise<number> => {
    for (const [ev, fn] of handlers.splice(0)) proc?.removeListener(ev, fn);
    done ??= stamper.close({ timeoutMs }).then((left) => { if (left > 0) opts.onUnsent?.(left); return left; });
    return done;
  };

  if (proc) {
    for (const sig of signals) {
      const fn = (): void => {
        const flushed = dispose(); // removes our own listeners first
        const others = proc.listenerCount?.(sig) ?? 0; // anyone else listening handles the exit
        void flushed.finally(() => { if (others === 0 && proc.kill && proc.pid !== undefined) proc.kill(proc.pid, sig); });
      };
      proc.once(sig, fn);
      handlers.push([sig, fn]);
    }
    if (opts.onBeforeExit !== false) {
      const fn = (): void => { void dispose(); };
      proc.once("beforeExit", fn);
      handlers.push(["beforeExit", fn]);
    }
  }
  return { stamper, dispose };
}
