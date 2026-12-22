// SPDX-License-Identifier: Apache-2.0
import { createHmac, randomBytes } from "node:crypto";
import {
  Trail, verifyTrail, signApproval, publicRecord, redactTrail, keyRecordToJson, Stamper, registerAgentKey,
  type VernotIdentity, type TrailRecord, type TrailReport,
} from "@vernotprotocol/sdk";
import { callerNumber, type RelaySetup } from "./relay";
import { MemoryRecordStore, type RecordStore } from "./records";
import { CallRecorder, stampRecording, requireTwilioSignature, type CallStampOptions, type CallRecord, type RecordingStatus, type Speaker } from "./stamp";
import type { ApprovalProof, Challenge } from "./proof";

export interface LineOptions {
  /** Signs every step of every call. */
  agent: VernotIdentity;
  /**
   * Signs the caller's approval of a gated tool. In the demo this is a second key on the same server,
   * so it proves the agent recorded a confirmation, not who the caller was. Real use: a passkey or one-time code.
   */
  approver: VernotIdentity;
  /**
   * Proof the person on the call approved: a one-time code (`OneTimeCode`) or a passkey (`PasskeyProof`).
   * Without it `confirm()` signs whenever your code calls it (the demo setup above).
   */
  proof?: ApprovalProof;
  /** Hosted receipts (Vernot Cloud). Omit to sign without stamping. */
  stamper?: Stamper;
  /** Signed approval lifetime. Default 5 minutes. */
  approvalTtlMs?: number;
  /**
   * Keys the one-way caller label. A bare hash of a phone number can be reversed by trying every number;
   * a keyed one cannot without the secret. Default: random per process, so labels do not match across restarts.
   */
  principalSecret?: string;
  /** Where closed calls are kept for the record link. Default: in memory (last 500). */
  store?: RecordStore;
  /** Public base URL for record links, for example https://voice.example.com */
  publicUrl?: string;
  /** Path the record route is mounted at. Default /r */
  basePath?: string;
  /**
   * What each call stamps besides its tool trail. Default scope "tools": the trail only. "conversation" adds the
   * spoken turns and transcript as one bundle at close(); "everything" also lets `line.recording()` stamp the audio.
   */
  stamp?: CallStampOptions;
}

export interface ToolOptions {
  /** The call is recorded, then waits for `call.confirm()`. The tool runs only after a signed approval. */
  approval?: boolean;
}

export type Outcome<R> =
  | { status: "done"; result: R }
  | { status: "needs_confirmation"; /** set when the line has a `proof`: what to tell the caller */ challenge?: Challenge }
  | { status: "waiting"; challenge: Challenge }              // passkey not tapped yet; check again
  | { status: "refused"; reason: string; challenge: Challenge } // wrong code; tries left
  | { status: "denied"; reason: string }                     // no tries left or expired: recorded as declined, never ran
  | { status: "error"; error: string };

export interface Closed {
  /** The check an auditor would run, on the full trail. */
  report: TrailReport;
  /** Id of the stored copy; serve it with `recordRoute(line.store, path)`. */
  id: string;
  /** Link to the record page, when `publicUrl` is set. */
  url?: string;
  /** A copy safe to hand to a third party: no values, no salts. It still verifies. */
  shareable: TrailRecord[];
  /** Public keys needed to verify the shareable copy. */
  keys: unknown[];
  /** The turns and transcript bundle, when the stamp scope keeps them. Save `bundle` and `files` together. */
  record?: CallRecord;
  /** Passkey evidence for each approved call, for your own archive (not in the shareable copy). */
  evidence: { call: string; method: string; evidence: unknown }[];
}

/** One per server. Make a VernotCall per phone call with `line.call(setupMessage)`. */
export class VernotLine {
  readonly store: RecordStore;
  private readonly secret: string;
  constructor(readonly o: LineOptions) {
    this.store = o.store ?? new MemoryRecordStore();
    this.secret = o.principalSecret ?? randomBytes(24).toString("hex");
  }

  /** Keyed one-way label for a caller. */
  label(s: string): string { return "caller:" + createHmac("sha256", this.secret).update(s).digest("hex").slice(0, 12); }

  /**
   * Call this with the ConversationRelay `setup` message. The caller's number is turned into a short
   * one-way label and is never signed or stored.
   */
  call(setup: RelaySetup, hooks: { onRecord?: (r: TrailRecord) => void | Promise<void> } = {}): VernotCall {
    return new VernotCall(this, this.label(callerNumber(setup) || setup.callSid), hooks.onRecord, setup.callSid);
  }

