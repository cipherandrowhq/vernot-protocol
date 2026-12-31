// SPDX-License-Identifier: Apache-2.0
import { createHash, createHmac, randomBytes } from "node:crypto";
import { Trail, verifyTrail, publicRecord, redactTrail, keyRecordToJson, type VernotIdentity, type Stamper, type TrailRecord, type TrailReport } from "@vernotprotocol/sdk";
import { MemoryRecordStore, CallRecorder, hashBody, privateHost, MAX_RECORDING_BYTES, type RecordStore, type CallStampOptions, type CallRecord, type Speaker } from "@vernotprotocol/twilio";

/**
 * Fail closed: a webhook handler needs a verifier, or the loudly named dev-only opt-out. Throws at construction.
 * Returns true when the request must be checked, false when the opt-out is on.
 */
const warned = new Set<string>();
export function requireVerifier(who: string, verify: unknown, unsafeSkipVerify?: boolean): boolean {
  if (typeof verify === "function") return true;
  if (verify !== undefined && verify !== null) throw new TypeError(`${who}: verify must be a function`);
  if (unsafeSkipVerify === true) {
    if (!warned.has(who)) { warned.add(who); console.warn(`[vernot-voice] ${who}: unsafeSkipVerify is on, so every request is accepted unchecked. Local development only.`); }
    return false;
  }
  throw new TypeError(`${who}: a verify function is required, so requests from anyone but your voice platform are refused. Pass { verify }, or { unsafeSkipVerify: true } for local development only.`);
}

/** A tool the voice agent may call. */
export interface ToolDef { run: (args: any) => unknown | Promise<unknown> }

export interface HubOptions {
  /** Signs every step of every call. */
  agent: VernotIdentity;
  /** Hosted receipts (Vernot Cloud). Omit to sign without stamping. */
  stamper?: Stamper;
  tools: Record<string, ToolDef>;
  /**
   * The one hook point. Runs after the call is signed and before the tool runs; if it throws, the tool does not run
   * and the error is signed as the result. Open code does nothing here: policy, holds and approvals are not part of
   * the open kit; the paid gateway plugs in through this hook.
   */
  beforeTool?: (call: { callId: string; name: string; args: unknown }) => void | Promise<void>;
  /** Keys the one-way caller label (a bare hash of a phone number can be reversed). Default: random per process. */
  principalSecret?: string;
  /** Where closed calls are kept for the record link. Default: in memory (last 500). */
  store?: RecordStore;
  publicUrl?: string;
  basePath?: string;
  /** Calls with no hang-up event are closed after this long. Default 2 hours. */
  maxCallMs?: number;
  /**
   * What each call stamps besides its tool trail. Default scope "tools": the trail only. "conversation" adds the
   * turns (`say`) and transcript (`transcript`, or the platform's own at hang-up) as one bundle when the call ends.
   */
  stamp?: CallStampOptions;
  /**
   * Where a call's recording may be downloaded from, for scope "everything". Without `hosts` no recording is
   * fetched: a webhook body is not trusted to name a URL to download. Hosts match the exact name or a subdomain.
   */
  recording?: { hosts: string[]; headers?: Record<string, string>; fetch?: typeof fetch; /** Largest recording to hash. Default 2 GiB. */ maxBytes?: number };
  /** Most calls open at once; past it new calls are refused with `too_many_open_calls`. Default 10,000. */
  maxOpenCalls?: number;
  /**
   * Called when a call has ended, after it is sealed and stored. The adapters end calls from platform webhooks and
   * do not return the result, so save `closed.records`, `closed.keys` and `closed.record` here: nothing else keeps
   * them. If it throws, so does `end`, and it is called again on the next `end` for that call (a retried webhook) or
   * from a timer, until it works, the process stops or 1000 newer calls are waiting. Don't call `end` for the same
   * call inside it: that waits for itself.
   */
  onClosed?: (callId: string, closed: Closed) => void | Promise<void>;
}

/** How long a hang-up waits for tools still running, so their results are signed too. */
const TOOL_GRACE_MS = 5_000;
/** How often the hub tries again to save an ended call whose store or onClosed threw. */
const SAVE_RETRY_MS = 30_000;

