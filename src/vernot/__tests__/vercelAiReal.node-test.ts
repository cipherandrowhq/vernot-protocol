// SPDX-License-Identifier: Apache-2.0
// The real `ai` package with its own scripted model: vernotTools and vernotModel over one tool loop (no network).
// Skipped when `ai` is not installed; the daily integration check installs the newest one and refuses a skip.
import { expect, it } from "vitest";
import { createIdentity, publicRecord } from "../sdk";
import { Trail, verifyTrail } from "../trail";
import { vernotTools } from "../wrap/vercelAi";
import { vernotModel } from "../wrap/vercelAiModel";

const optional = (name: string): Promise<any> => import(/* @vite-ignore */ name).catch(() => undefined);
const ai = await optional("ai"), aiTest = await optional("ai/test"), zod = await optional("zod");
const Mock = aiTest?.MockLanguageModelV4 ?? aiTest?.MockLanguageModelV3;

it.skipIf(!ai || !zod)("signs the tool call, its result and the model's answers of a real generateText and streamText loop", async () => {
  expect(Mock, "ai/test has no mock model we know").toBeTruthy();
  const me = await createIdentity(), peers = [publicRecord(me)], trail = new Trail({ identity: me, peers });
  const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } }, ran: string[] = [], seen: string[] = [];
  const call = { type: "tool-call", toolCallId: "c1", toolName: "quote", input: '{"lane":"CHI-DAL"}' };
  const first = (p: unknown) => { seen.push(JSON.stringify(p)); return !seen.at(-1)!.includes("tool-result"); };
  const finish = (tools: boolean) => ({ unified: tools ? "tool-calls" : "stop", raw: undefined });
  const mock = new Mock({
    doGenerate: async ({ prompt }: any) => { const t = first(prompt); return { content: t ? [call] : [{ type: "text", text: "It is $215" }], finishReason: finish(t), usage, warnings: [] }; },
    doStream: async ({ prompt }: any) => { const t = first(prompt); return { stream: ai.simulateReadableStream({ chunks: [
      { type: "stream-start", warnings: [] },
      ...(t ? [call] : [{ type: "text-start", id: "1" }, { type: "text-delta", id: "1", delta: "It is $215" }, { type: "text-end", id: "1" }]),
      { type: "finish", finishReason: finish(t), usage }] }) }; },
  });
  const quote = ai.tool({ description: "Price a lane", inputSchema: zod.z.object({ lane: zod.z.string() }), execute: async ({ lane }: { lane: string }) => { ran.push(lane); return { price: 215 }; } });
  const run = { model: ai.wrapLanguageModel({ model: mock, middleware: vernotModel(trail) }), tools: vernotTools({ quote }, trail), stopWhen: ai.isStepCount?.(4) ?? ai.stepCountIs(4), prompt: "Quote CHI-DAL" };

  expect((await ai.generateText(run)).text).toBe("It is $215");
  await trail.flush();
  const afterGenerate = trail.records.length;
  expect(await ai.streamText(run).text).toBe("It is $215");
  await trail.seal(); await trail.flush();

  expect(ran).toEqual(["CHI-DAL", "CHI-DAL"]);
  expect(seen).toHaveLength(4);
  expect(seen[1]).toContain("215"); // the model got the tool's result
  const kinds = trail.records.map((r) => r.kind);
  for (const part of [kinds.slice(0, afterGenerate), kinds.slice(afterGenerate)]) {
    expect(part.filter((k) => k === "tool_call")).toHaveLength(1);
    expect(part.filter((k) => k === "tool_result")).toHaveLength(1);
    expect(part.filter((k) => k === "agent_output").length).toBeGreaterThan(0);
  }
  const rep = await verifyTrail(trail.records, peers, { requireSealed: true });
  expect(rep.problems).toEqual([]);
  expect(rep.ok).toBe(true);
});
