// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { createIdentity, publicRecord, verifyRecord, blindStampRequest, type Stamper } from "@vernotprotocol/sdk";
import { VernotLine, stampRecording, type RelaySetup } from "../src";

const setup: RelaySetup = { type: "setup", callSid: "CA0123456789abcdef0123456789abcdef", direction: "inbound", from: "+14155550123", to: "+14155550000" };

function fakeStamper() {
  const sent: Uint8Array[] = [];
  const stamper = { stamp: async (w: Uint8Array, o: { signerPublicKey?: Uint8Array } = {}) => { sent.push(blindStampRequest(w, o.signerPublicKey!)); return { status: "stamped" as const, receipt: { n: sent.length } }; } } as unknown as Stamper;
  return { sent, stamper };
}

describe("stamp scope on a call", () => {
  it("default scope: no bundle, nothing extra stamped (today's behaviour)", async () => {
    const { sent, stamper } = fakeStamper();
    const l = new VernotLine({ agent: await createIdentity(), approver: await createIdentity(), stamper });
    const call = l.call(setup);
    call.relay({ type: "prompt", voicePrompt: "What is the fee?", lang: "en-US", last: true });
    call.say("agent", "There is no fee.");
    await call.tool("lookup", () => 1)({});
    const closed = await call.close();
    expect(closed.record).toBeUndefined();
    // Only the trail's own records were stamped (call, result, seal), one each.
    expect(sent).toHaveLength(call.trail.records.length);
  });

  it("close() waits for the last stamps, so the kept record is sealed and complete", async () => {
    const stamper = { stamp: async () => { await new Promise((r) => setTimeout(r, 20)); return { status: "stamped" as const, receipt: {} }; } } as unknown as Stamper;
    const l = new VernotLine({ agent: await createIdentity(), approver: await createIdentity(), stamper });
    const call = l.call(setup);
    await call.tool("lookup", () => 1)({});
    const closed = await call.close();
    expect(closed.report.problems).toEqual([]);
    expect(closed.report.sealed).toBe(true);
    expect(closed.shareable.map((r) => r.kind)).toEqual(["tool_call", "tool_result", "task_result"]);
  });

  it("conversation: turns and transcript go into one stamped bundle that verifies; an edited turn fails", async () => {
    const { sent, stamper } = fakeStamper();
    const agent = await createIdentity();
    const l = new VernotLine({ agent, approver: await createIdentity(), stamper, stamp: { scope: "conversation" } });
    const call = l.call(setup);
    call.relay({ type: "setup", callSid: setup.callSid });
    call.relay({ type: "prompt", voicePrompt: "Is there a setup fee?", lang: "en-US", last: true });
    call.relay({ type: "prompt", voicePrompt: "Is there a", lang: "en-US", last: false });
    call.relay({ type: "dtmf", digit: "1" });
    call.say("agent", "No, there is no setup fee.");
    const trailStamps = () => call.trail.records.length;
    const closed = await call.close();
    const rec = closed.record!;
    expect(rec.error).toBeUndefined();
    expect(rec.bundle!.manifest.subject).toBe(setup.callSid);
    expect(rec.bundle!.manifest.items.map((i) => i.kind)).toEqual(["message", "message", "transcript"]);
    expect(rec.files[`${setup.callSid}-transcript.txt`]).toMatch(/^Caller: Is there a setup fee\?\nAgent: No, there is no setup fee\.\nsalt:[0-9a-f]{32}$/);
    expect(sent).toHaveLength(trailStamps() + 1);
    const ok = await verifyRecord(rec.bundle!, rec.files, [publicRecord(agent)]);
    expect(ok.problems).toEqual([]);
    const name = `${setup.callSid}-turn-002-agent.json`;
    const edited = { ...rec.files, [name]: rec.files[name].replace("no setup fee", "a $50 setup fee") };
    expect((await verifyRecord(rec.bundle!, edited, [publicRecord(agent)])).ok).toBe(false);
    // The bundle holds hashes and names, never what was said.
    expect(JSON.stringify(rec.bundle)).not.toContain("setup fee");
  });

  it("an explicit transcript replaces the joined turns", async () => {
    const l = new VernotLine({ agent: await createIdentity(), approver: await createIdentity(), stamp: { scope: "conversation" } });
    const call = l.call(setup);
    call.say("caller", "hello");
    call.transcript("[00:01] Caller: hello");
    const rec = (await call.close()).record!;
    expect(rec.files[`${setup.callSid}-transcript.txt`]).toMatch(/^\[00:01\] Caller: hello\nsalt:[0-9a-f]{32}$/);
    expect(rec.bundle!.stamp).toBeUndefined(); // no stamper: signed only
  });

  it("a hybrid agent key cannot be stamped blind: the call still closes, the record says why", async () => {
    const { stamper } = fakeStamper();
    const l = new VernotLine({ agent: await createIdentity({ hybrid: true }), approver: await createIdentity(), stamper, stamp: { scope: "conversation" } });
    const call = l.call(setup);
    call.say("caller", "hello");
    const closed = await call.close();
    expect(closed.report.ok).toBe(true);
    expect(closed.record!.bundle).toBeNull();
    expect(closed.record!.error).toMatch(/cannot be stamped blind/);
  });
});

