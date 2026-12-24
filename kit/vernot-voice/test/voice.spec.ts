// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createIdentity, verifyTrail, type Stamper } from "@vernotprotocol/sdk";
import { VoiceHub, recordRoute, vapiHandler, retellFunction, retellWebhook, deepgramSession, elevenLabsClientTools, elevenLabsWebhookTool, elevenLabsPostCall, type HubOptions } from "../src";

async function setup(extra: Partial<HubOptions> = {}) {
  const ran: any[] = [];
  const hub = new VoiceHub({
    agent: await createIdentity(),
    tools: {
      lookup_balance: { run: (a: { acct: string }) => ({ balance: 12 + a.acct.length }) },
      transfer_funds: { run: (a: { amount: number }) => { ran.push(a); return { ref: "TX-1" }; } },
      boom: { run: () => { throw new Error("nope"); } },
    },
    ...extra,
  });
  return { hub, ran };
}
async function check(hub: VoiceHub, id: string) {
  const closed = (await hub.end(id))!;
  expect(closed.report.ok).toBe(true);
  const { records } = JSON.parse((await recordRoute(hub.store, `/r/${closed.id}.json`))!.body);
  expect((await verifyTrail(records, hub.peers, { requireSealed: true })).ok).toBe(true);
  return records as any[];
}

describe("Vapi", () => {
  it("runs tool-calls, checks the secret, closes on end-of-call-report", async () => {
    const { hub, ran } = await setup();
    const h = vapiHandler(hub, { verify: (hd) => hd["x-vapi-secret"] === "s" });
    const hd = { "x-vapi-secret": "s" };
    const call = { id: "vc1", customer: { number: "+14155550123" } };
    expect((await h({ message: { type: "tool-calls", call, toolCallList: [] } }, {})).status).toBe(401);
    const r = await h({ message: { type: "tool-calls", call, toolCallList: [
      { id: "t1", type: "function", function: { name: "lookup_balance", arguments: { acct: "ab" } } },
      { id: "t2", type: "function", function: { name: "transfer_funds", arguments: '{"amount":40}' } },
    ] } }, hd);
    expect(r.body).toEqual({ results: [
      { name: "lookup_balance", toolCallId: "t1", result: '{"balance":14}' },
      { name: "transfer_funds", toolCallId: "t2", result: '{"ref":"TX-1"}' },
    ] });
    expect(ran).toEqual([{ amount: 40 }]);
    expect((await h({ message: { type: "end-of-call-report", call } }, hd)).status).toBe(200);
    expect(hub.open).toBe(0);
  });
  it("rejects a body with no call id", async () => {
    const { hub } = await setup();
    expect((await vapiHandler(hub, { unsafeSkipVerify: true })({ message: { type: "tool-calls" } })).status).toBe(400);
  });
});

describe("Retell", () => {
  it("verifies over the raw body, runs the function, closes on call_ended (twice is fine)", async () => {
    const { hub, ran } = await setup();
    const verify = (raw: string, sig?: string) => sig === "sig:" + raw.length;
    const fn = retellFunction(hub, { verify }), wh = retellWebhook(hub, { verify });
    const post = (o: unknown) => { const r = JSON.stringify(o); return [r, "sig:" + r.length] as const; };
    expect((await fn(JSON.stringify({ name: "lookup_balance", args: {}, call: { call_id: "rc1" } }), "bad")).status).toBe(401);
    expect((await fn(...post({ name: "lookup_balance", args: { acct: "x" }, call: { call_id: "rc1", from_number: "+1415" } }))).body).toEqual({ balance: 13 });
    await fn(...post({ name: "transfer_funds", args: { amount: 5 }, call: { call_id: "rc1" } }));
    expect(ran).toEqual([{ amount: 5 }]);
    expect((await wh(...post({ event: "call_ended", call: { call_id: "rc1" } }))).status).toBe(204);
    expect((await wh(...post({ event: "call_ended", call: { call_id: "rc1" } }))).status).toBe(204);
    expect(hub.open).toBe(0);
  });
  it("is stable on bad input", async () => {
    const { hub } = await setup();
    expect((await retellFunction(hub, { unsafeSkipVerify: true })("{nope")).status).toBe(400);
    expect((await retellFunction(hub, { unsafeSkipVerify: true })(JSON.stringify({ name: "x" }))).status).toBe(400);
  });
});

