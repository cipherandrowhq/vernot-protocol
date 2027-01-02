/**
 * One-line VERNOT signing for A2A over JSON-RPC (spec 6.5).
 *
 * Client (any A2A client that takes a fetch function):
 *   const client = new A2AClient(url, { fetchImpl: vernotFetch({ identity, peers, to: agentKeyId }) });
 *
 * Server (any fetch-style handler: Workers, Hono, Bun, Deno, Next):
 *   export default { fetch: withVernotA2A(handler, { identity, peers }) };
 *
 * SendMessage / message/send requests are signed and verified; replies (a Message, or a
 * Task's status message and artifacts) are signed by the agent and checked by the client.
 * Streaming replies (message/stream, SendStreamingMessage) are signed event by event: each
 * signed item carries its position in the stream (and an artifact update its append and
 * lastChunk flags), so a dropped, repeated or reordered item is refused.
 *
 * Task reads (tasks/get, GetTask, tasks/resubscribe, SubscribeToTask) are how a client polls a
 * long task, so their results are signed too: the agent signs the task's status message and
 * artifacts to the caller of the send that made the task, in reply to that message. A client
 * that requires signatures refuses an unsigned or wrongly signed task read.
 */
import {
  A2A_META_KEY, VERNOT_SIGN_EXT, SIGN_EXT_HEADER, a2aMessageToVernot, bindA2AMessage, a2aArtifactToVernot, bindA2AArtifact,
  type A2AMessage, type A2AArtifact, type A2AStreamPosition,
} from "../a2aEnvelope";
import { vernot, freshId, type VernotConfig, type Vernot } from "../sdk";
import { checkMessageDelegation, type DelegationPolicy } from "../delegation";
import { checkGrantStatusSetting } from "../grantStatusDefault";

export const SEND_METHODS = new Set(["message/send", "SendMessage"]);
export const STREAM_METHODS = new Set(["message/stream", "SendStreamingMessage"]);
export const TASK_READ_METHODS = new Set(["tasks/get", "GetTask", "tasks/resubscribe", "SubscribeToTask"]);
export const VERNOT_ERROR_CODE = -32050;
/** Headers the server wrapper sets on a verified send: the signer's key_id and, when the key record has them, agent_id and owner. Never trusted from the caller. */
export const SIGNER_HEADERS = { keyId: "vernot-signer-key-id", agentId: "vernot-signer-agent-id", owner: "vernot-signer-owner" } as const;

/** Who a task's replies go to: the verified caller of the send that made it, and that message's id. */
interface TaskOwner { caller: string; inReplyTo: string }
/** Remembers the last `cap` tasks. Oldest entries go first. */
class TaskMap<T> {
  private m = new Map<string, T>();
  constructor(private readonly cap = 10_000) {}
  get(id: string) { return this.m.get(id); }
  set(id: string, v: T) {
    this.m.delete(id);
    this.m.set(id, v);
    if (this.m.size > this.cap) this.m.delete(this.m.keys().next().value as string);
  }
}

export interface A2AVernotOptions extends VernotConfig {
  /** Client side: the agent's signing key_id. Messages are addressed to it and replies must come from it. */
  to?: string;
  /** Server side: messages must carry a person's grant (spec 12.8) that allows `a2a:<type>`; caveats see `{ parts }`. */
  checkDelegation?: DelegationPolicy;
  /** Client side: extra metadata signed into each message sent. The binding keys (a2a_*, in_reply_to) win. */
  metadata?: Record<string, string>;
}

type Json = Record<string, unknown>;
type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
/** A vernotFetch. The third argument adds signed metadata to this one send (over `metadata`). */
export type VernotA2AFetch = (input: string | URL | Request, init?: RequestInit, call?: { metadata?: Record<string, string> }) => Promise<Response>;

/** Thrown inside a result walk to refuse the reply with a VERNOT reason. */
class Refused extends Error {
  constructor(readonly reason: string) { super(reason); }
}

const now = (v: Vernot) => new Date((v.config.now ?? Date.now)()).toISOString();

