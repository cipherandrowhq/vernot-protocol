// SPDX-License-Identifier: Apache-2.0
/**
 * What a call stamps besides its tool trail: spoken turns, the transcript and the recording, as one record
 * bundle (stampRecord) per call. The default scope "tools" stamps none of it, which is the behaviour before this
 * option existed; "conversation" adds turns and the transcript; "everything" also adds recordings.
 *
 * The bundle holds names and SHA-256 hashes only. Keep `files` (the exact text that was hashed) next to it: a
 * check later needs the same bytes. What it proves: this text existed, signed by the agent's key, at the stamp's
 * time, unchanged since. It does not prove the transcript matches the audio or that speech-to-text was right.
 */
import { createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { verifyTwilioSignature, TwilioSignatureError } from "./signature";
import { stampRecord, resolveScope, RECORD_MAX_ITEMS, type StampScope, type ResolvedScope, type RecordBundle, type RecordItem, type VernotIdentity, type Stamper } from "@vernotprotocol/sdk";

/** Limits that keep a hostile or runaway call from growing memory: turns kept, size of one turn, size of all turns. */
export const MAX_TURNS = 20_000;
export const MAX_TURN_CHARS = 256 * 1024;
export const MAX_TOTAL_CHARS = 16 * 1024 * 1024;
/** Default cap on a downloaded recording (2 GiB). */
export const MAX_RECORDING_BYTES = 2 * 1024 ** 3;

/** Hashes a response body as it streams, never keeping it. Refuses (and stops reading) past `maxBytes`. */
export async function hashBody(res: Response, maxBytes = MAX_RECORDING_BYTES): Promise<{ sha256: string; size: number }> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) { void res.body?.cancel().catch(() => {}); throw new Error(`recording too large (over ${maxBytes} bytes)`); }
  const h = createHash("sha256");
  let size = 0;
  const it = (res.body as unknown as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
  try {
    for (let n = await it.next(); !n.done; n = await it.next()) {
      size += n.value.length;
      if (size > maxBytes) throw new Error(`recording too large (over ${maxBytes} bytes)`);
      h.update(n.value);
    }
  } catch (e) { void it.return?.(undefined)?.catch?.(() => {}); throw e; }
  return { sha256: h.digest("hex"), size };
}

/** True for a host a recording must never be fetched from: IP literals, localhost and internal-looking names. */
export function privateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  return isIP(h) !== 0 || h === "localhost" || !h.includes(".") || /\.(local|localhost|internal|lan|home|corp)$/.test(h);
}

export interface CallStampOptions {
  /** What gets stamped. Default "tools": the tool trail only, no bundle. */
  scope?: StampScope;
}

/** A finished call's record bundle, and the exact text of each item it lists (keep both). */
export interface CallRecord {
  /** Null when the scope left everything out, or nothing was said. */
  bundle: RecordBundle | null;
  /** Item name to the exact text that was hashed. Store it with the bundle; it is what a check re-hashes. */
  files: Record<string, string>;
  /** Set when the bundle could not be signed or stamped; the call itself still closed. */
  error?: string;
}

export type Speaker = "caller" | "agent";
/** `salt` is random per turn, so a short phrase like "yes" cannot be guessed from the hash in the bundle. Keep it in `files`. */
interface Turn { speaker: Speaker; text: string; at: string; salt: string }

/** Collects one call's turns and transcript, then signs and stamps them as one bundle. */
export class CallRecorder {
  readonly scope: ResolvedScope;
  private turns: Turn[] = [];
  private chars = 0;
  private dropped = 0;
  private recordings: RecordItem[] = [];
  private finalTranscript?: string;
  constructor(readonly callId: string, private readonly agent: VernotIdentity, private readonly stamper: Stamper | undefined,
    opts: CallStampOptions = {}, private readonly now: () => number = Date.now) {
    this.scope = resolveScope(opts.scope);
  }

  /** True when this call keeps turns or a transcript. */
  get recordsConversation(): boolean { return this.scope.messages || this.scope.transcripts || this.scope.recordings; }

  /** One finished spoken turn. Empty text is ignored. */
  say(speaker: Speaker, text: string, at?: number): void {
    if (speaker !== "caller" && speaker !== "agent") throw new TypeError('speaker must be "caller" or "agent"');
    if (typeof text !== "string" || !text.trim() || !(this.scope.messages || this.scope.transcripts)) return;
    if (this.turns.length >= MAX_TURNS || text.length > MAX_TURN_CHARS || this.chars + text.length > MAX_TOTAL_CHARS) { this.dropped++; return; }
    this.chars += text.length;
    // A provider time that is not a real date (NaN, 1e20) must not throw: fall back to now.
    const d = new Date(at ?? this.now());
    this.turns.push({ speaker, text, at: (Number.isFinite(d.getTime()) ? d : new Date(this.now())).toISOString(), salt: randomBytes(16).toString("hex") });
  }

