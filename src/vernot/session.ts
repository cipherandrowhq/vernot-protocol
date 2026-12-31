/**
 * Session stamps: two stamps cover a whole session or stream. start() signs an opening message;
 * add() hash chains each message the session sends or receives, locally and with no network;
 * end() signs a closing message naming the message count and the chain head. The opening and
 * closing messages are stamped beside the agent, so the loop never waits on the service.
 * verifySession checks a list of messages against them: a changed, missing, added or reordered
 * message changes the head and fails.
 *
 * Chain: h0 = SHA-256(opening wire); h(i) = SHA-256(h(i-1) || SHA-256(message i bytes)).
 * Message bytes are the binary wire, or the JCS of a readable signed JSON (SJ1) envelope.
 * verifySession proves which messages the session held; verify each message's own signature as usual.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { vernot as makeVernot, freshId, type Vernot, type VernotConfig, type AnyEnvelope } from "./sdk";
import { jcs, fromEnvelope, fromB64url } from "./mcpEnvelope";
import { isSignedJ, verifySignedJ } from "./signedJ";
import { verifyVernot, StaticKeyResolver, type KeyRecord, type KeyResolver } from "./verifier";
import { bytesToHex } from "./codebook";
import { stampAndWait, type Stamper, type StampOutcome } from "./stampQueue";
import { verifyReceipt, type Receipt, type ReceiptVerifyOptions } from "./receipts/attestation";

export const SESSION_KEY = "vernot_session";

/** A message in a session: its wire bytes, its envelope, or the envelope's base64url wire. */
export type SessionMessage = Uint8Array | string | AnyEnvelope;

export interface SessionStamp { status: string; receipt?: unknown; id?: string; reason?: string }

/** What a verifier needs besides the messages. Plain JSON: save it beside the session. */
export interface SessionProof {
  session: string;
  start: AnyEnvelope;
  end: AnyEnvelope;
  /** Messages chained between start and end. */
  count: number;
  /** Hex chain head after the last message. */
  head: string;
  /** Stamp outcomes; set once flush() has waited for them. */
  startStamp?: SessionStamp;
  endStamp?: SessionStamp;
}

export interface SessionStamperOptions {
  /** Stamp the opening and closing messages. Needs the binary format. */
  stamper?: Stamper;
  /** Who the opening and closing messages are addressed to. Default: the agent's own key_id. */
  to?: string;
  sessionId?: string;
}

const te = new TextEncoder();

function messageBytes(x: SessionMessage): Uint8Array {
  if (x instanceof Uint8Array) return x;
  if (typeof x === "string") return fromB64url(x);
  return isSignedJ(x) ? te.encode(jcs(x)) : fromEnvelope(x);
}

function step(h: Uint8Array, msg: Uint8Array): Uint8Array {
  const buf = new Uint8Array(64);
  buf.set(h, 0);
  buf.set(sha256(msg), 32);
  return sha256(buf);
}

/** The chain head over `messages`, starting from the opening message's bytes. */
export function sessionHead(start: SessionMessage, messages: Iterable<SessionMessage>): string {
  let h: Uint8Array = sha256(messageBytes(start));
  for (const m of messages) h = step(h, messageBytes(m));
  return bytesToHex(h);
}

export class SessionStamper {
  readonly v: Vernot;
  readonly to: string;
  readonly sessionId: string;
  readonly stamper?: Stamper;
  private startEnv?: AnyEnvelope;
  private h?: Uint8Array;
  private count = 0;
  private proof?: SessionProof;
  private ending = false;
  private starting = false;
  private startStamp?: Promise<SessionStamp>;
  private endStamp?: Promise<SessionStamp>;

  constructor(v: Vernot | VernotConfig, opts: SessionStamperOptions = {}) {
    this.v = "sign" in v ? v : makeVernot(v);
    this.to = opts.to ?? this.v.config.identity.keyId;
    this.sessionId = opts.sessionId ?? freshId("session");
    this.stamper = opts.stamper;
    if (opts.stamper && (this.v.config.format ?? "binary") !== "binary") throw new TypeError("stamping needs the binary format");
  }

  /** Signs the opening message and starts its stamp in the background. */
  async start(): Promise<AnyEnvelope> {
    if (this.starting) throw new Error("session_started: start() was already called");
    this.starting = true;
    let env: AnyEnvelope;
    try { env = await this.sign("task_update", { [SESSION_KEY]: this.sessionId, part: "start" }); }
    catch (e) { this.starting = false; throw e; }
    this.startEnv = env;
    this.h = sha256(messageBytes(env));
    this.startStamp = this.stampBg(env);
    return env;
  }

  /** Chains one message. Local hashing only; call it in the order the messages were sent or received. */
  add(msg: SessionMessage): void {
    if (!this.h) throw new Error("session_not_started: call start() first");
    if (this.ending) throw new Error("session_ended: this session was ended; start a new one");
    this.h = step(this.h, messageBytes(msg));
    this.count++;
  }

  /** Signs the closing message (count and head) and starts its stamp in the background. */
  async end(): Promise<SessionProof> {
    if (!this.h || !this.startEnv) throw new Error("session_not_started: call start() first");
    if (this.ending) throw new Error("session_ended: end() was already called");
    this.ending = true;
    const head = bytesToHex(this.h), count = this.count;
    let end: AnyEnvelope;
    try { end = await this.sign("task_result", { [SESSION_KEY]: this.sessionId, part: "end", count, head }); }
    catch (e) { this.ending = false; throw e; }
    const proof: SessionProof = { session: this.sessionId, start: this.startEnv, end, count, head };
    this.proof = proof;
    this.endStamp = this.stampBg(end);
    return proof;
  }

