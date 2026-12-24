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
   * Called once per ended call, after it is sealed and stored. The adapters end calls from platform webhooks and
   * do not return the result, so save `closed.record` (bundle and files) here.
   */
  onClosed?: (callId: string, closed: Closed) => void | Promise<void>;
}

/** How to fetch a recording from an address this package built: headers for that address, and the hosts it may use. */
export interface RecordingVia { headers: Record<string, string>; hosts: string[] }

export interface Closed {
  report: TrailReport; id: string; url?: string; shareable: TrailRecord[]; keys: unknown[];
  /** The turns and transcript bundle, when the stamp scope keeps them. Save `bundle` and `files` together. */
  record?: CallRecord;
}

interface Live { once: Map<string, Promise<unknown>>; fetching: Map<string, Promise<void>>; streams: Map<string, { name: string; mime: string; h: ReturnType<typeof createHash>; size: number; closed?: boolean }>; recordingError?: string; trail: Trail; recorder: CallRecorder; principal: string; n: number; at: number }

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
      l = { once: new Map(), fetching: new Map(), streams: new Map(), trail, recorder: new CallRecorder(id, this.o.agent, this.o.stamper, this.o.stamp), principal: this.label(caller || id), n: 0, at: Date.now() };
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

  /** Runs one tool call for one voice call, signed into its trail. Returns the value to hand back to the platform. */
  async invoke(id: string, name: string, args: unknown, caller?: string): Promise<unknown> {
    // Only the tools you registered: names like "constructor" or "__proto__" are not tools.
    const def = typeof name === "string" && Object.hasOwn(this.tools, name) ? this.tools[name] : undefined;
    if (!def) return { error: "unknown_tool" };
    // A late tool call must not reopen a call that already ended.
    if (this.ended.has(id)) return { error: "call_ended" };
    if (!this.calls.has(id) && this.calls.size >= (this.o.maxOpenCalls ?? 10_000)) return { error: "too_many_open_calls" };
    const l = this.live(id, caller);
    const key = `${name}#${++l.n}`;
    // Arguments that cannot be signed (for example nested thousands deep) are refused; the tool does not run.
    try { await l.trail.call(key, name, args); } catch { return { error: "arguments_not_signable" }; }
    try {
      await this.o.beforeTool?.({ callId: id, name, args });
      const result = await def.run(args);
      await l.trail.result(key, result);
      return result;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await l.trail.result(key, { error }, true);
      return { error };
    }
  }

  /**
   * Like `invoke`, once per platform tool-call id: a retried or duplicate delivery gets the first answer and the
   * tool does not run again. For platforms that retry and give each call an id (Vapi's `toolCallId`).
   */
  invokeOnce(id: string, callKey: string, name: string, args: unknown, caller?: string): Promise<unknown> {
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

  /** Hang-up: seals and checks the trail, keeps the shareable copy. Undefined for an unknown id. Safe to call twice. */
  async end(id: string): Promise<Closed | undefined> {
    const l = this.calls.get(id);
    this.ended.add(id); // even for a call we never saw: a tool call that arrives after hang-up must not reopen it
    if (this.ended.size > 1000) this.ended.delete(this.ended.values().next().value as string);
    if (!l) return undefined;
    this.calls.delete(id);
    if (this.ended.size > 1000) this.ended.delete(this.ended.values().next().value as string);
    for (const s of l.streams.values()) { s.closed = true; if (s.size) l.recorder.recording({ name: s.name, sha256: s.h.digest("hex"), size: s.size, mime: s.mime }); }
    await l.trail.seal();
    await l.trail.flush(); // stamps finish in the background; a record is kept once its stamp has
    const report = await verifyTrail(l.trail.records, this.peers, { requireSealed: true });
    const shareable = redactTrail(l.trail.records), keys = this.peers.map((k) => keyRecordToJson(k));
    const storeId = await this.store.put({ report, records: shareable, keys, at: Date.now() });
    const url = this.o.publicUrl ? `${this.o.publicUrl.replace(/\/+$/, "")}${this.o.basePath ?? "/r"}/${storeId}` : undefined;
    let record = l.recorder.recordsConversation ? await l.recorder.close() : undefined;
    if (record && l.recordingError && !record.error) record = { ...record, error: l.recordingError };
    const closed: Closed = { report, shareable, keys, id: storeId, url, ...(record ? { record } : {}) };
    await this.o.onClosed?.(id, closed);
    return closed;
  }

  private sweep() {
    const max = this.o.maxCallMs ?? 2 * 3600_000, now = Date.now();
    if (now - this.lastSweep < 10_000) return; // not on every new call: that is quadratic under a flood
    this.lastSweep = now;
    for (const [id, e] of this.calls) if (now - e.at > max) void this.end(id);
  }
}

/** Arguments arrive as an object or as a JSON string, depending on the platform. */
export function parseArgs(a: unknown): unknown {
  if (typeof a !== "string") return a ?? {};
  try { return JSON.parse(a); } catch { return { input: a }; }
}

/** Tool results go back as text on most platforms. */
export function asText(v: unknown): string { return typeof v === "string" ? v : JSON.stringify(v ?? null); }

export interface Reply { status: number; body: unknown }