async function signMessage(v: Vernot, m: A2AMessage, to: string, inReplyTo?: string, stream?: A2AStreamPosition, fresh = false, extra?: Record<string, string>): Promise<A2AMessage> {
  const msg = await a2aMessageToVernot(m, { inReplyTo, timestamp: now(v), stream, ...(fresh ? { vernotId: freshId("msg") } : {}) });
  if (extra) msg.metadata = { ...extra, ...msg.metadata };
  const env = await v.sign(msg, to);
  const extensions = m.extensions?.includes(VERNOT_SIGN_EXT) ? m.extensions : [...(m.extensions ?? []), VERNOT_SIGN_EXT];
  return { ...m, extensions, metadata: { ...(m.metadata ?? {}), [A2A_META_KEY]: env } };
}

async function signArtifact(v: Vernot, a: A2AArtifact, taskId: string, to: string, inReplyTo: string, stream?: A2AStreamPosition): Promise<A2AArtifact> {
  const msg = await a2aArtifactToVernot(a, taskId, freshId("art"), { inReplyTo, timestamp: now(v), stream });
  const env = await v.sign(msg, to);
  const extensions = a.extensions?.includes(VERNOT_SIGN_EXT) ? a.extensions : [...(a.extensions ?? []), VERNOT_SIGN_EXT];
  return { ...a, extensions, metadata: { ...(a.metadata ?? {}), [A2A_META_KEY]: env } };
}

/** `answered`: the refusal is of a reply, so the other agent has already acted on the request. */
const rpcError = (id: unknown, reason: string, answered = false) =>
  ({ jsonrpc: "2.0", id: typeof id === "string" || typeof id === "number" ? id : null, error: {
    code: VERNOT_ERROR_CODE,
    message: `vernot: ${reason}${answered ? ". The request may have run: only its answer was refused. Check before you retry." : ""}`,
    data: { vernot: reason, ...(answered ? { may_have_run: true } : {}) },
  } });

const jsonResponse = (body: unknown, like?: Response) =>
  new Response(JSON.stringify(body), { status: like?.status ?? 200, headers: { "content-type": "application/json" } });

// ─── Walking a result ───────────────────────────────────────────────────────

/** What to do with each message and artifact of a reply. `flags` is set for an artifact update. */
interface Hooks {
  message(m: A2AMessage, taskId?: string): Promise<A2AMessage>;
  artifact(a: A2AArtifact, taskId: string, flags?: { append?: boolean; lastChunk?: boolean }): Promise<A2AArtifact>;
  /** A result that is none of the known shapes. The client refuses it when signatures are required. */
  unknown?(result: unknown): unknown;
  /** Remove a task's unsigned `history` (client, when signatures are required). */
  dropHistory?: boolean;
}

/** An object or array comes first, after any spaces and comments (a JSON5 or YAML reader skips those). */
function startsLikeJson(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const end = s[i] === "#" || s.startsWith("//", i) ? "\n" : s.startsWith("/*", i) ? "*/" : "";
    if (end) {
      const at = s.indexOf(end, end === "*/" ? i + 2 : i);
      if (at < 0) return false;
      i = at + end.length - 1;
    } else if (!/[\s\0\ufeff\ufffd]/.test(s[i]!)) return s[i] === "{" || s[i] === "[";
  }
  return false;
}

const isObj = (x: unknown): x is Json => !!x && typeof x === "object" && !Array.isArray(x);
const flag = (x: unknown) => (typeof x === "boolean" ? x : undefined);

async function mapTask(t: Json, h: Hooks): Promise<Json> {
  const out: Json = { ...t };
  // History is not signed (spec 6.5); a client that requires signatures drops it.
  if (h.dropHistory) delete out.history;
  if (Array.isArray(t.artifacts)) {
    const arts: A2AArtifact[] = [];
    for (const a of t.artifacts as A2AArtifact[]) arts.push(await h.artifact(a, String(t.id)));
    out.artifacts = arts;
  }
  const st = t.status;
  if (isObj(st) && isObj(st.message)) out.status = { ...st, message: await h.message(st.message as unknown as A2AMessage, String(t.id)) };
  return out;
}