  /** Waits for both stamps and returns the proof with their outcomes. */
  async flush(): Promise<SessionProof> {
    if (!this.proof) throw new Error("session_open: call end() first");
    const [s, e] = await Promise.all([this.startStamp, this.endStamp]);
    if (s) this.proof.startStamp = s;
    if (e) this.proof.endStamp = e;
    return this.proof;
  }

  private sign(type: string, body: Record<string, unknown>): Promise<AnyEnvelope> {
    return this.v.sign({
      id: freshId("sess"), type, content: jcs(body), confidence: null,
      timestamp: new Date(this.v.config.now?.() ?? Date.now()).toISOString(), signature: "", metadata: {},
    }, this.to);
  }

  private stampBg(env: AnyEnvelope): Promise<SessionStamp> | undefined {
    if (!this.stamper) return undefined;
    // Not awaited here: the caller's loop goes on while the stamp is sent.
    return stampAndWait(this.stamper, messageBytes(env), { signerPublicKey: this.v.config.identity.publicKey, evenIfDown: true })
      .then(stampJson, (e: Error) => ({ status: "error", reason: e.message }));
  }
}

function stampJson(out: StampOutcome): SessionStamp {
  switch (out.status) {
    case "stamped": return { status: out.status, receipt: out.receipt };
    case "pending": return { status: out.status, id: out.id, reason: out.reason };
    case "rejected": return { status: out.status, reason: out.reason };
    case "cap_reached": return { status: out.status, reason: out.message ?? "cap_reached" };
    case "queue_full": return { status: out.status, id: out.id };
  }
}

export interface VerifySessionOptions {
  /** Check the stamps' receipts with these settings, and judge the key at their trusted time. */
  receipts?: Omit<ReceiptVerifyOptions, "signerResolver" | "skipSignerCheck">;
  /** With `receipts`: both the opening and closing message must carry a receipt that verifies. */
  requireStamps?: boolean;
  /** Who the opening and closing messages were addressed to. Default: the signer itself. */
  to?: string;
}

export interface SessionReport {
  ok: boolean;
  problems: string[];
  signer: string;
  count: number;
  head: string;
  /** Trusted times of the verified receipts, when checked. */
  startTime?: string;
  endTime?: string;
}

/** Checks the opening and closing signatures, the chain over `messages`, and (optionally) both receipts. */
export async function verifySession(proof: SessionProof, messages: SessionMessage[], peers: KeyRecord[] | KeyResolver, opts: VerifySessionOptions = {}): Promise<SessionReport> {
  const resolver = Array.isArray(peers) ? new StaticKeyResolver(peers) : peers;
  const rep: SessionReport = { ok: false, problems: [], signer: "", count: messages.length, head: "" };
  const times: (string | undefined)[] = [];
  const bodies: Record<string, unknown>[] = [];
  for (const [part, env, stamp] of [["start", proof?.start, proof?.startStamp], ["end", proof?.end, proof?.endStamp]] as const) {
    let wire: Uint8Array;
    try { wire = messageBytes(env as AnyEnvelope); } catch { rep.problems.push(`${part}: unreadable envelope`); return rep; }
    let trustedTime: string | undefined;
    if (opts.receipts && stamp?.receipt !== undefined) {
      let rv: Awaited<ReturnType<typeof verifyReceipt>>;
      try { rv = await verifyReceipt(stamp.receipt as Receipt, wire, { ...opts.receipts, signerResolver: resolver }); }
      catch { rv = { ok: false, reason: "invalid_message" }; }
      if (!rv.ok) { rep.problems.push(`${part}: receipt ${rv.reason}`); return rep; }
      trustedTime = rv.trustedTime;
    } else if (opts.receipts && opts.requireStamps) rep.problems.push(`${part}: no receipt`);
    times.push(trustedTime);
    const keyId = (env as { key_id?: string })?.key_id ?? "";
    const vo = { mode: "archive" as const, resolver, recipientKeyIds: [opts.to ?? keyId], ...(trustedTime ? { trustedTime } : {}) };
    const r = isSignedJ(env) ? await verifySignedJ(env, vo) : await verifyVernot(wire, vo);
    if (!r.verified) { rep.problems.push(`${part}: ${r.rejectReason ?? "not verified"}`); return rep; }
    rep.signer ||= r.keyId;
    if (r.keyId !== rep.signer) rep.problems.push(`${part}: signed by a different key`);
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(r.msg.content) as Record<string, unknown>; } catch { /* checked below */ }
    if (body[SESSION_KEY] !== proof.session || body.part !== part) rep.problems.push(`${part}: not this session's ${part} message`);
    bodies.push(body);
  }
  if (opts.requireStamps && !opts.receipts) rep.problems.push("requireStamps needs receipts settings to check the stamps");
  [rep.startTime, rep.endTime] = times;
  rep.head = sessionHead(proof.start, messages);
  const end = bodies[1];
  if (end.count !== messages.length) rep.problems.push(`the closing message names ${String(end.count)} messages, ${messages.length} given`);
  if (end.head !== rep.head) rep.problems.push("chain head does not match the closing message: a message was changed, removed, added or reordered");
  rep.ok = rep.problems.length === 0;
  return rep;
}