  /**
   * Stamps a finished recording from Twilio's recording status callback (pass the parsed form body) as its own
   * bundle. Only with scope "everything" (or recordings switched on); otherwise returns null. Twilio sends it after
   * hang-up, so it is a second stamp for the call. Needs your Twilio credentials to download the media.
   * Required: `twilioSignature: { url, signature }` (the URL Twilio called and its `X-Twilio-Signature`), or the dev-only `unsafeSkipVerify: true`.
   * Or use `recordingCallback(line, { url, ... })`, which answers 401 for you.
   */
  recording(status: RecordingStatus, creds: { accountSid: string; authToken: string; format?: "wav" | "mp3"; fetch?: typeof fetch; maxBytes?: number; twilioSignature?: { url: string; signature: string | undefined }; unsafeSkipVerify?: boolean }): Promise<CallRecord | null> {
    try { requireTwilioSignature("line.recording", status, creds); } catch (e) { return Promise.reject(e); } // before the dedupe: a forged repeat gets nothing
    // Twilio retries a callback it thinks failed: the same RecordingSid is stamped once, and a repeat gets the first answer.
    const sid = String(status?.RecordingSid ?? "");
    const seen = status?.RecordingStatus === "completed" ? this.recordings.get(sid) : undefined;
    if (seen) return seen;
    const { twilioSignature: _t, ...rest } = creds;
    const p = stampRecording(status, { ...rest, unsafeSkipVerify: true, agent: this.o.agent, stamper: this.o.stamper, scope: this.o.stamp?.scope });
    if (/^RE[0-9a-f]{32}$/i.test(sid)) {
      this.recordings.set(sid, p);
      if (this.recordings.size > 1000) this.recordings.delete(this.recordings.keys().next().value!);
      p.catch(() => this.recordings.delete(sid)); // a failed download may be retried
    }
    return p;
  }
  private recordings = new Map<string, Promise<CallRecord | null>>();

  get peers() { return [publicRecord(this.o.agent), publicRecord(this.o.approver)]; }
  get keys() { return this.peers.map((k) => keyRecordToJson(k)); }
}

/** A Vernot Cloud stamper from env (`VERNOT_API_KEY`). Without a key: records are signed, not stamped. */
export async function cloudStamper(agent: VernotIdentity, agentId: string, env: Record<string, string | undefined> = process.env): Promise<{ stamper?: Stamper; note: string }> {
  const apiKey = env.VERNOT_API_KEY, apiUrl = env.VERNOT_API_URL ?? "https://api.vernot.dev";
  if (!apiKey) return { note: "VERNOT_API_KEY not set: records are signed but not stamped" };
  const reg = await registerAgentKey({ apiUrl, apiKey, identity: agent, agentId });
  if (reg.status === "failed") return { note: `key registration failed (${reg.error}); records are signed but not stamped` };
  return { stamper: new Stamper({ apiUrl, apiKey, signerPublicKey: agent.publicKey }), note: `stamping blind to ${apiUrl} (key ${reg.status})` };
}

export class VernotCall {
  readonly trail: Trail;
  private n = 0;
  private pending?: { key: string; wire: string; name: string; run: () => Promise<unknown>; challenge?: Challenge };
  private evidence: Closed["evidence"] = [];
  private closed?: Promise<Closed>;
  private gatedNames = new Set<string>();

  private readonly recorder: CallRecorder;

  constructor(private readonly line: VernotLine, readonly principal: string, onRecord?: (r: TrailRecord) => void | Promise<void>, readonly callSid = "call") {
    // Redactable: the signed messages hold salted digests of arguments and results, not the values.
    this.trail = new Trail({ identity: line.o.agent, peers: line.peers }, { redactable: true, stamper: line.o.stamper, stamp: "best_effort", onRecord });
    this.recorder = new CallRecorder(callSid, line.o.agent, line.o.stamper, line.o.stamp);
  }

  /** One finished spoken turn. Kept only when the stamp scope includes messages or transcripts. */
  say(speaker: Speaker, text: string): void { this.recorder.say(speaker, text); }

  /** The final transcript from your speech-to-text. Without one, the turns joined in order are used. */
  transcript(text: string): void { this.recorder.transcript(text); }

  /**
   * Pass every ConversationRelay message here. A final caller `prompt` (`last` not false) is kept as a caller turn.
   * The agent's words are yours to report with `say("agent", reply)`: ConversationRelay only sees them as streamed tokens.
   */
  relay(message: unknown): void {
    const m = message as { type?: unknown; voicePrompt?: unknown; last?: unknown } | null;
    if (m && m.type === "prompt" && typeof m.voicePrompt === "string" && m.last !== false) this.say("caller", m.voicePrompt);
  }