/** How to fetch a recording from an address this package built: headers for that address, and the hosts it may use. */
export interface RecordingVia { headers: Record<string, string>; hosts: string[] }

export interface Closed {
  report: TrailReport; id: string; url?: string;
  /**
   * The full trail, yours to keep: arguments and results with the salts that prove them. Private, because it holds
   * whatever your tools saw. Without it no detail of the call (an amount, a name) can be proven later.
   */
  records: TrailRecord[];
  /** A copy safe to hand to a third party: no values, no salts. It still verifies. */
  shareable: TrailRecord[];
  /** Public keys needed to verify either copy. */
  keys: unknown[];
  /** The turns and transcript bundle, when the stamp scope keeps them. Save `bundle` and `files` together. */
  record?: CallRecord;
}

interface Live { running: Set<Promise<unknown>>; once: Map<string, Promise<unknown>>; fetching: Map<string, Promise<void>>; streams: Map<string, { name: string; mime: string; h: ReturnType<typeof createHash>; size: number; closed?: boolean }>; recordingError?: string; trail: Trail; recorder: CallRecorder; principal: string; n: number; at: number }

/**
 * Platform-neutral core: one signed, hash-chained trail per live voice call, found by the platform's call id.
 * The ElevenLabs, Deepgram, Vapi and Retell adapters parse their own request and call `invoke` / `end`.
 */
export class VoiceHub {
  readonly store: RecordStore;
  readonly tools: Record<string, ToolDef>;
  private readonly secret: string;
  private calls = new Map<string, Live>();
  /** Ids of calls that already ended (newest 1000), so a retried end-of-call webhook cannot reopen one. */
  private ended = new Set<string>();
  /** Ended calls whose store or onClosed threw (newest 1000), in memory until a retry saves them. */
  private unsaved = new Map<string, () => Promise<Closed>>();
  /** Hang-ups in progress: a second one shares the first one's outcome. */
  private ending = new Map<string, Promise<Closed | undefined>>();
  private retry?: ReturnType<typeof setTimeout>;
  constructor(private readonly o: HubOptions) {
    this.store = o.store ?? new MemoryRecordStore();
    this.tools = o.tools;
    this.secret = o.principalSecret ?? randomBytes(24).toString("hex");
  }

  /** Keyed one-way label for a caller. The number itself is never signed or stored. */
  label(s: string): string { return "caller:" + createHmac("sha256", this.secret).update(s).digest("hex").slice(0, 12); }
  get peers() { return [publicRecord(this.o.agent)]; }
  get open(): number { return this.calls.size; }

  private lastSweep = 0;
  private live(id: string, caller?: string): Live {
    let l = this.calls.get(id);
    if (!l) {
      this.sweep();
      // Redactable: the signed messages hold salted digests of arguments and results, not the values.
      const trail = new Trail({ identity: this.o.agent, peers: this.peers }, { redactable: true, stamper: this.o.stamper, stamp: "best_effort" });
      l = { running: new Set(), once: new Map(), fetching: new Map(), streams: new Map(), trail, recorder: new CallRecorder(id, this.o.agent, this.o.stamper, this.o.stamp), principal: this.label(caller || id), n: 0, at: Date.now() };
      this.calls.set(id, l);
    }
    return l;
  }

  /** The label for a call's caller (creates the call if new). */
  principal(id: string, caller?: string): string { return this.live(id, caller).principal; }

  /** One finished spoken turn of a call. Kept only when the stamp scope includes messages or transcripts. */
  say(id: string, speaker: Speaker, text: string, caller?: string, at?: number): void { if (this.ended.has(id)) return; this.live(id, caller).recorder.say(speaker, text, at); }

  /** True when the call has no turns yet, so a platform's end-of-call turn list can fill them in. */
  hasNoTurns(id: string): boolean { return !this.ended.has(id) && !this.calls.get(id)?.recorder.turnCount; }