  /** Number of turns kept so far. */
  get turnCount(): number { return this.turns.length; }

  /** A recording hashed elsewhere (name, SHA-256, size). Kept only when the scope includes recordings. */
  recording(item: { name: string; sha256: string; size: number; mime: string }): void {
    if (this.scope.recordings) this.recordings.push({ ...item, kind: "recording" });
  }

  /** The final transcript, as your speech-to-text produced it. Replaces an earlier one. */
  transcript(text: string): void {
    if (typeof text === "string" && text.trim()) this.finalTranscript = text;
  }

  /** Signs and stamps the bundle. One stamp for the whole call. Never throws: a failure is in `error`. */
  async close(): Promise<CallRecord> {
    const files: Record<string, string> = {};
    const items: RecordItem[] = [];
    if (this.scope.messages) {
      // One bundle holds RECORD_MAX_ITEMS items: turns past that go into one more file, so a long call still stamps whole.
      const room = Math.max(0, RECORD_MAX_ITEMS - 2 - this.recordings.length);
      const single = this.turns.length > room ? room : this.turns.length;
      this.turns.slice(0, single).forEach((t, i) => {
        const name = `${this.callId}-turn-${String(i + 1).padStart(3, "0")}-${t.speaker}.json`;
        files[name] = JSON.stringify(t);
        items.push({ name, kind: "message", bytes: files[name], mime: "application/json" });
      });
      if (this.turns.length > single) {
        const name = `${this.callId}-turns-${single + 1}-to-${this.turns.length}.json`;
        files[name] = JSON.stringify(this.turns.slice(single));
        items.push({ name, kind: "message", bytes: files[name], mime: "application/json" });
      }
    }
    if (this.scope.transcripts) {
      // Without one from your speech-to-text, the turns joined in order are the transcript.
      const body = this.finalTranscript ?? this.turns.map((t) => `${t.speaker === "caller" ? "Caller" : "Agent"}: ${t.text}`).join("\n");
      if (body) {
        // A last "salt:" line keeps a short transcript from being guessed from its hash. Keep it in the file.
        const text = `${body}\nsalt:${randomBytes(16).toString("hex")}`;
        const name = `${this.callId}-transcript.txt`;
        files[name] = text;
        items.push({ name, kind: "transcript", bytes: text, mime: "text/plain" });
      }
    }
    items.push(...this.recordings);
    if (!items.length) return { bundle: null, files };
    const r = await stampItems(this.agent, this.stamper, items, files, this.callId, { channel: "voice", turns: this.turns.length, ...(this.dropped ? { dropped_turns: this.dropped } : {}) }, this.scope);
    return this.dropped && !r.error ? { ...r, error: `limit reached: ${this.dropped} turns not kept` } : r;
  }
}