  /**
   * Wraps a tool so every call and result is signed into this call's trail. Same shape in, same shape
   * out for ungated tools, so it fits an LLM tool loop or a TAC `defineTool` implementation.
   */
  tool<P, R>(name: string, fn: (p: P) => R | Promise<R>, opts: ToolOptions = {}): (p: P) => Promise<Outcome<R>> {
    return async (params: P) => {
      const key = `${name}#${++this.n}`;
      const rec = await this.trail.call(key, name, params);
      const run = async () => fn(params);
      if (opts.approval) {
        this.gatedNames.add(name);
        this.pending = { key, wire: rec.wire_sha256, name, run };
        const proof = this.line.o.proof;
        if (!proof) return { status: "needs_confirmation" };
        try {
          this.pending.challenge = await proof.begin({ principal: this.principal, tool: name, wire: rec.wire_sha256, trail: this.trail.trailId });
        } catch (e) {
          const p = this.pending; this.pending = undefined;
          await this.sign(p, "denied", proof.method);
          return { status: "error", error: e instanceof Error ? e.message : String(e) };
        }
        return { status: "needs_confirmation", challenge: this.pending.challenge };
      }
      return this.finishTool(key, run);
    };
  }

  /**
   * The caller said yes: sign an approval naming the one pending call, then run it. With a `proof` on the
   * line, pass what the caller said (the code) and the proof is checked first; a passkey needs no answer.
   */
  async confirm(answer?: unknown): Promise<Outcome<unknown>> {
    const p = this.pending;
    if (!p) return { status: "error", error: "nothing_pending" };
    const proof = this.line.o.proof;
    let reasonSha256: string | undefined;
    if (proof && p.challenge) {
      const r = await proof.check(p.challenge.id, answer);
      if (!r.ok) {
        if (!r.final) return r.reason === "waiting" ? { status: "waiting", challenge: p.challenge } : { status: "refused", reason: r.reason, challenge: p.challenge };
        this.pending = undefined;
        await this.sign(p, "denied", proof.method); // a signed denial; the call stays unanswered, so it can never show as run
        return { status: "denied", reason: r.reason };
      }
      reasonSha256 = r.evidenceSha256;
      if (r.evidence !== undefined) this.evidence.push({ call: p.key, method: proof.method, evidence: r.evidence });
    }
    this.pending = undefined;
    await this.sign(p, "approved", proof?.method ?? "voice_confirmation", reasonSha256);
    return this.finishTool(p.key, p.run);
  }

  private async sign(p: NonNullable<VernotCall["pending"]>, decision: "approved" | "denied", method: string, reasonSha256?: string) {
    const approval = await signApproval(this.line.o.approver, {
      agent: this.line.o.agent.keyId, action: "mcp:tool:" + p.name, target: p.wire, decision,
      trail: this.trail.trailId, method, principal: this.principal, reasonSha256, ttlMs: this.line.o.approvalTtlMs ?? 5 * 60_000,
    });
    await this.trail.approval(p.key, approval);
  }

  /** The caller said no, or hung up on the question: the pending call is dropped and never runs. */
  deny(): void { this.pending = undefined; }

  private async finishTool(key: string, run: () => Promise<unknown>): Promise<Outcome<any>> {
    try {
      const result = await run();
      await this.trail.result(key, result);
      return { status: "done", result };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await this.trail.result(key, { error }, true);
      return { status: "error", error };
    }
  }

  /** At hang-up: closes the trail with a signed closing record and checks it. Safe to call twice. */
  close(): Promise<Closed> {
    return (this.closed ??= (async () => {
      await this.trail.seal();
      await this.trail.flush(); // stamps finish in the background; a record is kept once its stamp has
      const report = await verifyTrail(this.trail.records, this.line.peers, {
        requireSealed: true,
        approvals: { approvers: [this.line.o.approver.keyId], require: [...this.gatedNames] },
      });
      const shareable = redactTrail(this.trail.records), keys = this.line.keys;
      const id = await this.line.store.put({ report, records: shareable, keys, at: Date.now() });
      const o = this.line.o;
      const url = o.publicUrl ? `${o.publicUrl.replace(/\/+$/, "")}${o.basePath ?? "/r"}/${id}` : undefined;
      const record = this.recorder.recordsConversation ? await this.recorder.close() : undefined;
      return { report, shareable, keys, id, url, evidence: this.evidence, ...(record ? { record } : {}) };
    })());
  }
}
