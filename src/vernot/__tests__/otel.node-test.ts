// SPDX-License-Identifier: Apache-2.0
// OpenTelemetry link: trace ids in signed metadata, blind stamps keep them local, vernot.* on the span.
import { afterEach, describe, expect, it } from "vitest";
import * as api from "@opentelemetry/api";
import { createIdentity, publicRecord, vernot, newMessage } from "../index";
import { Stamper } from "../stampQueue";
import { signBatch } from "../batchStream";
import {
  emitApprovalHoldSpan, loadOtelApi, parseTraceparent, readTraceContext, recordStampOnSpan, setOtelApi, stampTraced, traceMetadata,
  type OtelApiLike, type OtelSpanLike,
} from "../otel";

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736", SPAN = "00f067aa0ba902b7";
const TP = `00-${TRACE}-${SPAN}-01`;

class FakeSpan implements OtelSpanLike {
  attrs: Record<string, unknown> = {};
  ended = false;
  constructor(private ctx = { traceId: "a".repeat(32), spanId: "b".repeat(16), traceFlags: 1 }) {}
  spanContext() { return this.ctx; }
  setAttribute(k: string, v: string | number | boolean) { this.attrs[k] = v; return this; }
  isRecording() { return true; }
  end() { this.ended = true; }
}

/** A minimal stack context manager, so context.with() works with the bare API (no SDK installed). */
function stackContextManager(): api.ContextManager {
  let cur: api.Context = api.ROOT_CONTEXT;
  return {
    active: () => cur,
    with(ctx, fn, thisArg, ...args) { const prev = cur; cur = ctx; try { return fn.call(thisArg, ...args); } finally { cur = prev; } },
    bind: (_c, t) => t,
    enable() { return this; },
    disable() { return this; },
  };
}

const receipt = { attestation: { log_id: "c".repeat(64), log_index: 42, message_sha256: "d".repeat(64) }, signature: "x" };
function fakeCloud(sent: Uint8Array[]) {
  return (async (_u: string, init: RequestInit) => {
    sent.push(new Uint8Array(init.body as Uint8Array));
    return new Response(JSON.stringify({ stamped: true, receipt }), { status: 200 });
  }) as typeof fetch;
}
const hasAscii = (bytes: Uint8Array, s: string) => Buffer.from(bytes).includes(Buffer.from(s, "utf8"));

afterEach(() => { setOtelApi(undefined); api.context.disable(); });

describe("parseTraceparent", () => {
  it("reads a valid header and refuses malformed ones", () => {
    expect(parseTraceparent(TP)).toEqual({ traceId: TRACE, spanId: SPAN, traceFlags: 1, sampled: true });
    expect(parseTraceparent(`00-${TRACE}-${SPAN}-00`)?.sampled).toBe(false);
    for (const bad of [
      "", "garbage", `00-${TRACE}-${SPAN}`, `00-${TRACE.toUpperCase()}-${SPAN}-01`, `ff-${TRACE}-${SPAN}-01`,
      `00-${"0".repeat(32)}-${SPAN}-01`, `00-${TRACE}-${"0".repeat(16)}-01`, `00-${TRACE}-${SPAN}-01-extra`,
      `00-${TRACE.slice(1)}-${SPAN}-01`, 42, null, undefined,
    ]) expect(parseTraceparent(bad), String(bad)).toBeNull();
    // A later version may append fields.
    expect(parseTraceparent(`01-${TRACE}-${SPAN}-01-more`)?.traceId).toBe(TRACE);
  });
});