async function stampItems(agent: VernotIdentity, stamper: Stamper | undefined, items: RecordItem[], files: Record<string, string>,
  subject: string, context: Record<string, unknown>, scope: ResolvedScope): Promise<CallRecord> {
  try {
    const r = await stampRecord({ v: { identity: agent, peers: [] }, items, scope, subject, context, ...(stamper ? { stamper } : {}) });
    const st = r.bundle?.stamp;
    return { bundle: r.bundle, files, ...(st && st.status !== "stamped" ? { error: `not stamped: ${st.status}${st.reason ? ` (${st.reason})` : ""}` } : {}) };
  } catch (e) {
    return { bundle: null, files, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The fields of Twilio's recording status callback (recordingStatusCallback) this package reads. Twilio posts them
 * form-encoded; pass the parsed body.
 */
export interface RecordingStatus {
  CallSid: string;
  RecordingSid: string;
  RecordingUrl: string;
  RecordingStatus: string;
  RecordingDuration?: string;
}

export interface RecordingStampOptions extends CallStampOptions {
  agent: VernotIdentity;
  stamper?: Stamper;
  /** Twilio credentials to download the media (HTTP Basic). */
  accountSid: string;
  authToken: string;
  /** Media format appended to RecordingUrl. Default "wav". */
  format?: "wav" | "mp3";
  fetch?: typeof fetch;
  /** Largest recording to hash. Default 2 GiB. */
  maxBytes?: number;
  /**
   * Required unless `unsafeSkipVerify`: the URL Twilio called and its `X-Twilio-Signature` header. Checked with your
   * `authToken` over the whole `status` body; a missing or wrong signature throws TwilioSignatureError, nothing is stamped.
   */
  twilioSignature?: { url: string; signature: string | undefined };
  /** Dev only: skip the Twilio signature check. Never set it where Twilio can be impersonated. */
  unsafeSkipVerify?: boolean;
}

/** Fail closed: the callback must prove it came from Twilio, or the caller must say loudly that it does not. */
export function requireTwilioSignature(who: string, status: unknown, o: { authToken: string; twilioSignature?: { url: string; signature: string | undefined }; unsafeSkipVerify?: boolean }): void {
  if (o.unsafeSkipVerify === true) return;
  if (!o.twilioSignature) throw new TypeError(`${who}: pass twilioSignature { url, signature } so the callback is checked, or { unsafeSkipVerify: true } for local development only`);
  const ok = !!status && typeof status === "object" && verifyTwilioSignature({ authToken: o.authToken, url: o.twilioSignature.url, params: status as Record<string, string>, signature: o.twilioSignature.signature });
  if (!ok) throw new TwilioSignatureError();
}

/**
 * Stamps a finished Twilio recording as its own bundle, with the call id as subject. Twilio sends the recording
 * status callback after the call ends, so the recording cannot be in the bundle stamped at hang-up: a call with
 * recordings in scope costs two receipts. The audio is hashed as it downloads and is not kept: keep the recording
 * in Twilio or your own storage, or a later check has nothing to re-hash.
 * Returns null when the scope leaves recordings out or the status is not "completed".
 */
export async function stampRecording(status: RecordingStatus, o: RecordingStampOptions): Promise<CallRecord | null> {
  requireTwilioSignature("stampRecording", status, o);
  const scope = resolveScope(o.scope);
  if (!scope.recordings || status?.RecordingStatus !== "completed") return null;
  if (!/^RE[0-9a-f]{32}$/i.test(status.RecordingSid ?? "")) throw new TypeError("stampRecording: RecordingSid is not a Twilio recording id");
  const format = o.format ?? "wav";
  if (format !== "wav" && format !== "mp3") throw new TypeError('stampRecording: format must be "wav" or "mp3"');
  const url = new URL(status.RecordingUrl);
  const onTwilio = (u: URL) => u.protocol === "https:" && !u.username && !u.password && /(^|\.)twilio\.com$/.test(u.hostname);
  if (!onTwilio(url)) throw new TypeError("stampRecording: RecordingUrl must be an https twilio.com URL");
  if (!url.pathname.includes(`/Recordings/${status.RecordingSid}`)) throw new TypeError("stampRecording: RecordingUrl is not this recording's address");
  // Credentials go only to twilio.com over https. Twilio may hand the media to another https host: that hop gets no credentials.
  let cur = new URL(`${url.origin}${url.pathname}.${format}`);
  let res: Response;
  for (let hop = 0; ; hop++) {
    const headers: Record<string, string> = onTwilio(cur) ? { authorization: "Basic " + Buffer.from(`${o.accountSid}:${o.authToken}`).toString("base64") } : {};
    res = await (o.fetch ?? fetch)(cur.href, { headers, redirect: "manual" });
    if (res.status < 300 || res.status > 399) break;
    const loc = res.headers.get("location");
    void res.body?.cancel().catch(() => {});
    if (!loc || hop >= 4) throw new Error("stampRecording: redirect not followed");
    cur = new URL(loc, cur);
    if (cur.protocol !== "https:" || cur.username || cur.password || privateHost(cur.hostname)) throw new Error("stampRecording: redirect refused");
  }
  if (!res.ok || !res.body) throw new Error(`stampRecording: download failed (HTTP ${res.status})`);
  const { sha256, size } = await hashBody(res, o.maxBytes);
  const item: RecordItem = { name: `${status.RecordingSid}.${format}`, kind: "recording", sha256, size, mime: format === "wav" ? "audio/wav" : "audio/mpeg" };
  return stampItems(o.agent, o.stamper, [item], {}, status.CallSid, { channel: "voice", recording: status.RecordingSid, ...(Number(status.RecordingDuration) > 0 ? { duration_s: Number(status.RecordingDuration) } : {}) }, scope);
}
