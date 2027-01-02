/**
 * One-line VERNOT signing for any MCP SDK client or server (spec 6.4), for tools/call,
 * tools/list and resources/read:
 *
 *   await client.connect(withVernot(transport, { identity, peers, to: serverKeyId }));
 *   await server.connect(withVernot(transport, { identity, peers }));
 *
 * The wrapper sits on the transport, so tool code does not change. Outgoing tools/call
 * requests and their results are signed; incoming ones are verified and bound, and the
 * tool runs with the signed arguments. Anything that fails is answered with a JSON-RPC
 * error and never reaches the tool or the caller.
 */
import type { VernotJ } from "../core";
import {
  MCP_META_KEY, isMetaObject, unsignedMcpMeta as unsignedMeta, jcs, signedContent, toolCallMessage, bindToolCall, bindToolResultChecked, type ToolCallParams, type ToolResult,
  RESOURCE_READ_METHOD, resourceReadMessage, bindResourceRead, resourceResultMessage, bindResourceResultChecked,
  type ResourceReadParams, type ResourceReadResult,
  TOOLS_LIST_METHOD, toolsListMessage, bindToolsList, toolsListResultMessage, bindToolsListResultChecked,
  type ToolsListParams, type ToolsListResult,
} from "../mcpEnvelope";
import { vernot, freshId, type VernotConfig, type Vernot } from "../sdk";
import { checkMessageDelegation, type DelegationPolicy } from "../delegation";
import { checkGrantStatusSetting } from "../grantStatusDefault";

/** The subset of the MCP SDK Transport interface the wrapper needs. */
export interface McpTransport {
  start(): Promise<void>;
  send(message: JsonRpcMessage, options?: unknown): Promise<void>;
  close(): Promise<void>;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JsonRpcMessage, extra?: unknown) => void;
  sessionId?: string;
  setProtocolVersion?: (version: string) => void;
}

export type JsonRpcId = string | number;
export interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpVernotOptions extends VernotConfig {
  /** Client side: the server's signing key_id. Calls are addressed to it and results must come from it. */
  to?: string;
  /** Server side: tool calls must carry a person's grant (spec 12.8) that allows `mcp:tool:<name>` with these arguments. */
  checkDelegation?: DelegationPolicy;
  /** Client side: extra metadata signed into each tools/call (for example a gateway's `vernot.*` keys). */
  metadata?: Record<string, string>;
}

/** The key document resource of spec 12.5, which a server serves to unsigned readers too. */
export const KEYS_RESOURCE_URI = "vernot://keys/public";

/** JSON-RPC error code for a VERNOT refusal (implementation-defined server error range). */
export const VERNOT_ERROR_CODE = -32050;

/** How many answered call ids each wrapper remembers, to drop duplicate replies. */
const SETTLED_MAX = 4096;

const isRequest = (m: JsonRpcMessage) => typeof m.method === "string" && m.id !== undefined;
const isResponse = (m: JsonRpcMessage) => m.method === undefined && m.id !== undefined && (m.result !== undefined || m.error !== undefined);