async function mapStatusUpdate(u: Json, h: Hooks): Promise<Json> {
  const st = u.status;
  return isObj(st) && isObj(st.message) ? { ...u, status: { ...st, message: await h.message(st.message as unknown as A2AMessage, typeof u.taskId === "string" ? u.taskId : undefined) } } : u;
}

async function mapArtifactUpdate(u: Json, h: Hooks): Promise<Json> {
  if (!isObj(u.artifact)) throw new Refused("invalid_message");
  const a = await h.artifact(u.artifact as unknown as A2AArtifact, String(u.taskId), { append: flag(u.append), lastChunk: flag(u.lastChunk) });
  return { ...u, artifact: a };
}

const V1_KEYS = ["message", "task", "statusUpdate", "artifactUpdate"] as const;
const V03_KINDS = new Set(["message", "task", "status-update", "artifact-update"]);

/**
 * Applies the hooks to every message and artifact of a JSON-RPC result, for the A2A 0.3
 * shapes (kind: message, task, status-update, artifact-update) and the 1.0 shapes
 * ({ message }, { task }, { statusUpdate }, { artifactUpdate }). A result must be exactly one
 * shape: a 1.0 wrapper has no other members, and a 0.3 result carries no 1.0 key. Anything
 * else goes to `unknown`, so a decoy member can never stand in for the payload a client reads.
 */
async function mapResult(result: unknown, h: Hooks): Promise<unknown> {
  const unknown = () => (h.unknown ? h.unknown(result) : result);
  if (!isObj(result)) return unknown();
  const r = result;
  const keys = Object.keys(r);
  const v1 = V1_KEYS.filter((k) => k in r);
  if (v1.length > 0) {
    if (v1.length !== 1 || keys.length !== 1 || !isObj(r[v1[0]])) return unknown();
    const k = v1[0];
    const inner = r[k] as Json;
    if (k === "message") return { message: await h.message(inner as unknown as A2AMessage) };
    if (k === "task") return { task: await mapTask(inner, h) };
    if (k === "statusUpdate") return { statusUpdate: await mapStatusUpdate(inner, h) };
    return { artifactUpdate: await mapArtifactUpdate(inner, h) };
  }
  if (r.kind !== undefined) {
    if (typeof r.kind !== "string" || !V03_KINDS.has(r.kind)) return unknown();
    if (r.kind === "status-update") return await mapStatusUpdate(r, h);
    if (r.kind === "artifact-update") return await mapArtifactUpdate(r, h);
    if (r.kind === "message") return typeof r.messageId === "string" ? await h.message(r as unknown as A2AMessage) : unknown();
    return isObj(r.status) && typeof r.id === "string" ? await mapTask(r, h) : unknown();
  }
  if (typeof r.messageId === "string") return isObj(r.status) ? unknown() : await h.message(r as unknown as A2AMessage);
  if (isObj(r.status) && typeof r.id === "string") return await mapTask(r, h);
  return unknown();
}

/** The task ids a result names (a task, a task update, or a message inside a task), any A2A version. */
function taskIdsOf(result: unknown): string[] {
  if (!isObj(result)) return [];
  const ids = new Set<string>();
  const add = (x: unknown) => { if (typeof x === "string" && x) ids.add(x); };
  for (const r of [result, result.task, result.statusUpdate, result.artifactUpdate, result.message]) {
    if (!isObj(r)) continue;
    add(r.taskId);
    if (isObj(r.status)) add(r.id);
  }
  return [...ids];
}

// ─── Server-sent events ─────────────────────────────────────────────────────

/** The blocks of an SSE body (CRLF normalised), without their blank-line separators. */
async function* sseBlocks(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const dec = new TextDecoder();
  const reader = body.getReader();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf = (buf + dec.decode(value, { stream: true })).replace(/\r\n/g, "\n");
      for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
        yield buf.slice(0, i);
        buf = buf.slice(i + 2);
      }
    }
    buf = (buf + dec.decode()).replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
    if (buf) yield buf;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** The JSON of a block's `data:` lines and its other lines, or null for a block with no data. */
function blockData(block: string): { json: unknown; other: string[] } | null {
  const lines = block.split("\n");
  const data = lines.filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, ""));
  if (data.length === 0) return null;
  let json: unknown;
  try { json = JSON.parse(data.join("\n")); } catch { json = undefined; }
  return { json, other: lines.filter((l) => !l.startsWith("data:")) };
}

