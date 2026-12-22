// SPDX-License-Identifier: Apache-2.0
import { ActionTrail, type ActionTrailOptions, type ActionOptions, type AfterResult } from "./trail";
import { looksSecret, looksSecretValue, redactUrl, urlFacts, cut, MAX_TITLE, REDACTED, type FieldInfo } from "./redact";

/** The parts of a Playwright (or Stagehand / Browserbase) Page this wrapper uses. */
export interface PageLike {
  goto(url: string, opts?: any): Promise<unknown>;
  click(selector: string, opts?: any): Promise<unknown>;
  fill(selector: string, value: string, opts?: any): Promise<unknown>;
  press?(selector: string, key: string, opts?: any): Promise<unknown>;
  screenshot(opts?: any): Promise<Uint8Array>;
  url(): string;
  title?(): Promise<string>;
  /** Reads the type/name/autocomplete of a field so password fields are caught. */
  getAttribute?(selector: string, name: string, opts?: any): Promise<string | null>;
}

export interface Field { selector: string; value: string; secret?: boolean }

export interface BrowserOptions extends Omit<ActionTrailOptions, "screenshot"> {
  /** Full-page screenshots are bigger and slower; default false (the visible viewport). */
  fullPage?: boolean;
  /** Sign the typed text of non-secret fields as a salted digest (default true). false signs "typed" only, no value at all. */
  keepTypedValues?: boolean;
}

/** Request-like chain from Playwright's Response: `response.request().redirectedFrom()`. */
function redirectChain(resp: any, red: (u: string) => string): string[] {
  const out: string[] = [];
  try {
    let r = resp?.request?.();
    for (let i = 0; r && i < 20; i++) { out.unshift(red(r.url())); r = r.redirectedFrom?.(); }
  } catch { /* not a Playwright response */ }
  return out;
}

/**
 * Wraps a Playwright-style page so every navigate, click, type and form submit is signed into one trail, with the
 * screenshot's SHA-256 before and after. Methods take an optional `why`.
 *
 * Secrets: a password, one-time-code or card field (or anything you mark `secret: true`, or any text shaped like a
 * key, token or card number) is never signed, digested or kept; the record says only that a secret was typed.
 * Non-secret typed text is signed as a salted digest, and the text is kept beside the record on your machine; the
 * shareable copy drops it.
 */
export class SignedPage {
  readonly actions: ActionTrail;
  private readonly tabLabel?: string;
  constructor(readonly page: PageLike, private readonly o: BrowserOptions, shared?: { actions: ActionTrail; tab: string }) {
    this.actions = shared?.actions ?? new ActionTrail(o);
    this.tabLabel = shared?.tab;
  }

  /** Another page (tab) that writes into the same trail. Its records carry `label` in the clear and hash that tab's screen. */
  tab(page: PageLike, label: string): SignedPage { return new SignedPage(page, this.o, { actions: this.actions, tab: label }); }

  private ctx(callMeta?: Record<string, unknown>) {
    return { screenshot: async () => { const b = await this.page.screenshot({ type: "png", fullPage: !!this.o.fullPage }); return b instanceof Uint8Array ? b : new Uint8Array(b); }, tab: this.tabLabel, callMeta };
  }

  private async isSecret(selector: string, force?: boolean): Promise<boolean> {
    if (force) return true;
    const g = this.page.getAttribute?.bind(this.page);
    if (!g) return looksSecret({ name: selector, id: selector });
    let failed = false;
    const read = async (n: string) => { try { return (await g(selector, n, { timeout: 2000 })) ?? undefined; } catch { if (n === "type") failed = true; return undefined; } };
    const [type, name, id, autocomplete, ariaLabel, placeholder] = await Promise.all(["type", "name", "id", "autocomplete", "aria-label", "placeholder"].map(read));
    // If the field cannot be read (several matches, inside a frame, gone), treat it as a secret.
    if (failed) return true;
    const f: FieldInfo = { type, name, id, autocomplete, ariaLabel, placeholder };
    // A selector like input[type=password] or #pwd names the field too.
    return looksSecret(f) || looksSecret({ name: selector });
  }

