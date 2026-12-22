// SPDX-License-Identifier: Apache-2.0
import { Trail, verifyTrail, redactTrail, publicRecord, type VernotIdentity, type Stamper, type StampMode, type TrailRecord, type TrailReport, type KeyRecord } from "@vernotprotocol/sdk";
import { REDACTED, redactUrl, bound, cleanText, scrubText } from "./redact";

/** Most actions one trail holds. The next one is refused before it runs. */
export const DEFAULT_MAX_ACTIONS = 10_000;
/** Largest screenshot hashed; a bigger one is recorded as unavailable. */
export const DEFAULT_MAX_SCREENSHOT_BYTES = 32 * 1024 * 1024;
export const DEFAULT_SCREENSHOT_TIMEOUT_MS = 10_000;

export type Source = "user" | "agent" | "page" | "unknown";
const SOURCES = new Set(["user", "agent", "page"]);

export interface ActionOptions {
  /** Why the agent did this, in its own words. Signed in the clear (see README). Cleaned of control characters and cut to 500. */
  why?: string;
  /** Where the instruction behind this action came from: the user, the agent's own plan, or text on a page. Signed in the clear. */
  source?: Source;
}

export interface ActionTrailOptions {
  /** Signs every step. */
  agent: VernotIdentity;
  /** Hosted receipts (Vernot Cloud). Omit to sign without stamping. */
  stamper?: Stamper;
  /** "best_effort" (default), "required" or "ends". */
  stamp?: StampMode;
  /** Takes a screenshot as bytes. Its SHA-256 is signed before and after each action. Omit to sign no screenshot hashes. */
  screenshot?: () => Promise<Uint8Array>;
  /** Called with each screenshot's hash and bytes, so you can keep the image. The trail never stores images. */
  onScreenshot?: (hash: string, bytes: Uint8Array, when: "before" | "after", step: number) => void | Promise<void>;
  /** If a screenshot fails, the action still runs and the record says the hash is missing. Default true. */
  tolerateScreenshotErrors?: boolean;
  /** Your own id for this run, signed into every record. A reader that expects this id refuses a trail from another run. */
  runId?: string;
  /** Most actions in this trail (default 10,000). */
  maxActions?: number;
  /** A screenshot slower than this is recorded as unavailable (default 10 s). */
  screenshotTimeoutMs?: number;
  /** A screenshot larger than this is not hashed; recorded as unavailable (default 32 MiB). */
  maxScreenshotBytes?: number;
}

/** Per-call context: which screen to hash, and a tab label. */
export interface ActionContext {
  screenshot?: () => Promise<Uint8Array>;
  tab?: string;
  /** Facts signed in the clear on the call record. */
  callMeta?: Record<string, unknown>;
}
/** What `after` returns: the result body (digested) and facts for the clear part of the result record. */
export interface AfterResult { out: Record<string, unknown>; meta?: Record<string, unknown> }