describe("stampRecording", () => {
  const audio = new Uint8Array(70_000).map((_, i) => i % 251);
  const status = { CallSid: setup.callSid, RecordingSid: "RE0123456789abcdef0123456789abcdef", RecordingUrl: "https://api.twilio.com/2010-04-01/Accounts/AC1/Recordings/RE0123456789abcdef0123456789abcdef", RecordingStatus: "completed", RecordingDuration: "12" };
  const fetchAudio = (seen: { url?: string; auth?: string }) => (async (url: string, init: RequestInit) => {
    seen.url = url; seen.auth = (init.headers as Record<string, string>).authorization;
    return new Response(new Blob([audio]).stream(), { status: 200 });
  }) as unknown as typeof fetch;

  it("everything: downloads with Basic auth, hashes as it streams, stamps one bundle", async () => {
    const agent = await createIdentity();
    const { sent, stamper } = fakeStamper();
    const seen: { url?: string; auth?: string } = {};
    const r = await stampRecording(status, { agent, stamper, scope: "everything", accountSid: "AC1", authToken: "tok", unsafeSkipVerify: true, fetch: fetchAudio(seen) });
    expect(seen.url).toBe(status.RecordingUrl + ".wav");
    expect(seen.auth).toBe("Basic " + Buffer.from("AC1:tok").toString("base64"));
    const item = r!.bundle!.manifest.items[0];
    expect(item).toMatchObject({ name: `${status.RecordingSid}.wav`, kind: "recording", size: audio.length, sha256: createHash("sha256").update(audio).digest("hex") });
    expect(r!.bundle!.manifest.context).toMatchObject({ recording: status.RecordingSid, duration_s: 12 });
    expect(sent).toHaveLength(1);
    expect((await verifyRecord(r!.bundle!, { [item.name]: audio }, [publicRecord(agent)])).ok).toBe(true);
  });

  it("skips outside the scope or before completed, and refuses a non-Twilio URL", async () => {
    const agent = await createIdentity();
    const f = fetchAudio({});
    expect(await stampRecording(status, { agent, scope: "conversation", accountSid: "AC1", authToken: "t", unsafeSkipVerify: true, fetch: f })).toBeNull();
    expect(await stampRecording({ ...status, RecordingStatus: "in-progress" }, { agent, scope: "everything", accountSid: "AC1", authToken: "t", unsafeSkipVerify: true, fetch: f })).toBeNull();
    await expect(stampRecording({ ...status, RecordingUrl: "https://evil.example/x" }, { agent, scope: "everything", accountSid: "AC1", authToken: "t", unsafeSkipVerify: true, fetch: f })).rejects.toThrow(/twilio\.com/);
    await expect(stampRecording({ ...status, RecordingUrl: "https://api.twilio.com.evil.example/x" }, { agent, scope: "everything", accountSid: "AC1", authToken: "t", unsafeSkipVerify: true, fetch: f })).rejects.toThrow(/twilio\.com/);
  });

  it("line.recording uses the line's agent, stamper and scope", async () => {
    const { sent, stamper } = fakeStamper();
    const l = new VernotLine({ agent: await createIdentity(), approver: await createIdentity(), stamper, stamp: { scope: "everything" } });
    const r = await l.recording(status, { accountSid: "AC1", authToken: "t", unsafeSkipVerify: true, fetch: fetchAudio({}) });
    expect(r!.bundle!.stamp?.status).toBe("stamped");
    expect(sent).toHaveLength(1);
  });
});
