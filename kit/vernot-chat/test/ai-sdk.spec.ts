// SPDX-License-Identifier: Apache-2.0
// Runs against the real `ai` package when it is installed (npm i -D ai); skipped otherwise.
import { it, expect } from "vitest";
import { createIdentity, publicRecord } from "@vernotprotocol/sdk";
import { ChatRecorder, vernotChat, transcript, verifyConversation } from "../src";

const ai: any = await import("ai").catch(() => undefined);
const aiTest: any = ai ? await import("ai/test").catch(() => undefined) : undefined;
const Mock = aiTest?.MockLanguageModelV3 ?? aiTest?.MockLanguageModelV4;

it.skipIf(!Mock)("wraps a real AI SDK model for generateText and streamText", async () => {
  const agent = await createIdentity();
  const chat = new ChatRecorder({ agent, conversationId: "x", model: { provider: "mock", model: "m1" } });
  const model = ai.wrapLanguageModel({ model: new Mock({
    doGenerate: async () => ({ content: [{ type: "text", text: "hello there" }], finishReason: "stop", usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 }, warnings: [] }),
    doStream: async () => ({ stream: aiTest.simulateReadableStream({ chunks: [
      { type: "text-start", id: "1" }, { type: "text-delta", id: "1", delta: "str" }, { type: "text-delta", id: "1", delta: "eam" }, { type: "text-end", id: "1" },
      { type: "finish", finishReason: "stop", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }] }) }),
  }), middleware: vernotChat(chat, { onError: (e) => { throw e; } }) });
  expect((await ai.generateText({ model, system: "be nice", prompt: "hi" })).text).toBe("hello there");
  expect(await ai.streamText({ model, system: "be nice", prompt: "again" }).text).toBe("stream");
  const { records, report } = await chat.end();
  expect(report.ok).toBe(true);
  expect(transcript(records).map((l) => [l.role, l.text ?? l.inputs?.map((i) => i.text)])).toEqual([["context", ["hi"]], ["assistant", "hello there"], ["context", ["again"]], ["assistant", "stream"]]);
  expect((await verifyConversation(records, [publicRecord(agent)])).ok).toBe(true);
});
