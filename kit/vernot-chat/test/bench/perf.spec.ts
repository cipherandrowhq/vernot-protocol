// SPDX-License-Identifier: Apache-2.0
// Overhead of the kit with a mock model. Run: npx vitest run -c vitest.bench.config.ts
// Numbers depend on the machine: ML-DSA-44 signing is the cost, in pure JS. Results are written to test/bench/results.json.
import { it } from "vitest";
import { writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { createIdentity, publicRecord } from "@vernotprotocol/sdk";
import { ChatRecorder, vernotChat, verifyConversation, sha256Hex } from "../../src";
import { mockModel, through, userPrompt } from "../sim/model";
import { chunks } from "../sim/rag";

const MODEL = { provider: "mock", model: "m1" };
const ms = (t0: number) => performance.now() - t0;
const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

it("benchmark", async () => {
  const agent = await createIdentity(), peers = [publicRecord(agent)];
  const out: Record<string, unknown> = { machine: { cpus: cpus().length, model: cpus()[0]?.model, ramGB: Math.round(totalmem() / 1e9), node: process.version } };

  // 1. overhead per model call
  const N = 100;
  const raw = through({ wrapGenerate: ({ doGenerate }: any) => doGenerate(), wrapStream: ({ doStream }: any) => doStream() }, mockModel());
  await raw.generate(userPrompt("warm"));
  let t0 = performance.now(); for (let i = 0; i < N; i++) await raw.generate(userPrompt(`q${i}`)); const without = ms(t0) / N;
  const chat = new ChatRecorder({ agent, conversationId: "bench-1", model: MODEL });
  const kit = through(vernotChat(chat), mockModel());
  await kit.generate(userPrompt("warm"));
  const each: number[] = [];
  for (let i = 0; i < N; i++) { t0 = performance.now(); await kit.generate(userPrompt(`q${i}`)); each.push(ms(t0)); }
  const withKit = each.reduce((a, b) => a + b, 0) / N;
  out.perCallMs = { withoutKit: +without.toFixed(3), withKit: +withKit.toFixed(2), overhead: +(withKit - without).toFixed(2), medianWithKit: +med(each).toFixed(2), turnsPerSecond: +(1000 / withKit).toFixed(1) };
  await chat.end();

  // 1b. concurrent turns signed through one chain
  const c2 = new ChatRecorder({ agent, conversationId: "bench-2", model: MODEL });
  const k2 = through(vernotChat(c2), mockModel());
  t0 = performance.now(); await Promise.all(Array.from({ length: 50 }, (_, i) => k2.generate(userPrompt(`q${i}`)))); out.concurrent50Ms = +ms(t0).toFixed(0);
  await c2.end();

  // 2. hashing large RAG contexts
  const mb = async (label: string, inputs: any[], bytes: number) => {
    const c = new ChatRecorder({ agent, conversationId: `bench-${label}`, model: MODEL });
    const base: number[] = [], big: number[] = [];
    for (let i = 0; i < 5; i++) { t0 = performance.now(); const t = await c.begin([{ kind: "user_message", text: "hi" }]); await t.reply("x"); base.push(ms(t0)); }
    for (let i = 0; i < 5; i++) { t0 = performance.now(); const t = await c.begin(inputs); await t.reply("x"); big.push(ms(t0)); }
    const extra = med(big) - med(base);
    return { turnMs: +med(big).toFixed(1), extraMsOverSmallTurn: +extra.toFixed(1), approxMBps: +((bytes / 1e6) / (Math.max(extra, 0.001) / 1000)).toFixed(0) };
  };
  out.rag100x4KB = await mb("rag", chunks(100, 4096), 100 * 4096);
  out.doc1MB = await mb("mb", [{ kind: "document", source: "kb/big", text: "y".repeat(1 << 20) }], 1 << 20);
  const raw1 = "z".repeat(8 << 20); t0 = performance.now(); await sha256Hex(raw1); out.rawSha256MBps = +(8 / (ms(t0) / 1000)).toFixed(0);

  // 3. verify a 500-turn conversation, and memory
  const heap0 = process.memoryUsage().heapUsed;
  const c3 = new ChatRecorder({ agent, conversationId: "bench-500", model: MODEL, stamp: "best_effort" });
  t0 = performance.now();
  for (let i = 0; i < 500; i++) { const t = await c3.begin([{ kind: "user_message", text: `question ${i}` }], { system: "s", prompt: userPrompt(`question ${i}`).prompt }); await t.reply(`answer ${i}`); }
  const buildMs = ms(t0);
  const { records } = await c3.end();
  t0 = performance.now(); const rep = await verifyConversation(records, peers, { conversationId: "bench-500" }); const verifyMs = ms(t0);
  const red = records.map(({ values: _v, salts: _s, kept_inputs: _k, ...r }: any) => r);
  t0 = performance.now(); await verifyConversation(red, peers); const verifyRedMs = ms(t0);
  out.conv500 = { ok: rep.ok, records: records.length, buildMs: +buildMs.toFixed(0), verifyMs: +verifyMs.toFixed(0), verifyRedactedMs: +verifyRedMs.toFixed(0), jsonKB: Math.round(JSON.stringify(records).length / 1024), heapDeltaMB: +((process.memoryUsage().heapUsed - heap0) / 1e6).toFixed(1) };
  out.rssMB = Math.round(process.memoryUsage().rss / 1e6);
  writeFileSync(new URL("./results.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
});
