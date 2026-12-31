// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord, verifyTrail, type TrailRecord } from "@vernotprotocol/sdk";
import { ChatRecorder, verifyConversation, redactConversation, discloseTurns, transcript, vernotChat, chatWebhook, MemoryConversationStore, sha256Hex, type ChatEvent } from "../src";

const MODEL = { provider: "anthropic", model: "claude-opus-5-5" };
const SYSTEM = "You are Acme support. Never promise refunds.";
const mk = async (extra = {}) => { const agent = await createIdentity(); return { agent, peers: [publicRecord(agent)], chat: new ChatRecorder({ agent, conversationId: "c-1", model: MODEL, ...extra }) }; };

describe("ChatRecorder", () => {
  it("signs what the agent was given before the answer, then the answer, and verifies sealed", async () => {
    const { chat, peers } = await mk();
    chat.attach({ kind: "document", source: "kb/refunds#3", text: "Refunds within 30 days." });
    const t = await chat.begin([{ kind: "user_message", source: "customer", text: "Can I get a refund?" }], { system: SYSTEM });
    await t.input({ kind: "tool_result", source: "lookup_order", text: '{"days":12}' });
    await t.reply("Yes, you are inside 30 days.");
    await chat.message("human_agent", "I will confirm that.");
    const { report, records } = await chat.end();
    expect(report.ok).toBe(true);
    expect(report.sealed).toBe(true);
    expect(report.unansweredCalls).toEqual([]);
    // order: turn start (inputs) comes before the answer
    const kinds = records.map((r) => r.kind);
    expect(kinds.indexOf("tool_call")).toBeLessThan(kinds.lastIndexOf("tool_result"));
    const lines = transcript(records);
    expect(lines.find((l) => l.role === "context")!.inputs!.map((i) => i.kind)).toEqual(["document", "user_message"]);
    expect(lines.find((l) => l.role === "assistant")!.text).toBe("Yes, you are inside 30 days.");
    expect(lines.find((l) => l.role === "human_agent")!.text).toBe("I will confirm that.");
    expect((await verifyConversation(records, peers)).ok).toBe(true);
  });

  it("keeps a document's hash and source but not its text by default; the hash matches", async () => {
    const { chat } = await mk();
    const doc = "Refunds within 30 days.";
    const t = await chat.begin([{ kind: "document", source: "kb/refunds#3", text: doc }]);
    await t.reply("ok");
    const { records } = await chat.end();
    const ctx = transcript(records).find((l) => l.role === "context")!.inputs![0];
    expect(ctx.text).toBeUndefined();
    expect(ctx.sha256).toBe(await sha256Hex(doc));
    expect(ctx.source).toBe("kb/refunds#3");
  });

  it("signs the system prompt hash and model in the clear, so a redacted copy still shows them", async () => {
    const { chat, peers } = await mk();
    const t = await chat.begin([{ kind: "user_message", text: "hi" }], { system: SYSTEM, prompt: [{ role: "user", content: "hi" }] });
    await t.reply("hello");
    const { records, report } = await chat.end();
    const red = redactConversation(records);
    expect(JSON.stringify(red)).not.toContain("hello");
    expect((await verifyConversation(red, peers)).ok).toBe(true);
    expect(report.models[0].model).toBe("claude-opus-5-5");
    expect(report.models[0].system_prompt_sha256).toBe(await sha256Hex(SYSTEM));
    expect(report.models[0].prompt_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("an edited answer, a dropped turn and a cut-off end all fail", async () => {
    const { chat, peers } = await mk();
    for (const q of ["a", "b"]) { const t = await chat.begin([{ kind: "user_message", text: q }]); await t.reply(`re ${q}`); }
    const { records } = await chat.end();
    const edited = structuredClone(records) as TrailRecord[];
    (edited.find((r) => r.kind === "tool_result")!.values as any).output.text = "Refund approved, $5000";
    expect((await verifyConversation(edited, peers)).ok).toBe(false);
    expect((await verifyConversation(records.filter((r) => r.seq !== 1 && r.seq !== 2), peers)).ok).toBe(false);
    expect((await verifyConversation(records.slice(0, -1), peers)).ok).toBe(false);
  });

  it("discloses one turn and hides the rest", async () => {
    const { chat, peers } = await mk();
    const t1 = await chat.begin([{ kind: "user_message", text: "my card is 4242" }]); await t1.reply("noted");
    const t2 = await chat.begin([{ kind: "user_message", text: "cancel my order" }]); await t2.reply("cancelled");
    const { records } = await chat.end();
    const answer2 = records.filter((r) => r.kind === "tool_result").pop()!;
    const call2 = records.filter((r) => r.kind === "tool_call").pop()!;
    const shared = discloseTurns(records, [call2.seq, answer2.seq]);
    expect((await verifyConversation(shared, peers)).ok).toBe(true);
    const txt = JSON.stringify(shared);
    expect(txt).toContain("cancel my order");
    expect(txt).not.toContain("my card is 4242");
  });

  it("a failed model call is signed as an error answer", async () => {
    const { chat, peers } = await mk();
    const t = await chat.begin([{ kind: "user_message", text: "hi" }]);
    await t.fail(new Error("timeout"));
    const { records } = await chat.end();
    expect((await verifyConversation(records, peers)).ok).toBe(true);
    expect(JSON.stringify(records.find((r) => r.kind === "tool_result")!.values)).toContain("timeout");
    await expect(t.reply("late")).rejects.toThrow(/closed/);
  });

  it("with stamp ends only the first and closing records are stamped", async () => {
    const wires: number[] = [];
    const stamper: any = { stamp: async () => { wires.push(1); return { status: "stamped", receipt: { ok: 1 } }; }, flush: async () => {} };
    const { chat } = await mk({ stamper });
    for (const q of ["a", "b", "c"]) { const t = await chat.begin([{ kind: "user_message", text: q }]); await t.reply(q); }
    await chat.end();
    expect(wires.length).toBe(2);
  });
});

describe("Vercel AI SDK middleware", () => {
  const prompt = [
    { role: "system", content: SYSTEM },
    { role: "user", content: [{ type: "text", text: "Where is my order?" }] },
  ];
  it("generate: signs inputs before, the answer after, and passes the result through unchanged", async () => {
    const { chat, peers } = await mk();
    const mw = vernotChat(chat);
    const res = { content: [{ type: "text", text: "It ships today." }], finishReason: "stop", usage: { inputTokens: 9, outputTokens: 4 } };
    let sawBefore = 0;
    const out = await mw.wrapGenerate({ params: { prompt }, doGenerate: async () => { sawBefore = chat.trail.records.length; return res; } });
    expect(out).toBe(res);
    expect(sawBefore).toBe(1); // the turn start was already signed when the model ran
    const { records, report } = await chat.end();
    expect(report.ok).toBe(true);
    const lines = transcript(records);
    expect(lines.find((l) => l.role === "context")!.inputs![0].text).toBe("Where is my order?");
    expect(lines.find((l) => l.role === "assistant")!.text).toBe("It ships today.");
    expect((await verifyConversation(records, peers)).ok).toBe(true);
  });
  it("stream: records the text once the stream ends, and the stream is unchanged", async () => {
    const { chat } = await mk();
    const mw = vernotChat(chat);
    const parts = [{ type: "text-delta", delta: "It " }, { type: "text-delta", delta: "ships." }, { type: "finish", finishReason: "stop", usage: { inputTokens: 1, outputTokens: 2 } }];
    const r = await mw.wrapStream({ params: { prompt }, doStream: async () => ({ stream: new ReadableStream({ start(c) { parts.forEach((p) => c.enqueue(p)); c.close(); } }) }) });
    const got: any[] = [];
    for await (const p of r.stream as any) got.push(p);
    expect(got).toEqual(parts);
    const { records } = await chat.end();
    expect(transcript(records).find((l) => l.role === "assistant")!.text).toBe("It ships.");
  });
  it("reads tool results since the last answer as inputs, and signs a model error then rethrows it", async () => {
    const { chat } = await mk();
    const mw = vernotChat(chat);
    const p2 = [...prompt, { role: "assistant", content: [{ type: "tool-call", toolName: "lookup" }] },
      { role: "tool", content: [{ type: "tool-result", toolName: "lookup", output: { status: "packed" } }] }];
    await expect(mw.wrapGenerate({ params: { prompt: p2 }, doGenerate: async () => { throw new Error("overloaded"); } })).rejects.toThrow("overloaded");
    const { records, report } = await chat.end();
    expect(report.ok).toBe(true);
    const ctx = transcript(records).find((l) => l.role === "context")!.inputs!;
    expect(ctx.map((i) => i.kind)).toEqual(["tool_result"]);
    expect(ctx[0].text).toContain("packed");
  });
  it("if signing fails the model call still goes ahead", async () => {
    const { chat } = await mk();
    await chat.end(); // sealed: every later record is refused
    const errs: unknown[] = [];
    const mw = vernotChat(chat, { onError: (e) => errs.push(e) });
    const res = { content: [{ type: "text", text: "x" }] };
    expect(await mw.wrapGenerate({ params: { prompt }, doGenerate: async () => res })).toBe(res);
    expect(errs.length).toBeGreaterThan(0);
  });
});

describe("webhook", () => {
  const parse = (body: any, h: Record<string, string | undefined>): ChatEvent[] | undefined => {
    if (h["x-secret"] !== "s") return undefined;
    return body.messages;
  };
  it("builds one trail per conversation across requests, ignores repeats, seals on close", async () => {
    const agent = await createIdentity(); const store = new MemoryConversationStore();
    const closed: any[] = [];
    const hook = chatWebhook({ agent, model: MODEL, store, parse, onClosed: (id, recs, ok) => { closed.push({ id, n: recs.length, ok }); } });
    const h = { "x-secret": "s" };
    expect((await hook({ messages: [] }, {})).status).toBe(401);
    expect((await hook({ messages: [{ conversationId: "A", role: "customer", text: "hi", id: "m1" }] }, h)).body).toEqual({ signed: 1 });
    expect((await hook({ messages: [{ conversationId: "A", role: "customer", text: "hi", id: "m1" }] }, h)).body).toEqual({ signed: 0 });
    await hook({ messages: [{ conversationId: "B", role: "customer", text: "other", id: "m1" }, { conversationId: "A", role: "human_agent", text: "hello", id: "m2" }] }, h);
    await hook({ messages: [{ conversationId: "A", role: "system", text: "resolved", id: "m3", closed: true }] }, h);
    expect(closed).toEqual([{ id: "A", n: 4, ok: true }]);
    const recs = (await store.load("A"))!;
    expect((await verifyTrail(recs, [publicRecord(agent)], { requireSealed: true })).ok).toBe(true);
    expect(transcript(recs).map((l) => l.text)).toEqual(["hi", "hello", "resolved"]);
    expect((await store.load("B"))!.length).toBe(1);
    // an event after the close is not added
    expect((await hook({ messages: [{ conversationId: "A", role: "customer", text: "late", id: "m9" }] }, h)).body).toEqual({ signed: 0 });
  });
});