  /**
   * Hashes a call's recording as it downloads (never kept) and adds it to the call's bundle. Needs stamp scope
   * "everything" and `recording.hosts`. Never throws: a problem is reported in `closed.record.error`.
   * `via` is for an address your code built itself (not one from a webhook): its headers go to that address only,
   * never to where it redirects, and its hosts are allowed besides `recording.hosts`.
   */
  async recording(id: string, url: string, mime = "audio/wav", via?: RecordingVia): Promise<void> {
    const l = this.calls.get(id);
    if (!l || !l.recorder.scope.recordings) return;
    // A retried or duplicate end-of-call for the same file shares the one download.
    const seen = l.fetching.get(url);
    if (seen) return seen;
    const p = this.download(l, id, url, mime, via);
    l.fetching.set(url, p);
    return p;
  }

  private async download(l: Live, id: string, url: string, mime: string, via?: RecordingVia): Promise<void> {
    try {
      const o = this.o.recording, hosts = [...(o?.hosts ?? []), ...(via?.hosts ?? [])];
      const u = new URL(url);
      if (u.username || u.password) throw new Error("recording URL must not carry credentials");
      if (!hosts.length) throw new Error("no recording.hosts configured");
      if (u.protocol !== "https:" || !hosts.some((h) => u.hostname === h || u.hostname.endsWith("." + h))) throw new Error(`recording host not allowed: ${u.hostname}`);
      // Auth headers never leave the first allowed host: with `recording.headers` a redirect is refused, `via.headers` are dropped at it. Each hop is re-checked.
      const allowed = (x: URL) => x.protocol === "https:" && !x.username && !x.password && !privateHost(x.hostname) && hosts.some((h) => x.hostname === h || x.hostname.endsWith("." + h));
      // fetch's own error for such a header prints its value, and this message ends up in the record.
      if (Object.values(via?.headers ?? o?.headers ?? {}).some((v) => /[^\t\x20-\x7e\x80-\xff]/.test(String(v).trim()))) throw new Error("a recording header has a line break or another character no header has: copy the key again");
      let cur = u, res: Response;
      for (let hop = 0; ; hop++) {
        res = await (o?.fetch ?? fetch)(cur.href, { headers: via ? (hop === 0 ? via.headers : {}) : o?.headers ?? {}, redirect: "manual" });
        if (res.status < 300 || res.status > 399) break;
        if (!via && o?.headers && Object.keys(o.headers).length) throw new Error(`recording redirect refused (HTTP ${res.status}) while sending auth headers`);
        const loc = res.headers.get("location");
        if (!loc || hop >= 3) throw new Error("recording redirect not followed");
        cur = new URL(loc, cur);
        if (!allowed(cur)) throw new Error(`recording host not allowed: ${cur.hostname}`);
      }
      if (!res.ok || !res.body) throw new Error(`recording download failed (HTTP ${res.status})`);
      const { sha256, size } = await hashBody(res, o?.maxBytes ?? MAX_RECORDING_BYTES);
      l.recorder.recording({ name: `${id}.${mime === "audio/mpeg" ? "mp3" : "wav"}`, sha256, size, mime });
    } catch (e) { l.recordingError = e instanceof Error ? e.message : String(e); }
  }

  /**
   * For platforms that hand your server the audio itself (Deepgram's socket): a sink that hashes the bytes you
   * write, never keeps them, and lists the result as a recording when the call ends. One sink per stream, for
   * example one for the caller's audio and one for the agent's. A no-op unless the scope includes recordings.
   */
  audioSink(id: string, name: string, mime: string): { write(chunk: Uint8Array): void } {
    if (this.ended.has(id)) return { write() {} };
    const l = this.live(id);
    if (!l.recorder.scope.recordings) return { write() {} };
    const key = `${id}-${name}`;
    let st = l.streams.get(key);
    if (!st) { st = { name: key, mime, h: createHash("sha256"), size: 0 }; l.streams.set(key, st); }
    const s = st;
    return { write(c: Uint8Array) { if (!s.closed) { s.size += c.length; s.h.update(c); } } };
  }

  /** The call's final transcript. Without one, the turns joined in order are used. */
  transcript(id: string, text: string): void { this.calls.get(id)?.recorder.transcript(text); }

