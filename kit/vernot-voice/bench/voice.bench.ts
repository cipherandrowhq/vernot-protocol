// SPDX-License-Identifier: Apache-2.0
// Run: npx vitest run --config bench/vitest.bench.config.ts   (prints a table; no assertions on speed)
import { it } from "vitest";
import { createIdentity, publicRecord, verifyRecord } from "@vernotprotocol/sdk";
import { VoiceHub } from "../src";
import { fakeNet } from "../test/sim/providers";

const rows: Record<string, string> = {};
const ms = (t0: number) => performance.now() - t0;

it("bench", async () => {
  const agent = await createIdentity();
  const mk = (extra = {}) => new VoiceHub({ agent, tools: { echo: { run: (a: any) => a } }, stamp: { scope: "conversation" }, ...extra });

  // recording turns (in memory, no signing)
  { const hub = mk(); const N = 200_000; const t = performance.now(); for (let i = 0; i < N; i++) hub.say("a", "caller", "hello there"); const d = ms(t);
    rows["say(): turns/s (record only)"] = `${Math.round(N / (d / 1000)).toLocaleString()}  (${(d / N * 1000).toFixed(1)} µs/turn)`; }

  // a 100-turn call, signed and bundled
  { const hub = mk(); for (let i = 0; i < 100; i++) hub.say("b", i % 2 ? "agent" : "caller", `turn ${i} some words of a sentence`);
    const t = performance.now(); const c = await hub.end("b"); const d = ms(t);
    rows["end(): 100-turn call, sign + bundle + trail seal"] = `${d.toFixed(0)} ms  (${(d / 100).toFixed(2)} ms/turn)`;
    const r = c!.record!; const t2 = performance.now(); await verifyRecord(r.bundle!, r.files, [publicRecord(agent)]); const v = ms(t2);
    rows["verifyRecord(): 100-turn bundle"] = `${v.toFixed(0)} ms`;
    const hub2 = mk(); for (let i = 0; i < 100; i++) hub2.say("c", "caller", "x"); const t3 = performance.now(); await hub2.end("c"); const e = ms(t3);
    void e; }

  // signed tool calls (call + result = 2 signatures)
  { const hub = mk(); const N = 100; const t = performance.now(); for (let i = 0; i < N; i++) await hub.invoke("t", "echo", { i }); const d = ms(t);
    rows["invoke(): signed tool calls/s (call + result)"] = `${(N / (d / 1000)).toFixed(0)}  (${(d / N).toFixed(1)} ms/call)`; }

  // streaming hash of a recording, with peak memory
  for (const [label, bytes] of [["10 min, 16 kHz mono 16-bit (19 MB)", 19_200_000], ["60 min, 16 kHz mono 16-bit (115 MB)", 115_200_000], ["60 min, 48 kHz stereo 16-bit (691 MB)", 691_200_000]] as const) {
    // sample memory from inside the stream (a timer would starve while the download loop runs)
    (globalThis as any).gc?.(); const m0 = () => process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers; const base = m0(); let peak = 0, sent = 0, k = 0;
    const buf = new Uint8Array(262144).fill(7);
    const stream = () => new Response(new ReadableStream<Uint8Array>({ pull(c) { if (sent >= bytes) return c.close(); const n = Math.min(buf.length, bytes - sent); c.enqueue(buf.subarray(0, n)); sent += n; if (++k % 16 === 0) peak = Math.max(peak, m0() - base); } }));
    const net = fakeNet({ "files.good.example": stream });
    const hub = mk({ stamp: { scope: "everything" }, recording: { hosts: ["good.example"], fetch: net.fetch } });
    hub.say("h", "caller", "hi");
    const t = performance.now();
    await hub.recording("h", "https://files.good.example/a.wav");
    const d = ms(t);
    rows[`recording hash: ${label}`] = `${d.toFixed(0)} ms  (${(bytes / 1e6 / (d / 1000)).toFixed(0)} MB/s), peak extra memory ${(peak / 1e6).toFixed(1)} MB`;
    await hub.end("h");
  }
  console.log("\nTS voice kit benchmark (node " + process.version + ", " + (await import("node:os")).cpus().length + " cpu)\n" + Object.entries(rows).map(([k, v]) => `  ${k.padEnd(52)} ${v}`).join("\n"));
});
