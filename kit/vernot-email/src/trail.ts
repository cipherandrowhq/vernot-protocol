// SPDX-License-Identifier: Apache-2.0
import { Trail, verifyTrail, publicRecord, redactTrail, signApproval, keyRecordToJson, type HumanApproval, type VernotIdentity, type Stamper, type TrailRecord, type TrailReport, type KeyRecord } from "@vernotprotocol/sdk";
import { draftHash, diffHash, recipientsHash, recipientsOf, sha256, messageIdOf, plainTextOf, type Draft } from "./message";

export interface EmailTrailOptions {
  /** The agent that drafts and sends. Signs every record. */
  agent: VernotIdentity;
  /** Vernot Cloud stamping. Omit to sign without stamping. */
  stamper?: Stamper;
  /** Default "best_effort": a failed stamp never blocks the email. "required" fails the step instead. */
  stamp?: "best_effort" | "required" | "ends";
  /** Your id for the thread or the case. Signed into the draft record. */
  threadId?: string;
  /** What the trail is about: "email" (default), "slack", "teams" or your own. Names the signed steps `<channel>.draft`, `.review`, `.send`. */
  channel?: string;
}

export interface DraftMeta {
  /** Model name or id that wrote the draft (free text; signed as given). */
  model?: string;
  /** The prompt or context that produced it. Only its hash is signed. */
  prompt?: string;
  /** Recipients. Only a hash of the list is signed. */
  to?: string[];
  /** The inbound message (or thread text) the agent was shown. Only its hash is signed; the kit never reads or acts on it. */
  inbound?: string | Uint8Array;
}

export interface ReviewInput {
  /** The person's own key (or a key holding their grant). Must not be the agent's key. */
  approver: VernotIdentity;
  decision: "approved" | "denied";
  /** The AI's draft as it was. */
  draft: Draft;
  /** What the person approved: the draft as edited, or the same draft untouched. */
  final: Draft;
  /** Who, for readers (for example `mailto:jane@acme.com`). Not checked. */
  principal?: string;
  /** How they confirmed (`passkey`, `sso`, `click`). Not checked. */
  method?: string;
  /** Their note. Only its hash is signed. */
  note?: string;
  ttlMs?: number;
  /**
   * Make the approval some other way, for example behind a passkey check. Receives what `signApproval` would; must
   * return a `HumanApproval` for the same agent, action and target (the trail refuses it otherwise). Default: signs with `approver`.
   */
  sign?: (p: ApprovalParams) => Promise<HumanApproval>;
}

export interface ApprovalParams {
  approver: VernotIdentity; agent: string; action: string; target: string; decision: "approved" | "denied"; trail: string;
  principal?: string; method?: string; reason?: string; ttlMs: number;
}

export interface ProviderResult {
  /** `gmail`, `smtp` or your own label. */
  provider: string;
  /** The provider's own id for the message, when it gives one. */
  id?: string;
  /** Anything else the provider returned that you want kept (accepted and rejected addresses, the SMTP reply line). */
  detail?: Record<string, unknown>;
}

/** What `close()` returns. Keep `records` (private, with values) and `shareable` (no values) apart. */
export interface EmailRecord {
  report: TrailReport;
  /** Full records, with salted values. Give to an auditor you trust. */
  records: TrailRecord[];
  /** No values, no salts. Still verifies the chain, signatures, stamps and approval, but not the hash links between steps. */
  shareable: TrailRecord[];
  keys: unknown[];
}


/**
 * One signed, hash-chained trail per email: the AI's draft, the person's approval or edit, and the send, in
 * that order. Bodies and addresses never enter it, only SHA-256 hashes. Stamped by Vernot Cloud when you pass a stamper.
 *
 * It is a tamper-evident record of what was drafted, approved and sent. It does not prove the email was
 * delivered, read, or that anything in it is true.
 */
export class EmailTrail {
  readonly trail: Trail;
  private n = 0;
  private draftSha?: string;
  private approved?: { final_sha256: string; final: Draft };
  private reviewedThis = false;
  private sentOk = false;
  private peerKeys: KeyRecord[];
  readonly channel: string;
  private constructor(readonly o: EmailTrailOptions) {
    this.channel = o.channel ?? "email";
    this.peerKeys = [publicRecord(o.agent)];
    this.trail = new Trail({ identity: o.agent, peers: this.peerKeys }, { redactable: true, stamper: o.stamper, stamp: o.stamp ?? "best_effort" });
  }
  static start(o: EmailTrailOptions): EmailTrail { return new EmailTrail(o); }

  /** Public keys a checker needs besides the agent's: pass the approvers' `publicRecord`s to `verifyEmail`. */
  get agentKey(): KeyRecord { return this.peerKeys[0]; }

  /** Step 1: the AI wrote this draft. */
  async drafted(draft: Draft, meta: DraftMeta = {}): Promise<TrailRecord> {
    const key = `draft#${++this.n}`;
    this.draftSha = draftHash(draft);
    this.approved = undefined; this.reviewedThis = false; // a new draft needs its own approval
    await this.trail.call(key, `${this.channel}.draft`, {
      step: "draft", thread: this.o.threadId ?? null, draft_sha256: this.draftSha, model: meta.model ?? null,
      prompt_sha256: meta.prompt === undefined ? null : sha256(meta.prompt), inbound_sha256: meta.inbound === undefined ? null : sha256(meta.inbound), to_sha256: meta.to ? recipientsHash(meta.to) : null,
    });
    return this.trail.result(key, { recorded: true });
  }