describe("readTraceContext", () => {
  it("without OTel: falls back to a header, then TRACEPARENT; malformed gives null", async () => {
    expect(await readTraceContext({ api: null, env: { TRACEPARENT: TP } })).toEqual({ traceId: TRACE, spanId: SPAN, sampled: true, source: "env" });
    const h = await readTraceContext({ api: null, traceparent: `00-${"1".repeat(32)}-${"2".repeat(16)}-00`, env: { TRACEPARENT: TP } });
    expect(h?.source).toBe("traceparent");
    expect(await readTraceContext({ api: null, traceparent: "nope", env: { TRACEPARENT: "00-bad" } })).toBeNull();
    expect(await readTraceContext({ api: null, env: {} })).toBeNull();
    expect(traceMetadata(null)).toEqual({});
  });

  it("when the package cannot be loaded, loadOtelApi gives null", async () => {
    setOtelApi(null);
    expect(await loadOtelApi()).toBeNull();
    expect(await readTraceContext({ env: { TRACEPARENT: TP } })).toMatchObject({ source: "env" });
  });

  it("loads @opentelemetry/api dynamically and prefers the active span", async () => {
    expect((await loadOtelApi())?.trace).toBeDefined();
    api.context.setGlobalContextManager(stackContextManager());
    const span = new FakeSpan();
    const t = await api.context.with(api.trace.setSpan(api.context.active(), span as unknown as api.Span), () => readTraceContext({ env: { TRACEPARENT: TP } }));
    expect(t).toEqual({ traceId: "a".repeat(32), spanId: "b".repeat(16), sampled: true, source: "otel" });
    // No active span: the env value.
    expect((await readTraceContext({ env: { TRACEPARENT: TP } }))?.source).toBe("env");
  });
});

describe("stampTraced", () => {
  async function signed() {
    const me = await createIdentity(), them = await createIdentity();
    const peers = [publicRecord(me, "a", "o"), publicRecord(them, "b", "o")];
    const trace = await readTraceContext({ api: null, env: { TRACEPARENT: TP } });
    const env = await vernot({ identity: me, peers }).sign(newMessage("tool_call", "refund 40", { metadata: traceMetadata(trace) }), them.keyId);
    return { me, them, peers, trace, env };
  }

  it("puts the ids in signed metadata, sends Cloud a blind request without them, and tags the span", async () => {
    const { me, them, peers, trace, env } = await signed();
    const r = await vernot({ identity: them, peers }).verify(env, { from: me.keyId });
    expect(r.verified).toBe(true);
    expect(r.msg.metadata).toMatchObject({ "vernot.trace_id": TRACE, "vernot.span_id": SPAN });
    const sent: Uint8Array[] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent), signerPublicKey: me.publicKey });
    const span = new FakeSpan();
    const out = await stampTraced(stamper, env, { trace, span, decision: "allowed", verifyUrl: "https://vernot.dev/r/#abc.def", api: null });
    expect(out.status).toBe("stamped");
    expect(sent).toHaveLength(1);
    expect(sent[0][0]).toBe(0xb1); // blind request
    expect(hasAscii(sent[0], TRACE)).toBe(false);
    expect(hasAscii(sent[0], SPAN)).toBe(false);
    expect(span.attrs).toEqual({
      "vernot.stamp_status": "stamped", "vernot.receipt_id": `${"c".repeat(64)}/42`, "vernot.stamp_hash": "d".repeat(64),
      "vernot.policy_decision": "allowed", "vernot.verify_url": "https://vernot.dev/r/#abc.def",
    });
  });

  it("refuses a full stamp of a traced message unless the caller opts in", async () => {
    const { trace, env } = await signed();
    const sent: Uint8Array[] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent), blind: false });
    expect(stamper.blindDefault).toBe(false);
    await expect(stampTraced(stamper, env, { trace, api: null })).rejects.toThrow(/trace_ids_need_blind/);
    expect(sent).toHaveLength(0);
    expect((await stampTraced(stamper, env, { trace, api: null, allowTraceIdsToCloud: true })).status).toBe("stamped");
    // The message itself carries the ids, so no trace option is not enough.
    await expect(stampTraced(stamper, env, { trace: null, api: null })).rejects.toThrow(/trace_ids_need_blind/);
  });

  it("refuses a full stamp when only the signed message carries the ids (NQ, NQ5, NB, SJ1)", async () => {
    const { me, them, peers, trace, env } = await signed();
    const sent: Uint8Array[] = [];
    const stamper = new Stamper({ apiUrl: "https://cloud.test", apiKey: "k", fetch: fakeCloud(sent), blind: false });
    const wire = Uint8Array.from(Buffer.from((env as { wire: string }).wire, "base64url"));
    const meta = traceMetadata(trace);
    const sj = await vernot({ identity: me, peers, format: "json" }).sign(newMessage("tool_call", "x", { metadata: { "vernot.span_id": SPAN } }), them.keyId);
    const nb = await signBatch([1, 2].map((i) => ({ msg: newMessage("agent_output", `m${i}`, { metadata: meta }), to: them.keyId })),
      { alg: "ML-DSA-44", secretKey: me.secretKey, publicKey: me.publicKey });
    const hi = await createIdentity({ alg: "ML-DSA-65" });
    const nq5 = await vernot({ identity: hi, peers: [...peers, publicRecord(hi, "c", "o")] }).sign(newMessage("tool_call", "x", { metadata: meta }), them.keyId);
    for (const s of [env, (env as { wire: string }).wire, wire, sj, nb[1], nq5]) {
      await expect(stampTraced(stamper, s, { api: null })).rejects.toThrow(/trace_ids_need_blind/);
    }
    expect(sent).toHaveLength(0);
    const plain = await vernot({ identity: me, peers }).sign(newMessage("tool_call", "refund 40"), them.keyId);
    expect((await stampTraced(stamper, plain, { api: null })).status).toBe("stamped");
    expect((await stampTraced(stamper, env, { api: null, allowTraceIdsToCloud: true })).status).toBe("stamped");
  });

  it("records a pending stamp without receipt attributes, and works with no span at all", async () => {
    const span = new FakeSpan();
    const attrs = await recordStampOnSpan({ status: "pending", id: "x", reason: "network" }, { span, decision: "held" });
    expect(attrs).toEqual({ "vernot.stamp_status": "pending", "vernot.policy_decision": "held" });
    expect(span.attrs).toEqual(attrs);
    expect(await recordStampOnSpan({ status: "stamped", receipt }, { api: null })).toMatchObject({ "vernot.receipt_id": `${"c".repeat(64)}/42` });
  });
});

