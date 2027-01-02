/** Limits on what the gateway reads back from a peer or an internal service. */

export const MAX_ANSWER_BYTES = 16 << 20;
/** Over the 6 minutes a local tool may take to start and answer, and the 5 of Node's fetch, so their own error comes first. */
export const ANSWER_TIMEOUT_MS = 390_000;

const WHY = {
  answer_too_large: "the answer was too large",
  answer_timed_out: "the answer took too long",
  redirect_refused: "the answer was a redirect to another address",
  redirect_failed: "the answer was a redirect to an address that could not be reached",
} as const;

/** An answer the gateway does not take. The call was sent, so it may have run, whatever a redirect says: nobody signed it. */
export class AnswerRefused extends Error {
  /** `route`: as in out/payments. */
  constructor(readonly code: keyof typeof WHY, route?: string) {
    super(WHY[code] + (route && code === "redirect_refused" ? `. Set the url of route ${route} to the final address` : ""));
    // What a caller looks for to tell a dead connection.
    if (code === "answer_timed_out") this.name = "TimeoutError";
  }
}

export interface AnswerLimits {
  maxBytes: number;
  timeoutMs: number;
}

/**
 * A fetch whose answer is cut off past a size or a time. An ordinary answer has `timeoutMs` in all; an event stream
 * has it to begin, and again between pieces, because a long job sends events while it works.
 */
export function limitAnswers(inner: typeof fetch, o: AnswerLimits): typeof fetch {
  return async (input, init) => {
    const stop = new AbortController();
    /** `p`, or a timeout error at `at`. */
    const by = async <T>(p: Promise<T>, at: number): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([p, new Promise<never>((_, no) => {
          timer = setTimeout(() => { const e = new AnswerRefused("answer_timed_out"); no(e); stop.abort(e); }, Math.max(0, at - Date.now()));
        })]);
      } finally { clearTimeout(timer); }
    };
    const end = Date.now() + o.timeoutMs;
    const signal = init?.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal;
    const res = await by(inner(input, { ...init, signal }), end);
    if (!res.body) return res;
    const events = (res.headers.get("content-type") ?? "").includes("text/event-stream");
    // Taken on the first read, so Node can still close the connection of an answer that nobody reads.
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let total = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(ctrl) {
        try {
          reader ??= res.body!.getReader();
          const { value, done } = await by(reader.read(), events ? Date.now() + o.timeoutMs : end);
          if (done) { ctrl.close(); return; }
          if ((total += value.length) > o.maxBytes) throw new AnswerRefused("answer_too_large");
          ctrl.enqueue(value);
        } catch (e) {
          ctrl.error(e);
          void reader?.cancel().catch(() => {});
        }
      },
      cancel: (why) => (reader ?? res.body!).cancel(why),
    }, { highWaterMark: 0 });
    // No statusText: Node refuses to copy one that is not plain ASCII, as it does a status over 599.
    return new Response(body, { status: res.status > 599 ? 502 : res.status, headers: res.headers });
  };
}