  /** True when a new call would go past `maxOpenCalls`. */
  private full(id: string): boolean { return !this.calls.has(id) && this.calls.size >= (this.o.maxOpenCalls ?? 10_000); }

  /** Runs one tool call for one voice call, signed into its trail. Returns the value to hand back to the platform. */
  async invoke(id: string, name: string, args: unknown, caller?: string): Promise<unknown> {
    // Only the tools you registered: names like "constructor" or "__proto__" are not tools.
    const def = typeof name === "string" && Object.hasOwn(this.tools, name) ? this.tools[name] : undefined;
    if (!def) return { error: "unknown_tool" };
    // A late tool call must not reopen a call that already ended.
    if (this.ended.has(id)) return { error: "call_ended" };
    if (this.full(id)) return { error: "too_many_open_calls" };
    const l = this.live(id, caller);
    const run = this.run(l, id, name, def, args);
    l.running.add(run);
    try { return await run; } finally { l.running.delete(run); }
  }

  private async run(l: Live, callId: string, name: string, def: ToolDef, args: unknown): Promise<unknown> {
    const key = `${name}#${++l.n}`;
    // Arguments that cannot be signed (for example nested thousands deep) are refused; the tool does not run.
    try { await l.trail.call(key, name, args); } catch { return { error: "arguments_not_signable" }; }
    let result: unknown, failed = false;
    try {
      await this.o.beforeTool?.({ callId, name, args });
      result = await def.run(args);
    } catch (e) { failed = true; result = { error: e instanceof Error ? e.message : String(e) }; }
    // A tool that outlasts the hang-up's wait finds the trail sealed: the record shows its call as unanswered.
    try { await l.trail.result(key, result, failed); } catch (e) { if (this.calls.get(callId) === l) throw e; }
    return result;
  }

  /**
   * Like `invoke`, once per platform tool-call id: a retried or duplicate delivery gets the first answer and the
   * tool does not run again. For platforms that retry and give each call an id (Vapi's `toolCallId`).
   */
  invokeOnce(id: string, callKey: string, name: string, args: unknown, caller?: string): Promise<unknown> {
    if (!this.ended.has(id) && this.full(id)) return Promise.resolve({ error: "too_many_open_calls" });
    const l = this.calls.get(id) ?? (this.ended.has(id) ? undefined : this.live(id, caller));
    if (!l) return Promise.resolve({ error: "call_ended" });
    const k = `${name}:${callKey}`;
    let p = l.once.get(k);
    if (!p) {
      p = this.invoke(id, name, args, caller);
      l.once.set(k, p);
      if (l.once.size > 1000) l.once.delete(l.once.keys().next().value!);
    }
    return p;
  }

  /**
   * Hang-up: seals and checks the trail, keeps the shareable copy. Undefined for an unknown id. Safe to call twice.
   * Waits up to 5 seconds for tools still running. Throws when the store or `onClosed` does; call it again to retry
   * the save (with `onClosed` set, the hub also retries by itself).
   */
  end(id: string): Promise<Closed | undefined> {
    let p = this.ending.get(id);
    if (!p) {
      p = this.finish(id).finally(() => this.ending.delete(id));
      this.ending.set(id, p);
    }
    return p;
  }

