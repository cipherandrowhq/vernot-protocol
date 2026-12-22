// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createIdentity, publicRecord, verifyRecord } from "@vernotprotocol/sdk";
import { VoiceHub, openaiRealtimeSession, type HubOptions } from "../src";

async function setup(extra: Partial<HubOptions> = {}) {
  const ran: any[] = [];
  const hub = new VoiceHub({
    agent: await createIdentity(),
    tools: {
      lookup_balance: { run: (a: { acct: string }) => ({ balance: 12 + a.acct.length }) },
      transfer_funds: { run: (a: { amount: number }) => { ran.push(a); return { ref: "TX-1" }; } },
    },
    ...extra,
  });
  return { hub, ran };
}
const argsDone = (call_id: string, name: string, args: unknown, response_id = "resp_1") =>
  ({ type: "response.function_call_arguments.done", call_id, name, arguments: JSON.stringify(args), response_id, item_id: "i" + call_id });
const out = (call_id: string, output: string) => ({ type: "conversation.item.create", item: { type: "function_call_output", call_id, output } });

describe("OpenAI Realtime", () => {
  it("answers a call, asks for the next turn once on response.done, and ignores a repeat", async () => {
    const { hub, ran } = await setup();
    const s = openaiRealtimeSession(hub, "rt1");
    expect(await s.handle(argsDone("c1", "lookup_balance", { acct: "abc" }))).toEqual([out("c1", '{"balance":15}')]);
    expect(await s.handle(argsDone("c1", "lookup_balance", { acct: "abc" }))).toEqual([]);
    expect(await s.handle({ type: "response.done", response: { id: "resp_1", status: "completed", output: [{ type: "function_call", call_id: "c1", name: "lookup_balance", arguments: '{"acct":"abc"}' }] } }))
      .toEqual([{ type: "response.create" }]);
    expect(ran).toEqual([]);
    expect((await s.end())!.report.ok).toBe(true);
  });

  it("several calls in one response get one response.create; response.done alone also works", async () => {
    const { hub, ran } = await setup();
    const s = openaiRealtimeSession(hub, "rt2");
    expect(await s.handle(argsDone("a", "lookup_balance", { acct: "x" }, "r2"))).toEqual([out("a", '{"balance":13}')]);
    const done = await s.handle({ type: "response.done", response: { id: "r2", status: "completed", output: [
      { type: "function_call", call_id: "a", name: "lookup_balance", arguments: '{"acct":"x"}' },
      { type: "function_call", call_id: "b", name: "transfer_funds", arguments: '{"amount":4}' },
    ] } });
    expect(done).toEqual([out("b", '{"ref":"TX-1"}'), { type: "response.create" }]);
    expect(ran).toEqual([{ amount: 4 }]);
    expect((await s.end())!.report.ok).toBe(true);
  });

  it("asks for the next turn only after a slow tool's answer went out", async () => {
    let free!: () => void;
    const gate = new Promise<void>((r) => { free = r; });
    const { hub } = await setup({ tools: { slow: { run: async () => { await gate; return { ok: 1 }; } } } });
    const s = openaiRealtimeSession(hub, "rt-slow");
    const sent: any[] = [];
    const on = (e: unknown) => s.handle(e).then((c) => { sent.push(...c); }); // events come in while a tool still runs
    const all = [on(argsDone("c", "slow", {}, "r5")), on({ type: "response.done", response: { id: "r5", status: "completed", output: [] } })];
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toEqual([]);
    free();
    await Promise.all(all);
    expect(sent).toEqual([out("c", '{"ok":1}'), { type: "response.create" }]);
    await s.end();
  });

  it("a cancelled response (caller talked over it) sends no response.create; unknown tools and other events are inert", async () => {
    const { hub } = await setup();
    const s = openaiRealtimeSession(hub, "rt3");
    await s.handle(argsDone("c", "lookup_balance", { acct: "q" }, "r3"));
    expect(await s.handle({ type: "response.done", response: { id: "r3", status: "cancelled", output: [] } })).toEqual([]);
    expect(await s.handle(argsDone("d", "delete_everything", {}, "r4"))).toEqual([out("d", '{"error":"unknown_tool"}')]);
    expect(await s.handle({ type: "session.created", session: {} })).toEqual([]);
    expect(await s.handle(null)).toEqual([]);
    await s.end();
    expect(await s.handle(argsDone("e", "lookup_balance", { acct: "z" }))).toEqual([out("e", '{"error":"call_ended"}')]);
  });

  it("both sides' turns and the audio are stamped, never kept; a changed byte or word fails", async () => {
    const got: Record<string, any> = {};
    const { hub } = await setup({ stamp: { scope: "everything" }, onClosed: (id, c) => { got[id] = c.record; } });
    const agent = (hub as any).o.agent;
    const s = openaiRealtimeSession(hub, "rt9", undefined, { audioMime: "audio/pcm;rate=24000" });
    await s.handle({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "Cancel my card" });
    await s.handle({ type: "response.output_audio_transcript.done", item_id: "a1", transcript: "Done, it is cancelled." });
    await s.handle({ type: "response.audio_transcript.done", item_id: "a2", transcript: "Anything else?" });
    s.audio("caller", new Uint8Array([1, 2])); s.audio("agent", new Uint8Array([9, 9]));
    await s.end();
    const r = got.rt9;
    expect(r.bundle.manifest.items.map((i: any) => i.kind)).toEqual(["message", "message", "message", "transcript", "recording", "recording"]);
    expect(JSON.parse(r.files["rt9-turn-001-caller.json"]).text).toBe("Cancel my card");
    const { createHash } = await import("node:crypto");
    const sha = (b: number[]) => createHash("sha256").update(Uint8Array.from(b)).digest("hex");
    const files = { ...r.files, "rt9-caller.raw": { sha256: sha([1, 2]), size: 2 }, "rt9-agent.raw": { sha256: sha([9, 9]), size: 2 } };
    expect((await verifyRecord(r.bundle, files, [publicRecord(agent)])).ok).toBe(true);
    expect((await verifyRecord(r.bundle, { ...files, "rt9-caller.raw": { sha256: sha([1, 3]), size: 2 } }, [publicRecord(agent)])).ok).toBe(false);
    expect((await verifyRecord(r.bundle, { ...files, "rt9-turn-001-caller.json": r.files["rt9-turn-001-caller.json"].replace("Cancel", "Keep") }, [publicRecord(agent)])).ok).toBe(false);
  });

  it("scope tools keeps no turns and no audio", async () => {
    const { hub } = await setup();
    const s = openaiRealtimeSession(hub, "rt0");
    await s.handle({ type: "conversation.item.input_audio_transcription.completed", transcript: "hi" });
    s.audio("caller", new Uint8Array([1]));
    expect((await s.end())!.record).toBeUndefined();
  });
});