describe("Deepgram", () => {
  it("answers client-side calls, ignores server-side ones, drops a cancelled id", async () => {
    const { hub, ran } = await setup();
    const s = deepgramSession(hub, "dg1");
    expect(await s.handle({ type: "FunctionCallRequest", functions: [
      { id: "f1", name: "lookup_balance", arguments: '{"acct":"abc"}', client_side: true },
      { id: "f2", name: "lookup_balance", arguments: '{"acct":"abc"}', client_side: false },
    ] })).toEqual([{ type: "FunctionCallResponse", id: "f1", name: "lookup_balance", content: '{"balance":15}' }]);
    await s.handle({ type: "FunctionCallCancelled", id: "f3" });
    expect(await s.handle({ type: "FunctionCallRequest", functions: [{ id: "f3", name: "transfer_funds", arguments: '{"amount":1}', client_side: true }] })).toEqual([]);
    expect(ran).toEqual([]);
    expect((await s.end())!.report.ok).toBe(true);
    expect(await s.handle({ type: "Welcome" })).toEqual([]);
  });
});

describe("ElevenLabs", () => {
  it("client tools sign every call", async () => {
    const { hub } = await setup();
    const tools = elevenLabsClientTools(hub, "conv_1");
    expect(Object.keys(tools).sort()).toEqual(["boom", "lookup_balance", "transfer_funds"]);
    expect(await tools.lookup_balance({ acct: "q" })).toEqual({ balance: 13 });
    await tools.transfer_funds({ amount: 9 });
    const kinds = (await check(hub, "conv_1")).map((r) => r.kind);
    expect(kinds.filter((k) => k === "tool_call").length).toBe(2);
  });
  it("webhook tool reads the conversation id from header or body and keeps it out of the arguments", async () => {
    const { hub } = await setup();
    const t = elevenLabsWebhookTool(hub, "lookup_balance", { verify: (h) => h["x-secret"] === "k" });
    expect((await t({ acct: "z" }, {})).status).toBe(401);
    expect((await t({ acct: "z" }, { "x-secret": "k" })).status).toBe(400);
    expect((await t({ acct: "zz" }, { "x-secret": "k", "x-conversation-id": "c9" })).body).toEqual({ balance: 14 });
    expect((await t({ acct: "zzz", conversation_id: "c9" }, { "x-secret": "k" })).body).toEqual({ balance: 15 });
    await check(hub, "c9");
  });
});

describe("hub", () => {
  it("unknown tool, tool errors and the hook point: errors are signed, nothing leaks into the shareable copy", async () => {
    const seen: string[] = [];
    const { hub, ran } = await setup({ beforeTool: ({ name }) => { seen.push(name); if (name === "transfer_funds") throw new Error("blocked by gateway"); } });
    expect(await hub.invoke("h1", "nope", {})).toEqual({ error: "unknown_tool" });
    expect(await hub.invoke("h1", "boom", {})).toEqual({ error: "nope" });
    expect(await hub.invoke("h1", "transfer_funds", { amount: 1 })).toEqual({ error: "blocked by gateway" });
    expect(ran).toEqual([]);
    await hub.invoke("h1", "lookup_balance", { acct: "secret-acct" }, "+14155550123");
    expect(seen).toEqual(["boom", "transfer_funds", "lookup_balance"]);
    const recs = await check(hub, "h1");
    expect(JSON.stringify(recs)).not.toContain("secret-acct");
    expect(JSON.stringify(recs)).not.toContain("4155550123");
    expect(await hub.end("h1")).toBeUndefined();
  });
  it("caller label is keyed", async () => {
    const a = await setup({ principalSecret: "s1" }), b = await setup({ principalSecret: "s2" });
    expect(a.hub.principal("x", "+1")).toMatch(/^caller:[0-9a-f]{12}$/);
    expect(a.hub.principal("y", "+1")).toBe(a.hub.principal("z", "+1"));
    expect(a.hub.principal("q", "+1")).not.toBe(b.hub.principal("q", "+1"));
  });
});