async function sha256(b: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/**
 * One signed, hash-chained trail for a browser or computer-use session. Each action is two records: the call (what
 * the agent is about to do, why, and the screenshot hash before) and the result (what happened, the screenshot hash
 * after). Typed values are kept as salted digests beside the record; secrets are never signed or kept.
 */
export class ActionTrail {
  readonly trail: Trail;
  private n = 0;
  private closing = false;
  private readonly inflight = new Set<Promise<unknown>>();
  private readonly secrets = new Set<string>();
  constructor(private readonly o: ActionTrailOptions) {
    if (o.runId !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(o.runId)) throw new TypeError("runId_invalid: 1-128 characters of A-Z a-z 0-9 . _ : -");
    this.trail = new Trail({ identity: o.agent, peers: [publicRecord(o.agent)] }, { redactable: true, stamper: o.stamper, stamp: o.stamp ?? "best_effort", ...(o.runId ? { trailId: o.runId } : {}) });
  }
  get peers(): KeyRecord[] { return [publicRecord(this.o.agent)]; }
  get records(): TrailRecord[] { return this.trail.records; }
  get steps(): number { return this.n; }

  /** Remembers a secret so it is also cut out of the why, error text and page titles that follow. */
  addSecret(v: string) { if (v.length >= 4 && this.secrets.size < 256) this.secrets.add(v); }
  /** Text for the clear or for a result: known secrets and key-, card- and token-shaped text removed, then bounded. */
  /** A URL for the record: secret-looking parts and every known typed secret removed. */
  url(u: string): string { return redactUrl(u, this.secrets); }
  scrub(s: string, max: number): string { return cleanText(scrubText(String(s), this.secrets), max); }

  private async shot(when: "before" | "after", step: number, take?: () => Promise<Uint8Array>): Promise<{ screenshot_sha256: string } | { screenshot_sha256: null; screenshot_error: string } | undefined> {
    const grab = take ?? this.o.screenshot;
    if (!grab) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ms = this.o.screenshotTimeoutMs ?? DEFAULT_SCREENSHOT_TIMEOUT_MS;
      const bytes = await Promise.race([grab(), new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("screenshot_timeout")), ms); })]);
      if (bytes.byteLength > (this.o.maxScreenshotBytes ?? DEFAULT_MAX_SCREENSHOT_BYTES)) throw new Error("screenshot_too_large");
      const h = await sha256(bytes);
      await this.o.onScreenshot?.(h, bytes, when, step);
      return { screenshot_sha256: h };
    } catch (e) {
      if (this.o.tolerateScreenshotErrors === false) throw e;
      return { screenshot_sha256: null, screenshot_error: e instanceof Error ? e.message.slice(0, 200) : "screenshot_failed" };
    } finally { if (timer) clearTimeout(timer); }
  }

  /**
   * Signs one action around `run`. `details` is what the agent is doing (already redacted by the caller). `after`
   * may add facts to the result, such as the page URL once it has loaded.
   */
  perform<T>(kind: string, details: Record<string, unknown>, run: () => Promise<T>, opts: ActionOptions = {}, after?: () => Promise<AfterResult>, ctx: ActionContext = {}): Promise<T> {
    if (this.closing) return Promise.reject(new Error("trail_sealed: this trail was sealed; start a new one"));
    if (this.n >= (this.o.maxActions ?? DEFAULT_MAX_ACTIONS)) return Promise.reject(new Error("trail_full: this trail reached its action limit; seal it and start a new one"));
    const step = ++this.n;
    const p = this.run(step, kind, details, run, opts, after, ctx);
    this.inflight.add(p);
    const done = () => { this.inflight.delete(p); };
    p.then(done, done);
    return p;
  }

  private async run<T>(step: number, kind: string, details: Record<string, unknown>, run: () => Promise<T>, opts: ActionOptions, after: (() => Promise<AfterResult>) | undefined, ctx: ActionContext): Promise<T> {
    const safeKind = /^[a-z][a-z0-9_]{0,31}$/.test(kind) ? kind : "action";
    const key = `${safeKind}#${step}`;
    const before = await this.shot("before", step, ctx.screenshot);
    // Screenshot hashes, the why, the source and the tab are signed in the clear; what was typed, clicked and loaded is digested.
    const meta: Record<string, unknown> = { ...ctx.callMeta };
    if (opts.why) meta.why = this.scrub(String(opts.why), 500);
    if (opts.source !== undefined) meta.source = SOURCES.has(opts.source) ? opts.source : "unknown";
    if (ctx.tab) meta.tab = cleanText(ctx.tab, 40);
    if (before) meta.screenshot_before = before.screenshot_sha256 ?? "unavailable";
    await this.trail.call(key, `browser.${safeKind}`, bound(details), meta);
    const post = async () => { const p = await this.shot("after", step, ctx.screenshot).catch(() => undefined); return p ? { screenshot_after: p.screenshot_sha256 ?? "unavailable" } : {}; };
    let value: T;
    try { value = await run(); } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await this.trail.result(key, { ok: false, error: this.scrub(msg, 300) }, true, { ...(await post()) });
      throw e;
    }
    // The action is done. Reading the page afterwards must not turn it into a failure.
    let extra: AfterResult = { out: {} };
    try { extra = (await after?.()) ?? extra; } catch { extra = { out: { after_unavailable: true } }; }
    await this.trail.result(key, bound({ ok: true, ...extra.out }), false, { ...extra.meta, ...(await post()) });
    return value;
  }

  /** Records the agent's final answer. */
  output(text: unknown) { return this.trail.output(typeof text === "string" ? this.scrub(text, 8192) : bound(text)); }

  /** Waits for actions still running, then seals and checks the trail. `shareable` has every value and salt removed and still verifies. */
  async seal(): Promise<{ report: TrailReport; records: TrailRecord[]; shareable: TrailRecord[]; keys: KeyRecord[] }> {
    this.closing = true;
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
    await this.trail.seal();
    await this.trail.flush();
    const report = await verifyTrail(this.trail.records, this.peers, { requireSealed: true });
    return { report, records: this.trail.records, shareable: redactTrail(this.trail.records), keys: this.peers };
  }
}

export { redactUrl, REDACTED };