  private async finish(id: string): Promise<Closed | undefined> {
    const again = this.unsaved.get(id);
    if (again) { this.unsaved.delete(id); return this.save(id, again); }
    const l = this.calls.get(id);
    this.ended.add(id); // even for a call we never saw: a tool call that arrives after hang-up must not reopen it
    if (this.ended.size > 1000) this.ended.delete(this.ended.values().next().value as string);
    if (!l) return undefined;
    this.calls.delete(id);
    if (l.running.size) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.allSettled(l.running), new Promise((r) => { timer = setTimeout(r, TOOL_GRACE_MS); })]);
      clearTimeout(timer);
    }
    for (const s of l.streams.values()) { s.closed = true; if (s.size) l.recorder.recording({ name: s.name, sha256: s.h.digest("hex"), size: s.size, mime: s.mime }); }
    await l.trail.seal();
    await l.trail.flush(); // stamps finish in the background; a record is kept once its stamp has
    const report = await verifyTrail(l.trail.records, this.peers, { requireSealed: true });
    const records = l.trail.records, shareable = redactTrail(records), keys = this.peers.map((k) => keyRecordToJson(k));
    let record = l.recorder.recordsConversation ? await l.recorder.close() : undefined;
    if (record && l.recordingError && !record.error) record = { ...record, error: l.recordingError };
    const at = Date.now();
    let storeId: string | undefined;
    return this.save(id, async () => {
      storeId ??= await this.store.put({ report, records: shareable, keys, at });
      const url = this.o.publicUrl ? `${noEndSlash(this.o.publicUrl)}${this.o.basePath ?? "/r"}/${storeId}` : undefined;
      const closed: Closed = { report, records, shareable, keys, id: storeId, url, ...(record ? { record } : {}) };
      await this.o.onClosed?.(id, closed);
      return closed;
    });
  }

  private async save(id: string, run: () => Promise<Closed>): Promise<Closed> {
    try { return await run(); } catch (e) {
      this.unsaved.set(id, run);
      // Not the error's text: a database error can quote the values it failed to save.
      console.error(`[vernot-voice] call ${JSON.stringify(id)} ended but could not be saved (${e instanceof Error ? e.name : typeof e}); ${this.o.onClosed ? "it will be tried again" : "call end() again to retry"}`);
      if (this.unsaved.size > 1000) {
        const oldest = this.unsaved.keys().next().value as string;
        this.unsaved.delete(oldest);
        console.error(`[vernot-voice] call ${JSON.stringify(oldest)} was never saved and is dropped: over 1000 calls are waiting for a save that works`);
      }
      // Without onClosed only the caller of end() gets the records, so a retry here would save and then drop them.
      if (this.o.onClosed) this.retryLater();
      throw e;
    }
  }

  /** One waiting call at a time, stopping at the first failure. That one goes to the back, so it cannot block the rest. */
  private retryLater(): void {
    this.retry ??= setTimeout(async () => {
      for (const id of [...this.unsaved.keys()]) {
        // A save that hangs is left to finish on its own, so it cannot stop the others.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const slow = new Promise<void>((r) => { timer = setTimeout(r, SAVE_RETRY_MS); timer.unref?.(); });
        try { await Promise.race([this.end(id), slow]); } catch { break; } finally { clearTimeout(timer); }
      }
      this.retry = undefined;
      if (this.unsaved.size) this.retryLater();
    }, SAVE_RETRY_MS);
    this.retry.unref?.();
  }

  private sweep() {
    const max = this.o.maxCallMs ?? 2 * 3600_000, now = Date.now();
    if (now - this.lastSweep < 10_000) return; // not on every new call: that is quadratic under a flood
    this.lastSweep = now;
    for (const [id, e] of this.calls) if (now - e.at > max) this.end(id).catch(() => {}); // save() logs it and tries again
  }
}

/** A base address without the slashes at its end. A loop: /\/+$/ takes seconds on a long run of slashes. */
export function noEndSlash(url: string): string {
  let end = url.length;
  while (end && url[end - 1] === "/") end--;
  return url.slice(0, end);
}

/** Arguments arrive as an object or as a JSON string, depending on the platform. */
export function parseArgs(a: unknown): unknown {
  if (typeof a !== "string") return a ?? {};
  try { return JSON.parse(a); } catch { return { input: a }; }
}

/** Tool results go back as text on most platforms. */
/** The text a platform gets back. The tool has run by now, so an output JSON can't hold (a loop, nested too deep) is said, never thrown. */
export function asText(v: unknown): string {
  try { return typeof v === "string" ? v : JSON.stringify(v ?? null) ?? "null"; } catch { return '{"error":"result_not_json"}'; }
}
/** The same, for a platform that gets a JSON body. */
export const jsonBody = (v: unknown): unknown => typeof v === "string" ? v : JSON.parse(asText(v));

export interface Reply { status: number; body: unknown }