describe("stamp scope", () => {
  it("default: no bundle", async () => {
    const { hub } = await setup();
    hub.say("c0", "caller", "hi");
    expect((await hub.end("c0"))!.record).toBeUndefined();
  });

  it("conversation: turns plus the platform transcript, one bundle, handed to onClosed (Vapi and Retell)", async () => {
    const { publicRecord, verifyRecord } = await import("@vernotprotocol/sdk");
    const got: Record<string, any> = {};
    const { hub } = await setup({ stamp: { scope: "conversation" }, onClosed: (id, c) => { got[id] = c.record; } });
    const agent = (hub as any).o.agent;
    hub.say("vc9", "caller", "Can I cancel any time?");
    hub.say("vc9", "agent", "Yes, with 30 days notice.");
    const h = vapiHandler(hub, { unsafeSkipVerify: true });
    await h({ message: { type: "end-of-call-report", call: { id: "vc9" }, artifact: { transcript: "AI: Yes, with 30 days notice." } } }, {});
    const r = got.vc9;
    expect(r.bundle.manifest.items.map((i: any) => i.kind)).toEqual(["message", "message", "transcript"]);
    expect(r.files["vc9-transcript.txt"]).toMatch(/^AI: Yes, with 30 days notice\.\nsalt:[0-9a-f]{32}$/);
    expect((await verifyRecord(r.bundle, r.files, [publicRecord(agent)])).ok).toBe(true);
    expect((await verifyRecord(r.bundle, { ...r.files, "vc9-transcript.txt": r.files["vc9-transcript.txt"].replace("30 days", "7 days") }, [publicRecord(agent)])).ok).toBe(false);

    await hub.invoke("rc9", "lookup_balance", { acct: "x" });
    await retellWebhook(hub, { unsafeSkipVerify: true })(JSON.stringify({ event: "call_ended", call: { call_id: "rc9", transcript: "Agent: hello" } }));
    expect(got.rc9.files["rc9-transcript.txt"]).toMatch(/^Agent: hello\nsalt:[0-9a-f]{32}$/);
  });

  it("everything: Vapi and Retell end-of-call turns and a hashed recording join one bundle", async () => {
    const { publicRecord, verifyRecord } = await import("@vernotprotocol/sdk");
    const audio = new Uint8Array([1, 2, 3, 4, 5]);
    const urls: string[] = [];
    const fetchFake = (async (u: string) => { urls.push(u); return new Response(audio); }) as unknown as typeof fetch;
    const got: Record<string, any> = {};
    const { hub } = await setup({ stamp: { scope: "everything" }, recording: { hosts: ["vapi.example"], fetch: fetchFake }, onClosed: (id, c) => { got[id] = c.record; } });
    const agent = (hub as any).o.agent;
    await vapiHandler(hub, { unsafeSkipVerify: true })({ message: { type: "end-of-call-report", call: { id: "v1" }, artifact: {
      recordingUrl: "https://files.vapi.example/r.wav",
      messages: [{ role: "system", message: "prompt", time: 1 }, { role: "user", message: "Hi", time: 1000 }, { role: "assistant", message: "Hello", time: 2000 }],
    } } }, {});
    const r = got.v1;
    expect(r.bundle.manifest.items.map((i: any) => i.kind)).toEqual(["message", "message", "transcript", "recording"]);
    expect(JSON.parse(r.files["v1-turn-001-caller.json"])).toMatchObject({ speaker: "caller", text: "Hi", at: "1970-01-01T00:00:01.000Z" });
    expect(urls).toEqual(["https://files.vapi.example/r.wav"]);
    const sha = r.bundle.manifest.items[3].sha256;
    expect((await verifyRecord(r.bundle, { ...r.files, "v1.wav": { sha256: sha, size: 5 } }, [publicRecord(agent)])).ok).toBe(true);
    expect((await verifyRecord(r.bundle, { ...r.files, "v1.wav": { sha256: "0".repeat(64), size: 5 } }, [publicRecord(agent)])).ok).toBe(false);

    await hub.invoke("r1", "lookup_balance", { acct: "x" });
    await retellWebhook(hub, { unsafeSkipVerify: true })(JSON.stringify({ event: "call_ended", call: { call_id: "r1", start_timestamp: 5000, recording_url: "https://x.vapi.example/a.wav",
      transcript_object: [{ role: "agent", content: "Hello", words: [{ word: "Hello", start: 0.5, end: 0.9 }] }, { role: "user", content: "Hi" }] } }));
    expect(JSON.parse(got.r1.files["r1-turn-001-agent.json"]).at).toBe("1970-01-01T00:00:05.500Z");
    expect(got.r1.bundle.manifest.items.some((i: any) => i.kind === "recording")).toBe(true);
  });

  it("a recording from a host you did not allow is not downloaded; the call still closes with a reason", async () => {
    let hit = 0;
    const { hub } = await setup({ stamp: { scope: "everything" }, recording: { hosts: ["good.example"], fetch: (async () => { hit++; return new Response("x"); }) as unknown as typeof fetch } });
    hub.say("e1", "caller", "hi");
    await hub.recording("e1", "https://evil.example/a.wav");
    await hub.recording("e1", "http://good.example/a.wav");
    const c = await hub.end("e1");
    expect(hit).toBe(0);
    expect(c!.record!.error).toMatch(/not allowed/);
    expect(c!.record!.bundle).not.toBeNull();
  });
  it("Deepgram: both sides' turns and the audio both ways are stamped, never kept; a changed byte or word fails", async () => {
    const { publicRecord, verifyRecord } = await import("@vernotprotocol/sdk");
    const got: Record<string, any> = {};
    const { hub } = await setup({ stamp: { scope: "everything" }, onClosed: (id, c) => { got[id] = c.record; } });
    const agent = (hub as any).o.agent;
    const s = deepgramSession(hub, "dg9", undefined, { audioMime: "audio/L16;rate=16000" });
    await s.handle({ type: "ConversationText", role: "user", content: "Cancel my card" });
    await s.handle({ type: "ConversationText", role: "assistant", content: "Done, it is cancelled." });
    await s.handle({ type: "ConversationText", role: "other", content: "ignored" });
    s.audio("caller", new Uint8Array([1, 2])); s.audio("caller", new Uint8Array([3]));
    s.audio("agent", new Uint8Array([9, 9, 9, 9]));
    await s.end();
    const r = got.dg9;
    expect(r.bundle.manifest.items.map((i: any) => i.kind)).toEqual(["message", "message", "transcript", "recording", "recording"]);
    expect(JSON.parse(r.files["dg9-turn-001-caller.json"]).text).toBe("Cancel my card");
    const rec = r.bundle.manifest.items.filter((i: any) => i.kind === "recording");
    expect(rec.map((i: any) => [i.name, i.size, i.mime])).toEqual([["dg9-caller.raw", 3, "audio/L16;rate=16000"], ["dg9-agent.raw", 4, "audio/L16;rate=16000"]]);
    const { createHash } = await import("node:crypto");
    const sha = (b: number[]) => createHash("sha256").update(Uint8Array.from(b)).digest("hex");
    const files = { ...r.files, "dg9-caller.raw": { sha256: sha([1, 2, 3]), size: 3 }, "dg9-agent.raw": { sha256: sha([9, 9, 9, 9]), size: 4 } };
    expect((await verifyRecord(r.bundle, files, [publicRecord(agent)])).ok).toBe(true);
    expect((await verifyRecord(r.bundle, { ...files, "dg9-caller.raw": { sha256: sha([1, 2, 4]), size: 3 } }, [publicRecord(agent)])).ok).toBe(false);
    expect((await verifyRecord(r.bundle, { ...files, "dg9-turn-001-caller.json": r.files["dg9-turn-001-caller.json"].replace("Cancel", "Keep") }, [publicRecord(agent)])).ok).toBe(false);
  });

  it("Deepgram: scope tools keeps no turns and no audio", async () => {
    const { hub } = await setup();
    const s = deepgramSession(hub, "dg0");
    await s.handle({ type: "ConversationText", role: "user", content: "hi" });
    s.audio("caller", new Uint8Array([1]));
    expect((await s.end())!.record).toBeUndefined();
  });

  it("ElevenLabs post-call: caller and agent turns plus the recording from the allowed API host; bad signature rejected", async () => {
    const { publicRecord, verifyRecord } = await import("@vernotprotocol/sdk");
    const seen: { url: string; key: unknown }[] = [];
    const fetchFake = (async (u: string, init: any) => { seen.push({ url: u, key: init.headers["xi-api-key"] }); return new Response(new Uint8Array([7, 7, 7])); }) as unknown as typeof fetch;
    const got: Record<string, any> = {};
    const { hub } = await setup({ stamp: { scope: "everything" }, recording: { hosts: ["api.elevenlabs.io"], headers: { "xi-api-key": "k" }, fetch: fetchFake }, onClosed: (id, c) => { got[id] = c.record; } });
    const agent = (hub as any).o.agent;
    const h = elevenLabsPostCall(hub, { verify: (_raw, sig) => sig === "ok" });
    const body = JSON.stringify({ type: "post_call_transcription", data: { conversation_id: "el1", has_audio: true, metadata: { start_time_unix_secs: 100 }, transcript: [
      { role: "agent", message: "Hello, how can I help?", time_in_call_secs: 0 },
      { role: "user", message: "What is my balance?", time_in_call_secs: 3 },
    ] } });
    expect((await h(body, "bad")).status).toBe(401);
    expect(seen).toEqual([]);
    expect((await h(body, "ok")).status).toBe(200);
    expect((await h(body, "ok")).status).toBe(200); // retry: nothing open, nothing fetched twice
    expect(seen).toEqual([{ url: "https://api.elevenlabs.io/v1/convai/conversations/el1/audio", key: "k" }]);
    const r = got.el1;
    expect(r.bundle.manifest.items.map((i: any) => i.kind)).toEqual(["message", "message", "transcript", "recording"]);
    expect(JSON.parse(r.files["el1-turn-002-caller.json"])).toMatchObject({ speaker: "caller", text: "What is my balance?", at: "1970-01-01T00:01:43.000Z" });
    const sha = r.bundle.manifest.items[3].sha256;
    expect((await verifyRecord(r.bundle, { ...r.files, "el1.mp3": { sha256: sha, size: 3 } }, [publicRecord(agent)])).ok).toBe(true);
    expect((await verifyRecord(r.bundle, { ...r.files, "el1.mp3": { sha256: "0".repeat(64), size: 3 } }, [publicRecord(agent)])).ok).toBe(false);
  });

  it("ElevenLabs post-call: a host you did not allow is never fetched; other events and missing ids are handled", async () => {
    let hit = 0;
    const got: Record<string, any> = {};
    const { hub } = await setup({ stamp: { scope: "everything" }, recording: { hosts: ["elsewhere.example"], fetch: (async () => { hit++; return new Response("x"); }) as unknown as typeof fetch }, onClosed: (id, c) => { got[id] = c.record; } });
    const h = elevenLabsPostCall(hub, { unsafeSkipVerify: true });
    expect((await h(JSON.stringify({ type: "post_call_audio", data: { conversation_id: "x", full_audio: "AAAA" } }))).status).toBe(200);
    expect((await h("{nope")).status).toBe(400);
    expect((await h(JSON.stringify({ type: "post_call_transcription", data: {} }))).status).toBe(400);
    await h(JSON.stringify({ type: "post_call_transcription", data: { conversation_id: "el2", transcript: [{ role: "user", message: "hi", time_in_call_secs: 0 }] } }));
    expect(hit).toBe(0);
    expect(got.el2.error).toMatch(/not allowed/);
    expect(got.el2.bundle).not.toBeNull();
  });
  it("a line break inside a key never puts the key in the record", async () => {
    const { hub } = await setup({ stamp: { scope: "everything" }, recording: { hosts: ["good.example"], headers: { "xi-api-key": "SECRET\nSECRET2" } } });
    hub.say("r1", "caller", "hi"); await hub.recording("r1", "https://good.example/a");
    const error = (await hub.end("r1"))!.record!.error;
    expect(error).toMatch(/recording header/);
    expect(error).not.toContain("SECRET");
    // One after it is dropped by fetch, so it still works.
    const got: string[] = [];
    const b = await setup({ stamp: { scope: "everything" }, recording: { hosts: ["good.example"], headers: { "xi-api-key": "k\n" }, fetch: (async (_u: string, i: RequestInit) => { got.push(new Headers(i.headers).get("xi-api-key")!); return new Response("x"); }) as unknown as typeof fetch } });
    b.hub.say("r2", "caller", "hi"); await b.hub.recording("r2", "https://good.example/a");
    expect((await b.hub.end("r2"))!.record!.error).toBeUndefined();
    expect(got).toEqual(["k"]);
  });
  it("a redirect is refused while auth headers are sent, and a hop off the allowed hosts is refused without them", async () => {
    const calls: string[] = [];
    const redirect = (to: string) => (async (u: string) => { calls.push(u); return u.includes("evil") ? new Response("x") : new Response(null, { status: 302, headers: { location: to } }); }) as unknown as typeof fetch;
    const a = await setup({ stamp: { scope: "everything" }, recording: { hosts: ["good.example"], headers: { "xi-api-key": "k" }, fetch: redirect("https://evil.example/a") } });
    a.hub.say("r1", "caller", "hi"); await a.hub.recording("r1", "https://good.example/a");
    expect((await a.hub.end("r1"))!.record!.error).toMatch(/redirect refused/);
    expect(calls).toEqual(["https://good.example/a"]);
    calls.length = 0;
    const b = await setup({ stamp: { scope: "everything" }, recording: { hosts: ["good.example"], fetch: redirect("https://evil.example/a") } });
    b.hub.say("r2", "caller", "hi"); await b.hub.recording("r2", "https://good.example/a");
    expect((await b.hub.end("r2"))!.record!.error).toMatch(/not allowed/);
    expect(calls).toEqual(["https://good.example/a"]);
  });

  it("each turn carries its own salt, so the same short phrase hashes differently", async () => {
    const { hub } = await setup({ stamp: { scope: "conversation" } });
    hub.say("s1", "caller", "yes"); hub.say("s1", "caller", "yes");
    const r = (await hub.end("s1"))!.record!;
    const [a, b] = r.bundle!.manifest.items.filter((i: any) => i.kind === "message");
    expect(a.sha256).not.toBe(b.sha256);
    expect(JSON.parse(r.files["s1-turn-001-caller.json"]).salt).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("a call with a stamper", () => {
  it("waits for the last stamps, so the kept record is sealed and complete", async () => {
    const stamper = { stamp: async () => { await new Promise((r) => setTimeout(r, 20)); return { status: "stamped" as const, receipt: {} }; } } as unknown as Stamper;
    const { hub } = await setup({ stamper });
    await hub.invoke("st1", "lookup_balance", { acct: "ab" });
    const records = await check(hub, "st1");
    expect(records.map((r) => r.kind)).toEqual(["tool_call", "tool_result", "task_result"]);
    expect(records.every((r) => r.stamp?.status === "stamped")).toBe(true);
  });
});