  private async typed(selector: string, value: string, secret?: boolean) {
    const s = (await this.isSecret(selector, secret)) || looksSecretValue(value);
    if (s) { this.actions.addSecret(value); return { selector, secret: true, value: REDACTED }; }
    return { selector, secret: false, ...(this.o.keepTypedValues === false ? { typed: true } : { value }) };
  }

  private urlAfter(requested?: string, chain?: string[]): () => Promise<AfterResult> {
    return async () => {
      const raw = this.page.url();
      const f = urlFacts(raw), r = requested ? urlFacts(requested) : undefined;
      const title = this.page.title ? await this.page.title().catch(() => undefined) : undefined;
      const meta: Record<string, unknown> = {};
      if (f.origin) meta.final_origin = f.origin;
      if (f.idn) meta.idn = true;
      if (r && f.origin !== r.origin) meta.cross_origin_redirect = true;
      return { out: { url: this.actions.url(raw), ...(title !== undefined ? { title: this.actions.scrub(cut(title, MAX_TITLE), MAX_TITLE) } : {}), ...(chain && chain.length > 1 ? { redirects: chain } : {}) }, meta };
    };
  }

  async goto(url: string, opts: ActionOptions = {}) {
    let chain: string[] = [];
    const f = urlFacts(url);
    const run = async () => { const resp = await this.page.goto(url); chain = redirectChain(resp, (u) => this.actions.url(u)); return resp; };
    return this.actions.perform("navigate", { url: this.actions.url(url) }, run, opts, () => this.urlAfter(url, chain)(), this.ctx(f.scheme ? { scheme: f.scheme } : undefined));
  }

  async click(selector: string, opts: ActionOptions = {}) {
    return this.actions.perform("click", { selector }, () => this.page.click(selector), opts, this.urlAfter(), this.ctx());
  }

  /** Types into a field. The field is checked for secrets before anything is signed. */
  async type(selector: string, value: string, opts: ActionOptions & { secret?: boolean } = {}) {
    const d = await this.typed(selector, value, opts.secret);
    return this.actions.perform("type", d, () => this.page.fill(selector, value), opts, undefined, this.ctx());
  }

  async press(selector: string, key: string, opts: ActionOptions = {}) {
    if (!this.page.press) throw new Error("this page has no press()");
    const secret = await this.isSecret(selector);
    if (secret) this.actions.addSecret(key);
    return this.actions.perform("press", { selector, key: secret ? REDACTED : key }, () => this.page.press!(selector, key), opts, undefined, this.ctx());
  }

  /**
   * Fills a form and submits it as ONE action: the signed call lists every field (secrets redacted), the screenshot
   * is taken before the first fill and after the submit, and the result has the page URL after.
   */
  async submit(form: { fields: Field[]; submit: string }, opts: ActionOptions = {}) {
    const fields = [];
    for (const f of form.fields) fields.push(await this.typed(f.selector, f.value, f.secret));
    return this.actions.perform("form_submit", { fields, submit: form.submit }, async () => {
      for (const f of form.fields) await this.page.fill(f.selector, f.value);
      await this.page.click(form.submit);
    }, opts, this.urlAfter(), this.ctx());
  }

  /**
   * Records something the agent read, as data with its source (default "page"). The text is digested and kept beside
   * the record; the shareable copy shows only that it was observed, where, and from which source.
   */
  async observe(text: string, o: { source?: ActionOptions["source"]; where?: string } = {}) {
    const where = this.actions.scrub(o.where ?? "page", 80);
    return this.actions.perform("observe", { text: this.actions.scrub(text, 8192), where }, async () => undefined, { source: o.source ?? "page" }, undefined, { ...this.ctx(), callMeta: { where } });
  }

  /** Waits for actions still running, seals the trail and checks it (with a stamper, the closing record is stamped by Vernot Cloud). */
  finish(answer?: unknown) { return (async () => { if (answer !== undefined) await this.actions.output(answer); return this.actions.seal(); })(); }
}

/** Convenience: `signedPage(page, { agent, stamper })`. */
export function signedPage(page: PageLike, o: BrowserOptions): SignedPage { return new SignedPage(page, o); }
