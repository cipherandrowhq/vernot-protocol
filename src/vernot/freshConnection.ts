/**
 * A new connection after a call that got no answer. Node 26 and Deno send every call to one host down a single HTTP/2
 * connection, and a call that times out leaves that connection open. If it has gone silent (a network change, a NAT that
 * forgot it, a dead route), every retry waits on it too: about 2 minutes on Node 26, longer on Deno.
 *
 * Calls start on the runtime's own connections. After a timeout they move to new ones, so a retry never waits on the old.
 * A caller's own fetch is left alone, unless it is marked with passesInit().
 */
interface Line { /** Added to the call's init. */ init: object; /** Something came back on it. */ worked: boolean; /** Calls that failed at once before that. */ fails?: number; close?: () => void }
type Undici = { close(): Promise<void>; destroy(): Promise<void>; dispatch?: unknown };
type Runtime = { process?: { versions?: { undici?: string }; env?: Record<string, string | undefined>; execArgv?: string[] } } & { Deno?: { createHttpClient?: (o: object) => { close(): void }; unrefTimer?: (id: number) => void } } & Record<symbol, (Undici & { constructor: new (inner?: Undici) => Undici }) | undefined>;

/** The old connection's other calls get this long to finish, or as long as the longest of them may take. */
const LINGER_MS = 60_000;
const later = (g: Runtime, ms: number, fn: () => void): void => {
  const t = setTimeout(fn, ms) as unknown;
  if (typeof t === "number") g.Deno?.unrefTimer?.(t); else (t as { unref?: () => void }).unref?.();
};

/** What a Node connection pool was set up with, as text. Throws on what has no text, so such a pool is taken for the app's own. */
const settings = (pool: object, depth = 0): string => JSON.stringify(Object.getOwnPropertySymbols(pool)
  .filter((s) => /option|factory|proxy|tls/i.test(s.description ?? ""))
  .map((s) => { const v = (pool as Record<symbol, unknown>)[s]; return [s.description, v && typeof v === "object" && "dispatch" in v ? (depth < 3 ? settings(v, depth + 1) : "") : v]; }),
(_k, v: unknown) => (typeof v === "function" ? String(v) : v === Infinity ? "Infinity" : v));

/** Connections of our own, or null where the runtime offers none (browsers, Workers, Bun: a timed out call closes its connection there). */
function newLine(linger: number): Line | null {
  const g = globalThis as unknown as Runtime;
  try {
    const client = g.Deno?.createHttpClient?.({});
    if (client) return { init: { client }, worked: false, close: () => later(g, linger, () => client.close()) };
    // Node's fetch has no public way to ask for a new connection. Its connection pool sits behind these symbols, and a call may name another.
    const one = g[Symbol.for("undici.globalDispatcher.1")], now = g[Symbol.for("undici.globalDispatcher.2")] ?? one, Pool = now?.constructor;
    if (!now || !Pool || (Pool.name !== "Agent" && Pool.name !== "EnvHttpProxyAgent")) return null;
    // This one keeps its proxy exceptions where nobody can read them, so only Node's own, which reads them from the environment, is copied.
    const { env, execArgv } = g.process ?? {};
    if (Pool.name === "EnvHttpProxyAgent" && env?.NODE_USE_ENV_PROXY !== "1" && ![...(execArgv ?? []), ...(env?.NODE_OPTIONS ?? "").split(/\s+/)].includes("--use-env-proxy")) return null;
    const pool = new Pool();
    // One the app set up itself (its own certificates, proxy or address) stays: a new one would not have those settings.
    if (pool.dispatch !== now.dispatch || settings(pool) !== settings(now)) { void pool.close().catch(() => {}); return null; }
    // The undici 8 package, loaded beside an older fetch such as Node 24's: that fetch reaches its pools through this wrapper only.
    const wrapped = one?.constructor.name === "Dispatcher1Wrapper" && parseInt(g.process?.versions?.undici ?? "8") < 8;
    return { init: { dispatcher: wrapped ? new one!.constructor(pool) : pool }, worked: false, close: () => { void pool.close().catch(() => {}); later(g, linger, () => { void pool.destroy().catch(() => {}); }); } };
  } catch { return null; }
}

/** Refused over a certificate or TLS, which a new connection without the app's own settings can cause, or by a fetch from another undici version. */
const notForUs = (e: unknown): boolean => {
  const x = e as { message?: string; cause?: { message?: string; code?: string } } | null;
  if (/invalid on\w+ method/.test(x?.cause?.message ?? "")) return true;
  // A connection cut during the handshake says "TLS" too, but it is the network.
  if (/^(ECONN|ENET|EHOST|ENOTFOUND|EAI_|EPIPE|ETIMEDOUT|UND_ERR_)/.test(x?.cause?.code ?? "")) return false;
  return /cert|tls|ssl|self.signed|issuer/i.test(`${x?.message} ${x?.cause?.message} ${x?.cause?.code}`);
};
/** Calls that may fail at once on a new connection before the app's own is asked once. */
const TRIES = 5;

export const isTimeout = (e: unknown): boolean => ["TimeoutError", "AbortError"].includes((e as Error | null)?.name ?? "");

const marked = new WeakSet<object>();
/** Marks a fetch that hands its init on to the runtime's own fetch unchanged, so it can use new connections too. */
export function passesInit<F extends typeof fetch>(f: F): F { marked.add(f); return f; }
export const takesInit = (f: typeof fetch): boolean => f === globalThis.fetch || marked.has(f);

export class Connection {
  private readonly own: Line = { init: {}, worked: false };
  private line = this.own;
  /** The app's own connections stopped answering, and have not worked since. */
  private left = false;
  private readonly linger: number;
  constructor(private readonly custom?: typeof fetch, longestMs = 0) { this.linger = Math.max(LINGER_MS, longestMs); }

  /**
   * One call and everything read from its answer. `run` gets the fetch to use. `timedOut` says whether an error means that
   * nothing came back in time.
   */
  async call<T>(run: (f: typeof fetch) => Promise<T>, timedOut: (e: unknown) => boolean): Promise<T> {
    const f = this.custom ?? fetch, line = this.line;
    if (!takesInit(f)) return run(f);
    try {
      const out = await run(((i: Parameters<typeof fetch>[0], init?: RequestInit) => f(i, { ...init, ...line.init })) as typeof fetch);
      line.worked = true;
      if (line === this.own) this.left = false;
      return out;
    } catch (e) {
      // Only the first of several calls on this line moves on: the rest would throw away the new one.
      if (line === this.line && (line !== this.own || this.left || timedOut(e))) this.move(line, timedOut(e), e);
      throw e;
    }
  }

  /** One call, up to its headers. For callers that read the answer elsewhere. */
  readonly fetch: typeof fetch = (i: Parameters<typeof fetch>[0], init?: RequestInit) => this.call((f) => f(i, init), isTimeout);

  private move(from: Line, timedOut: boolean, e: unknown): void {
    if (from === this.own) this.left = true;
    // Nothing got through at once, as while a network comes back: no connection was made that could go silent, so stay. After
    // a few of those, or a certificate refused, it may lack a setting of the app's own, so its own get the next try.
    else if (!from.worked && !timedOut && !notForUs(e) && (from.fails = (from.fails ?? 0) + 1) < TRIES) return;
    this.line = (from === this.own || from.worked || timedOut ? newLine(this.linger) : null) ?? this.own;
    from.close?.();
  }
}