  /**
   * Step 2: a person approved the draft as it was, approved an edited version, or denied it. The approval is
   * signed by the person's own key and names this exact review record; the record holds the hash of the diff
   * from the AI's draft to the final. A denial leaves the review unanswered, so nothing after it shows as approved.
   */
  async reviewed(r: ReviewInput): Promise<TrailRecord> {
    if (r.approver.keyId === this.o.agent.keyId) throw new TypeError("reviewed: the approver must be a person's key, not the agent's");
    if (this.reviewedThis) throw new TypeError("reviewed: this draft already has a review; draft again to ask for another");
    const key = `review#${++this.n}`;
    const draft_sha256 = draftHash(r.draft), final_sha256 = draftHash(r.final);
    if (this.draftSha && this.draftSha !== draft_sha256) throw new TypeError("reviewed: this draft is not the one recorded by drafted()");
    this.reviewedThis = true;
    const call = await this.trail.call(key, `${this.channel}.review`, {
      step: "review", draft_sha256, final_sha256, diff_sha256: diffHash(r.draft, r.final), edited: draft_sha256 !== final_sha256,
    });
    const p: ApprovalParams = {
      approver: r.approver, agent: this.o.agent.keyId, action: `mcp:tool:${this.channel}.review`, target: call.wire_sha256, decision: r.decision,
      trail: this.trail.trailId, principal: r.principal, method: r.method, reason: r.note, ttlMs: r.ttlMs ?? 15 * 60_000,
    };
    const a = r.sign ? await r.sign(p) : await signApproval(r.approver, { ...p, reason: p.reason });
    if (!this.peerKeys.some((k) => k.key_id === r.approver.keyId)) this.peerKeys.push(publicRecord(r.approver));
    const rec = await this.trail.approval(key, a);
    if (r.decision === "denied") return rec;
    this.approved = { final_sha256, final: r.final };
    await this.trail.result(key, { decision: r.decision });
    return rec;
  }

  /**
   * Step 3: signs what is about to be sent (the RFC 5322 bytes' hash and the Message-ID), runs `send`, then signs
   * what the provider answered. If `send` throws, the error is signed and rethrown. The record is signed before
   * the send, so a crash mid-send leaves a call with no result, which a checker reports.
   */
  async send(raw: string | Uint8Array, send: () => Promise<ProviderResult>, opts: { final?: Draft; to?: string[] } = {}): Promise<ProviderResult> {
    if (this.sentOk) throw new TypeError("send: this trail already sent its message");
    if (this.approved) this.checkAgainstApproval(raw, opts);
    const key = `send#${++this.n}`;
    const bytes = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
    await this.trail.call(key, `${this.channel}.send`, {
      step: "send", rfc5322_sha256: sha256(bytes), size: bytes.length, message_id: this.channel === "email" ? messageIdOf(raw) : null,
      final_sha256: opts.final ? draftHash(opts.final) : this.approved?.final_sha256 ?? null, to_sha256: opts.to ? recipientsHash(opts.to) : null,
    });
    try {
      const out = await send();
      await this.trail.result(key, { provider: out.provider, id: out.id ?? null, ...(out.detail ? { detail: out.detail } : {}) });
      this.sentOk = true;
      return out;
    } catch (e) {
      await this.trail.result(key, { error: e instanceof Error ? e.message : String(e) }, true);
      throw e;
    }
  }

  /** Refuses to hand over bytes that are not what the person approved: same final, same body, same recipients. */
  private checkAgainstApproval(raw: string | Uint8Array, opts: { final?: Draft; to?: string[] }): void {
    const ap = this.approved!;
    if (opts.final && draftHash(opts.final) !== ap.final_sha256) throw new TypeError("send: the final you passed is not the approved final");
    let text: string | null = null;
    if (this.channel === "email") text = plainTextOf(raw);
    else { try { const t = (JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8")) as { text?: unknown }).text; text = typeof t === "string" ? t : null; } catch { text = null; } }
    if (text !== null && text.replace(/\r\n/g, "\n") !== ap.final.text.replace(/\r\n/g, "\n")) throw new TypeError("send: the message body is not the approved final");
    if (this.channel === "email" && opts.to && recipientsHash(recipientsOf(raw)) !== recipientsHash(opts.to)) throw new TypeError("send: the message recipients are not the recipients you passed");
  }

  /** Seals and checks the trail. Never throws on a stamp failure. */
  async close(): Promise<EmailRecord> {
    await this.trail.seal();
    await this.trail.flush();
    const approvers = this.peerKeys.slice(1).map((k) => k.key_id);
    const report = await verifyTrail(this.trail.records, this.peerKeys, { requireSealed: true, approvals: { approvers, require: [`${this.channel}.review`] } });
    return { report, records: this.trail.records, shareable: redactTrail(this.trail.records), keys: this.peerKeys.map((k) => keyRecordToJson(k)) };
  }
}