export class VernotMcpTransport implements McpTransport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JsonRpcMessage, extra?: unknown) => void;
  readonly v: Vernot;
  /** Our outgoing calls and reads: JSON-RPC id -> signed VERNOT id, and the URI for a read. */
  private outgoing = new Map<JsonRpcId, { vid: string; uri?: string; list?: true }>();
  /** Calls and reads we verified: JSON-RPC id -> { VERNOT id, caller key_id, URI for a read }. */
  private incoming = new Map<JsonRpcId, { vid: string; from: string; uri?: string; list?: true }>();

  /** The verified signer of an incoming request that has not been answered yet. */
  signerOf(id: JsonRpcId): string | undefined { return this.incoming.get(id)?.from; }
  /** Our tools/call ids already answered or cancelled. A second reply for one is dropped. */
  private settled = new Set<JsonRpcId>();
  private queue: Promise<void> = Promise.resolve();

  constructor(readonly inner: McpTransport, readonly opts: McpVernotOptions) {
    checkGrantStatusSetting(opts.checkDelegation?.grantStatus);
    this.v = vernot(opts);
    inner.onclose = () => this.onclose?.();
    inner.onerror = (e) => this.onerror?.(e);
    // Keep message order: each incoming message waits for the one before it.
    inner.onmessage = (m, extra) => {
      this.queue = this.queue.then(() => this.receive(m, extra)).catch(async (e) => {
        this.onerror?.(e as Error);
        // Never leave a call unanswered: refuse a request to its sender, and turn a reply into a refusal.
        const id = (m as { id?: JsonRpcId }).id;
        if (id === undefined) return;
        if ((m as { method?: string }).method !== undefined) await this.inner.send(this.refuse(id, "invalid_message")).catch(() => {});
        else this.onmessage?.(this.refuse(id, "invalid_message"), extra);
      });
    };
  }

  get sessionId() { return this.inner.sessionId; }
  setProtocolVersion(v: string) { this.inner.setProtocolVersion?.(v); }
  start() { return this.inner.start(); }
  close() { return this.inner.close(); }

  async send(m: JsonRpcMessage, options?: unknown): Promise<void> {
    if (isRequest(m) && m.method === "tools/call" && m.params) {
      const p = m.params as unknown as ToolCallParams;
      if (!this.opts.to) throw new TypeError("withVernot: set `to` to the server's signing key_id to sign tool calls");
      const vid = freshId("call");
      // `vernot.*` members of _meta (a capability, a session id) are signed with the call (spec 6.4).
      const msg = await toolCallMessage(p.name, p.arguments ?? {}, vid, new Date(this.now()).toISOString(), p._meta);
      if (this.opts.metadata) msg.metadata = { ...this.opts.metadata };
      const env = await this.v.sign(msg, this.opts.to);
      const id = m.id!;
      this.settled.delete(id);
      this.outgoing.set(id, { vid });
      m = { ...m, params: { ...p, arguments: p.arguments ?? {}, _meta: { ...(p._meta ?? {}), [MCP_META_KEY]: env } } as unknown as Record<string, unknown> };
      try {
        return await this.inner.send(m, options);
      } catch (e) {
        this.outgoing.delete(id);
        throw e;
      }
    } else if (isRequest(m) && m.method === RESOURCE_READ_METHOD && m.params) {
      const p = m.params as unknown as ResourceReadParams;
      if (!this.opts.to) throw new TypeError("withVernot: set `to` to the server's signing key_id to sign resource reads");
      const vid = freshId("read");
      const env = await this.v.sign(await resourceReadMessage(p.uri, vid, new Date(this.now()).toISOString()), this.opts.to);
      const id = m.id!;
      this.settled.delete(id);
      this.outgoing.set(id, { vid, uri: p.uri });
      m = { ...m, params: { ...p, _meta: { ...(p._meta ?? {}), [MCP_META_KEY]: env } } as unknown as Record<string, unknown> };
      try {
        return await this.inner.send(m, options);
      } catch (e) {
        this.outgoing.delete(id);
        throw e;
      }
    } else if (isRequest(m) && m.method === TOOLS_LIST_METHOD) {
      // Tool descriptions steer the model, so the list is signed too (spec 6.4, "Tool lists").
      const p = (m.params ?? {}) as unknown as ToolsListParams;
      if (!this.opts.to) throw new TypeError("withVernot: set `to` to the server's signing key_id to sign tool lists");
      const vid = freshId("list");
      const env = await this.v.sign(await toolsListMessage(p.cursor, vid, new Date(this.now()).toISOString()), this.opts.to);
      const id = m.id!;
      this.settled.delete(id);
      this.outgoing.set(id, { vid, list: true });
      m = { ...m, params: { ...p, _meta: { ...(p._meta ?? {}), [MCP_META_KEY]: env } } as unknown as Record<string, unknown> };
      try {
        return await this.inner.send(m, options);
      } catch (e) {
        this.outgoing.delete(id);
        throw e;
      }
    } else if (isResponse(m) && m.result && this.incoming.get(m.id!)?.list) {
      const req = this.incoming.get(m.id!)!;
      this.incoming.delete(m.id!);
      const r = m.result as unknown as ToolsListResult;
      const env = await this.v.sign(await toolsListResultMessage(r, req.vid, freshId("res"), new Date(this.now()).toISOString()), req.from);
      m = { ...m, result: { ...r, _meta: { ...(r._meta ?? {}), [MCP_META_KEY]: env } } as unknown as Record<string, unknown> };
    } else if (isResponse(m) && m.result && this.incoming.get(m.id!)?.uri !== undefined) {
      const read = this.incoming.get(m.id!)!;
      this.incoming.delete(m.id!);
      const r = m.result as unknown as ResourceReadResult;
      const msg = await resourceResultMessage(r, read.uri!, read.vid, freshId("res"), new Date(this.now()).toISOString());
      const env = await this.v.sign(msg, read.from);
      m = { ...m, result: { ...r, _meta: { ...(r._meta ?? {}), [MCP_META_KEY]: env } } as unknown as Record<string, unknown> };
    } else if (isResponse(m) && m.result && this.incoming.has(m.id!)) {
      const call = this.incoming.get(m.id!)!;
      this.incoming.delete(m.id!);
      const r = m.result as unknown as ToolResult;
      const msg: VernotJ = {
        id: freshId("res"), type: "tool_result",
        content: await signedContent(jcs({ content: r.content, isError: r.isError === true, ...(r.structuredContent !== undefined ? { structuredContent: r.structuredContent } : {}) })),
        confidence: null, metadata: { in_reply_to: call.vid }, timestamp: new Date(this.now()).toISOString(), signature: "",
      };
      const env = await this.v.sign(msg, call.from);
      m = { ...m, result: { ...r, _meta: { ...(r._meta ?? {}), [MCP_META_KEY]: env } } as unknown as Record<string, unknown> };
    } else if (isResponse(m)) {
      this.incoming.delete(m.id!);
    } else if (m.method === "notifications/cancelled") {
      // The MCP client gave up on a call (usually its request timeout): forget it, drop a late reply.
      const id = (m.params as { requestId?: JsonRpcId } | undefined)?.requestId;
      if (id !== undefined && this.outgoing.delete(id)) this.settle(id);
    }
    return this.inner.send(m, options);
  }

  private now() { return (this.opts.now ?? Date.now)(); }

  private settle(id: JsonRpcId) {
    this.settled.add(id);
    if (this.settled.size > SETTLED_MAX) this.settled.delete(this.settled.values().next().value!);
  }

  private refuse(id: JsonRpcId, reason: string): JsonRpcMessage {
    return { jsonrpc: "2.0", id, error: { code: VERNOT_ERROR_CODE, message: `vernot: ${reason}`, data: { vernot: reason } } };
  }

  private async receive(m: JsonRpcMessage, extra?: unknown): Promise<void> {
    const require = this.opts.requireSigned !== false;
    // A call or read sent as a notification (no id) cannot be answered or refused, so it is dropped.
    if (require && m.id === undefined && (m.method === "tools/call" || m.method === RESOURCE_READ_METHOD)) {
      this.onerror?.(new Error(`vernot: dropped an unsigned ${m.method} sent without an id`));
      return;
    }
    if (isRequest(m) && m.method === "tools/call") {
      const p = (m.params ?? {}) as unknown as ToolCallParams;
      // A _meta that is not an object (a string, an array) is refused, never coerced.
      if (p._meta !== undefined && p._meta !== null && !isMetaObject(p._meta)) return this.inner.send(this.refuse(m.id!, "invalid_message"));
      const env = p._meta?.[MCP_META_KEY];
      if (env === undefined) {
        if (require) return this.inner.send(this.refuse(m.id!, "signature_required"));
        // Unsigned: drop vernot.* members, so any that reach the tool were signed.
        return this.onmessage?.(p._meta ? { ...m, params: { ...p, _meta: unsignedMeta(p._meta) } as unknown as Record<string, unknown> } : m, extra);
      }
      const r = await this.v.verify(env, { anySender: true });
      if (!r.verified) return this.inner.send(this.refuse(m.id!, r.rejectReason ?? "bad_signature"));
      const b = await bindToolCall(p, r.msg, r.envelopeFormat ?? "NQ2");
      if (!b.ok) return this.inner.send(this.refuse(m.id!, b.reason));
      if (this.opts.checkDelegation) {
        const d = await checkMessageDelegation(r.msg, r.keyId, { action: `mcp:tool:${b.name}`, args: b.arguments, recipient: this.v.config.identity.keyId }, {
          resolver: this.v.resolver, trustedRoots: this.opts.checkDelegation.trustedRoots, required: this.opts.checkDelegation.required !== false, at: this.now(),
          grantStatus: this.opts.checkDelegation.grantStatus, ledger: this.opts.checkDelegation.ledger,
        });
        if (!d.ok) return this.inner.send(this.refuse(m.id!, d.reason));
      }
      this.incoming.set(m.id!, { vid: r.msg.id, from: r.keyId });
      // The tool runs with the signed arguments and vernot.* _meta members, never a second parse of the plain ones.
      const meta = p._meta ? { ...unsignedMeta(p._meta), ...(b.meta ?? {}) } : undefined;
      return this.onmessage?.({ ...m, params: { ...p, name: b.name, arguments: b.arguments, ...(meta ? { _meta: meta } : {}) } as unknown as Record<string, unknown> }, extra);
    }
    if (isRequest(m) && m.method === RESOURCE_READ_METHOD) {
      const p = (m.params ?? {}) as unknown as ResourceReadParams;
      const env = p._meta?.[MCP_META_KEY];
      if (env === undefined) {
        // The public key document (spec 12.5) stays readable unsigned: trust in it comes from elsewhere.
        if (require && p.uri !== KEYS_RESOURCE_URI) return this.inner.send(this.refuse(m.id!, "signature_required"));
        return this.onmessage?.(m, extra);
      }
      const r = await this.v.verify(env, { anySender: true });
      if (!r.verified) return this.inner.send(this.refuse(m.id!, r.rejectReason ?? "bad_signature"));
      const b = bindResourceRead(p, r.msg, r.envelopeFormat ?? "NQ2");
      if (!b.ok) return this.inner.send(this.refuse(m.id!, b.reason));
      this.incoming.set(m.id!, { vid: r.msg.id, from: r.keyId, uri: b.uri });
      return this.onmessage?.(m, extra);
    }
    if (isRequest(m) && m.method === TOOLS_LIST_METHOD) {
      const p = m.params as unknown as ToolsListParams | undefined;
      const env = p?._meta?.[MCP_META_KEY];
      // An unsigned list request gets the plain list: a client that requires signatures refuses it.
      if (env === undefined) return this.onmessage?.(m, extra);
      const r = await this.v.verify(env, { anySender: true });
      if (!r.verified) return this.inner.send(this.refuse(m.id!, r.rejectReason ?? "bad_signature"));
      const b = bindToolsList(p, r.msg, r.envelopeFormat ?? "NQ2");
      if (!b.ok) return this.inner.send(this.refuse(m.id!, b.reason));
      this.incoming.set(m.id!, { vid: r.msg.id, from: r.keyId, list: true });
      return this.onmessage?.(m, extra);
    }
    if (isResponse(m) && this.settled.has(m.id!)) {
      // A second answer, or one after a cancel: never pass it on unverified.
      this.onerror?.(new Error(`vernot: dropped a reply to a call that was already settled or cancelled (id ${m.id})`));
      return;
    }
    if (isResponse(m) && this.outgoing.has(m.id!)) {
      const { vid, uri, list } = this.outgoing.get(m.id!)!;
      this.outgoing.delete(m.id!);
      this.settle(m.id!);
      if (m.error) return this.onmessage?.(m, extra); // protocol errors are not signed
      if (list) {
        const res = m.result as unknown as ToolsListResult;
        const env = res._meta?.[MCP_META_KEY];
        if (env === undefined) return this.onmessage?.(require ? this.refuse(m.id!, "signature_required") : m, extra);
        const r = await this.v.verify(env, { anySender: true });
        if (!r.verified) return this.onmessage?.(this.refuse(m.id!, r.rejectReason ?? "bad_signature"), extra);
        const b = await bindToolsListResultChecked(res, r.msg, vid, r.envelopeFormat ?? "NQ2",
          { signer: { keyId: r.keyId, agentId: r.agentId, owner: r.owner }, expected: { keyIds: [this.opts.to!] } });
        if (!b.ok) return this.onmessage?.(this.refuse(m.id!, b.reason), extra);
        return this.onmessage?.({ ...m, result: { ...b.result, _meta: res._meta } as unknown as Record<string, unknown> }, extra);
      }
      if (uri !== undefined) {
        const res = m.result as unknown as ResourceReadResult;
        const env = res._meta?.[MCP_META_KEY];
        if (env === undefined) return this.onmessage?.(require ? this.refuse(m.id!, "signature_required") : m, extra);
        const r = await this.v.verify(env, { anySender: true });
        if (!r.verified) return this.onmessage?.(this.refuse(m.id!, r.rejectReason ?? "bad_signature"), extra);
        const b = await bindResourceResultChecked(res, uri, r.msg, vid, r.envelopeFormat ?? "NQ2",
          { signer: { keyId: r.keyId, agentId: r.agentId, owner: r.owner }, expected: { keyIds: [this.opts.to!] } });
        if (!b.ok) return this.onmessage?.(this.refuse(m.id!, b.reason), extra);
        return this.onmessage?.({ ...m, result: { ...b.result, _meta: res._meta } as unknown as Record<string, unknown> }, extra);
      }
      const res = m.result as unknown as ToolResult;
      const env = res._meta?.[MCP_META_KEY];
      if (env === undefined) {
        return this.onmessage?.(require ? this.refuse(m.id!, "signature_required") : m, extra);
      }
      const r = await this.v.verify(env, { anySender: true });
      if (!r.verified) return this.onmessage?.(this.refuse(m.id!, r.rejectReason ?? "bad_signature"), extra);
      const expected = { keyIds: [this.opts.to!] };
      const b = await bindToolResultChecked(res, r.msg, vid, r.envelopeFormat ?? "NQ2", { signer: { keyId: r.keyId, agentId: r.agentId, owner: r.owner }, expected });
      if (!b.ok) return this.onmessage?.(this.refuse(m.id!, b.reason), extra);
      return this.onmessage?.({ ...m, result: { ...b.result, _meta: res._meta } as unknown as Record<string, unknown> }, extra);
    }
    return this.onmessage?.(m, extra);
  }
}

/** Wraps an MCP transport so every tool call and result is signed and verified. */
export function withVernot<T extends McpTransport>(transport: T, opts: McpVernotOptions): McpTransport {
  return new VernotMcpTransport(transport, opts);
}