const withData = (other: string[], json: unknown) => [...other, `data: ${JSON.stringify(json)}`].join("\n") + "\n\n";

function toStream(gen: AsyncGenerator<string>): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      const r = await gen.next();
      if (r.done) ctrl.close();
      else ctrl.enqueue(enc.encode(r.value));
    },
    async cancel() { await gen.return(undefined); },
  });
}

/**
 * Client: checks each event. `check` returns the event to pass on, and `stop` to end the
 * stream after it. `onEnd` may add one last event when the agent's stream closes.
 */
async function* checkSse(body: ReadableStream<Uint8Array>, check: (json: unknown) => Promise<{ out: unknown; stop?: boolean }>, onEnd: () => unknown): AsyncGenerator<string> {
  for await (const block of sseBlocks(body)) {
    const d = blockData(block);
    if (!d) { yield block + "\n\n"; continue; }
    const r = await check(d.json);
    yield withData(d.other, r.out);
    if (r.stop) return;
  }
  const extra = onEnd();
  if (extra !== undefined) yield `data: ${JSON.stringify(extra)}\n\n`;
}

/**
 * Server: signs each event. An event that carries signed items is held until the next one
 * arrives (or the stream closes), so the last signed item can be marked as the end (spec 6.5).
 * Events without signed items keep their place behind it.
 */
async function* signSse(body: ReadableStream<Uint8Array>, count: (json: Json) => Promise<number>, sign: (json: Json, endAt: number | null) => Promise<unknown>): AsyncGenerator<string> {
  let head: { other: string[]; json: Json; n: number } | null = null;
  let held: string[] = [];
  for await (const block of sseBlocks(body)) {
    const d = blockData(block);
    const n = d && isObj(d.json) ? await count(d.json) : 0;
    if (n === 0) {
      if (head) held.push(block + "\n\n");
      else yield block + "\n\n";
      continue;
    }
    if (head) {
      yield withData(head.other, await sign(head.json, null));
      yield* held;
      held = [];
    }
    head = { other: d!.other, json: d!.json as Json, n };
  }
  if (head) {
    yield withData(head.other, await sign(head.json, head.n - 1));
    yield* held;
  }
}

const isSse = (res: Response) => (res.headers.get("content-type") ?? "").includes("text/event-stream");
const isJson = (res: Response) => (res.headers.get("content-type") ?? "").includes("json");
const sseResponse = (stream: ReadableStream<Uint8Array>, like: Response) =>
  new Response(stream, { status: like.status, headers: like.headers });

/** How many messages and artifacts an event carries: the items the server will sign. */
async function countItems(body: Json): Promise<number> {
  if (body.error || body.result === undefined) return 0;
  let n = 0;
  try {
    await mapResult(body.result, { message: async (m) => (n++, m), artifact: async (x) => (n++, x) });
  } catch {
    return 0;
  }
  return n;
}

// ─── Client ─────────────────────────────────────────────────────────────────