describe("emitApprovalHoldSpan", () => {
  function fakeApi(started: Array<{ name: string; options: unknown; parent: unknown; span: FakeSpan }>): OtelApiLike {
    return {
      trace: {
        getActiveSpan: () => undefined,
        getTracer: () => ({ startSpan(name: string, options?: unknown, parent?: unknown) { const span = new FakeSpan(); started.push({ name, options, parent, span }); return span; } }),
        setSpanContext: (_c: unknown, sc: unknown) => ({ parent: sc }),
      },
      context: { active: () => "active" },
      ROOT_CONTEXT: "root",
    };
  }

  it("emits a finished child span under the incoming traceparent", async () => {
    const started: Parameters<typeof fakeApi>[0] = [];
    await emitApprovalHoldSpan(TP, { "vernot.approval_id": "apv_1", "gen_ai.tool.name": "refund" }, fakeApi(started));
    expect(started).toHaveLength(1);
    expect(started[0].name).toBe("vernot.approval_hold");
    expect(started[0].parent).toEqual({ parent: { traceId: TRACE, spanId: SPAN, traceFlags: 1, isRemote: true } });
    expect(started[0].options).toEqual({ attributes: { "vernot.policy_decision": "held", "vernot.approval_id": "apv_1", "gen_ai.tool.name": "refund" } });
    expect(started[0].span.ended).toBe(true);
  });

  it("uses the active context for a missing or malformed traceparent, and is silent without OTel", async () => {
    const started: Parameters<typeof fakeApi>[0] = [];
    await emitApprovalHoldSpan("00-zz", {}, fakeApi(started));
    expect(started[0].parent).toBe("active");
    await expect(emitApprovalHoldSpan(TP, {}, null)).resolves.toBeUndefined();
    const broken = { ...fakeApi([]), trace: { ...fakeApi([]).trace, getTracer: () => { throw new Error("boom"); } } } as OtelApiLike;
    await expect(emitApprovalHoldSpan(TP, {}, broken)).resolves.toBeUndefined();
  });

  it("with the real API and no tracer provider, does nothing and does not throw", async () => {
    await expect(emitApprovalHoldSpan(TP, { "vernot.approval_id": "a" })).resolves.toBeUndefined();
  });
});