/** Client side: a fetch that signs outgoing A2A messages and verifies the agent's replies. */
export function vernotFetch(opts: A2AVernotOptions, fetchImpl: FetchFn = fetch): VernotA2AFetch {
  if (!opts.to) throw new TypeError("vernotFetch: set `to` to the agent's signing key_id");
  const v = vernot(opts);
  const to = opts.to;
  const require = opts.requireSigned !== false;
  // taskId -> id of the signed send that made it, so a later task read is checked against it.
  const tasks = new TaskMap<string>();
  return async (input, init, call) => {
    const text = typeof init?.body === "string" ? init.body : null;
    let req: Json | null = null;
    try { req = text ? JSON.parse(text) : null; } catch { req = null; }
    const method = typeof req?.method === "string" ? req.method : "";
    const params = req?.params as Json | undefined;
    const isSend = (SEND_METHODS.has(method) || STREAM_METHODS.has(method)) && !!params?.message;
    const isRead = TASK_READ_METHODS.has(method);
    if (!req || !(isSend || isRead)) return fetchImpl(input, init);

    let sentId: string | undefined;
    let res: Response;
    if (isSend) {
      const sent = params!.message as A2AMessage;
      const extra = call?.metadata ? { ...opts.metadata, ...call.metadata } : opts.metadata;
      const signed = await signMessage(v, { ...sent, messageId: sent.messageId || freshId("msg") }, to, undefined, undefined, false, extra);
      sentId = signed.messageId;
      const headers = new Headers(init?.headers);
      headers.set("A2A-Extensions", SIGN_EXT_HEADER);
      res = await fetchImpl(input, { ...init, headers, body: JSON.stringify({ ...req, params: { ...params, message: signed } }) });
    } else {
      res = await fetchImpl(input, init);
    }
    // A send reply answers the message just sent. A task read answers the send that made the
    // task: the one remembered here, or else the one the agent signed (it is addressed to us).
    const replyTo = (taskId: string | undefined, verified: { metadata: Record<string, unknown> }) => {
      if (sentId !== undefined) {
        if (taskId) tasks.set(taskId, sentId);
        return sentId;
      }
      const signedReply = verified.metadata.in_reply_to;
      const known = taskId ? tasks.get(taskId) : undefined;
      if (typeof signedReply !== "string" || (known !== undefined && known !== signedReply)) throw new Refused("binding_mismatch");
      return signedReply;
    };

    // One counter per response: stream items must arrive as 0, 1, 2, ...
    let seq = 0;
    let ended = false;
    let signedSeen = false;
    const streaming = STREAM_METHODS.has(method) || method === "tasks/resubscribe" || method === "SubscribeToTask";
    const check = async (env: unknown) => {
      const r = await v.verify(env, { anySender: true });
      if (!r.verified) throw new Refused(r.rejectReason ?? "bad_signature");
      return { r, signer: { keyId: r.keyId, agentId: r.agentId, owner: r.owner }, expected: { keyIds: [to] } };
    };
    // The position the client expects next. The end mark is read from the signed metadata,
    // since it has no plain counterpart; nothing signed may follow it.
    const position = (verified: { metadata: Record<string, unknown> }, flags?: { append?: boolean; lastChunk?: boolean }) => {
      if (!streaming) return undefined;
      if (ended) throw new Refused("binding_mismatch");
      const end = verified.metadata.a2a_stream_end === "true";
      return { seq: seq++, ...(flags ?? {}), ...(end ? { end } : {}) };
    };
    const hooks: Hooks = {
      async message(m, taskId) {
        const env = m.metadata?.[A2A_META_KEY];
        if (env === undefined) { if (require) throw new Refused("signature_required"); return m; }
        const c = await check(env);
        const stream = position(c.r.msg);
        const inReplyTo = replyTo(m.taskId ?? taskId, c.r.msg);
        const b = await bindA2AMessage(m, c.r.msg, c.r.envelopeFormat ?? "NQ2", { inReplyTo, signer: c.signer, expected: c.expected, stream });
        if (!b.ok) throw new Refused(b.reason);
        signedSeen = true;
        if (stream?.end) ended = true;
        return { ...m, parts: b.parts };
      },
      async artifact(a, taskId, flags) {
        const env = a.metadata?.[A2A_META_KEY];
        if (env === undefined) { if (require) throw new Refused("signature_required"); return a; }
        const c = await check(env);
        const stream = position(c.r.msg, flags);
        const inReplyTo = replyTo(taskId, c.r.msg);
        const b = await bindA2AArtifact(a, taskId, c.r.msg, c.r.envelopeFormat ?? "NQ2", { inReplyTo, signer: c.signer, expected: c.expected, stream });
        if (!b.ok) throw new Refused(b.reason);
        signedSeen = true;
        if (stream?.end) ended = true;
        return { ...a, parts: b.parts };
      },
      unknown(result) {
        if (require) throw new Refused("signature_required");
        return result;
      },
    };
    const walk = async (body: Json): Promise<{ out: unknown; stop?: boolean }> => {
      if (body.error || body.result === undefined) return { out: body };
      try {
        // History is not signed, so a client that requires signatures drops it (spec 6.5).
        const result = await mapResult(body.result, { ...hooks, dropHistory: require });
        return { out: { ...body, result } };
      } catch (e) {
        if (e instanceof Refused) return { out: rpcError(body.id, e.reason, true), stop: true };
        return { out: rpcError(body.id, "invalid_message", true), stop: true };
      }
    };

    if (streaming && isSse(res) && res.body) {
      return sseResponse(toStream(checkSse(res.body, async (json) => {
        if (!isObj(json)) return { out: rpcError(req!.id, "invalid_message", true), stop: true };
        return walk(json);
      }, () => {
        // A signed stream must end with its end mark: otherwise it was cut short.
        if (ended) return undefined;
        if (signedSeen) return rpcError(req!.id, "truncated", true);
        return require ? rpcError(req!.id, "signature_required", true) : undefined;
      })), res);
    }
    if (!isJson(res)) {
      // A send reply that is neither JSON nor a stream cannot be checked.
      if (!require) return res;
      void res.body?.cancel().catch(() => {});
      return jsonResponse(rpcError(req.id, "signature_required", true), res);
    }
    const body = (await res.json()) as Json;
    return jsonResponse((await walk(body)).out, res);
  };
}

// ─── Server ─────────────────────────────────────────────────────────────────

/** Server side: verifies incoming A2A messages and signs the agent's replies, streamed or not. */
export function withVernotA2A(handler: (req: Request) => Promise<Response> | Response, opts: A2AVernotOptions): (req: Request) => Promise<Response> {
  checkGrantStatusSetting(opts.checkDelegation?.grantStatus);
  const v = vernot(opts);
  const require = opts.requireSigned !== false;
  // taskId -> the verified caller of the send that made the task, so task reads are signed to them.
  const tasks = new TaskMap<TaskOwner>();
  // Signs a reply's items. `owner` names who an item goes to; an item with no owner is left unsigned.
  // endAt: the index, within this event, of the stream's last signed item (spec 6.5).
  // fresh: sign a message under a new VERNOT id (task reads re-sign a status message the caller may already hold).
  const signer = (owner: (taskId?: string) => TaskOwner | undefined, streaming: boolean, seen?: (taskId: string) => void, fresh = false) => {
    let seq = 0;
    const hooksFor = (endAt: number | null): Hooks => {
      let i = 0;
      const pos = (flags?: { append?: boolean; lastChunk?: boolean }) => {
        if (!streaming) return undefined;
        const end = i++ === endAt;
        return { seq: seq++, ...(flags ?? {}), ...(end ? { end } : {}) };
      };
      return {
        message: async (msg, taskId) => { const o = owner(msg.taskId ?? taskId); return o ? signMessage(v, msg, o.caller, o.inReplyTo, pos(), fresh) : msg; },
        artifact: async (a, taskId, flags) => { const o = owner(taskId); return o ? signArtifact(v, a, taskId, o.caller, o.inReplyTo, pos(flags)) : a; },
      };
    };
    return async (body: Json, endAt: number | null = null) => {
      if (body.error || body.result === undefined) return body;
      if (seen) for (const id of taskIdsOf(body.result)) seen(id);
      return { ...body, result: await mapResult(body.result, hooksFor(endAt)) };
    };
  };
  const signReply = async (res: Response, sign: (body: Json, endAt?: number | null) => Promise<unknown>, streaming: boolean) => {
    if (streaming && isSse(res) && res.body) return sseResponse(toStream(signSse(res.body, countItems, sign)), res);
    if (!isJson(res)) return res;
    return jsonResponse(await sign((await res.json()) as Json), res);
  };
  return async (request) => {
    if (request.method !== "POST") {
      const headers = new Headers(request.headers);
      for (const h of Object.values(SIGNER_HEADERS)) headers.delete(h);
      return handler(new Request(request, { headers }));
    }
    // Every POST body is read, whatever its Content-Type says: an agent may parse JSON without checking it.
    const raw = await request.arrayBuffer();
    const text = new TextDecoder().decode(raw);
    let parsed: unknown, judged = "";
    // Written again here too: JSON nested too deep can be read but not written.
    try { parsed = JSON.parse(text); judged = JSON.stringify(parsed); } catch { parsed = undefined; }
    // The signer headers are only ever set here, after a signature verifies; a caller's copies are removed.
    const rebuild = (body: string | ArrayBuffer, signer?: { keyId: string; agentId?: string; owner?: string }) => {
      const headers = new Headers(request.headers);
      for (const h of Object.values(SIGNER_HEADERS)) headers.delete(h);
      if (signer) {
        headers.set(SIGNER_HEADERS.keyId, signer.keyId);
        if (signer.agentId) headers.set(SIGNER_HEADERS.agentId, signer.agentId);
        if (signer.owner) headers.set(SIGNER_HEADERS.owner, signer.owner);
      }
      return new Request(request.url, { method: "POST", headers, body });
    };
    // Starts like JSON but can't be read here: a more lenient reader in the agent could find a send in it.
    if (parsed === undefined && require && startsLikeJson(text)) return jsonResponse(rpcError(null, "invalid_message"));
    // Not JSON: it cannot be a JSON-RPC send, so it goes on byte for byte.
    if (parsed === undefined) return handler(rebuild(raw));
    const isSend = (x: unknown) => isObj(x) && typeof x.method === "string" && (SEND_METHODS.has(x.method) || STREAM_METHODS.has(x.method));
    // A batch is never signed as a whole, so a send inside one is refused.
    if (Array.isArray(parsed) && parsed.some(isSend) && require) return jsonResponse(rpcError(null, "signature_required"));
    const req: Json | null = isObj(parsed) ? parsed : null;
    const method = typeof req?.method === "string" ? req.method : "";
    const params = req?.params as Json | undefined;
    // A task read is passed on, and the task it returns is signed to the caller of the send that made it.
    if (req && TASK_READ_METHODS.has(method)) {
      const res = await handler(rebuild(judged));
      const streaming = method === "tasks/resubscribe" || method === "SubscribeToTask";
      return signReply(res, signer((id) => (id ? tasks.get(id) : undefined), streaming, undefined, true), streaming);
    }
    // Other methods pass, as the JSON that was judged here (one parse, so no second reading of the raw text).
    if (!req || !isSend(req)) return handler(rebuild(judged));
    if (!isObj(params) || !isObj(params.message)) {
      if (require) return jsonResponse(rpcError(req.id, "signature_required"));
      return handler(rebuild(judged));
    }

    const m = params.message as unknown as A2AMessage;
    const env = m.metadata?.[A2A_META_KEY];
    if (env === undefined) {
      if (require) return jsonResponse(rpcError(req.id, "signature_required"));
      return handler(rebuild(judged));
    }
    const r = await v.verify(env, { anySender: true });
    if (!r.verified) return jsonResponse(rpcError(req.id, r.rejectReason ?? "bad_signature"));
    const b = await bindA2AMessage(m, r.msg, r.envelopeFormat ?? "NQ2");
    if (!b.ok) return jsonResponse(rpcError(req.id, b.reason));
    if (opts.checkDelegation) {
      const d = await checkMessageDelegation(r.msg, r.keyId, { action: `a2a:${r.msg.type}`, args: { parts: b.parts }, recipient: v.config.identity.keyId }, {
        resolver: v.resolver, trustedRoots: opts.checkDelegation.trustedRoots, required: opts.checkDelegation.required !== false, at: (opts.now ?? Date.now)(),
        grantStatus: opts.checkDelegation.grantStatus, ledger: opts.checkDelegation.ledger,
      });
      if (!d.ok) return jsonResponse(rpcError(req.id, d.reason));
    }
    // The agent acts on the signed parts.
    const res = await handler(rebuild(JSON.stringify({ ...req, params: { ...params, message: { ...m, parts: b.parts } } }),
      { keyId: r.keyId, agentId: r.agentId ?? undefined, owner: r.owner ?? undefined }));

    // Every item of a send reply goes to the caller; the tasks it names are remembered for task reads.
    const owner: TaskOwner = { caller: r.keyId, inReplyTo: m.messageId };
    const streaming = STREAM_METHODS.has(method);
    return signReply(res, signer(() => owner, streaming, (id) => tasks.set(id, owner)), streaming);
  };
}
