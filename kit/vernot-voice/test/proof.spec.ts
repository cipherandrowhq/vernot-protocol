// SPDX-License-Identifier: Apache-2.0
// Proving one detail of an ended call later, from what the kit handed over at hang-up.
import { describe, it, expect, vi } from "vitest";
import { createIdentity, keyRecordFromJson, verifyTrail, type TrailRecord } from "@vernotprotocol/sdk";
import { VoiceHub, recordRoute, vapiHandler, retellWebhook, type Closed, type HubOptions } from "../src";

const make = async (extra: Partial<HubOptions> = {}) => new VoiceHub({
  agent: await createIdentity(),
  tools: {
    transfer: { run: (a: { amount: number; to: string }) => ({ ref: "TX 1", to: a.to }) },
    scribble: { run: (a: { amount: number }) => { a.amount = 9999; return a; } },
    boom: { run: () => { throw new Error("card 4242 declined"); } },
  },
  ...extra,
});
const peersOf = (c: { keys: unknown[] }) => c.keys.map((k) => keyRecordFromJson(k as any));
const strip = ({ values: _v, salts: _s, ...r }: TrailRecord) => r;

describe("the link to a record", () => {
  it("drops slashes at the end of publicUrl, however many slashes are in it", async () => {
    const odd = `https://x.test/${"/".repeat(100_000)}a`;
    for (const [publicUrl, base] of [["https://x.test", "https://x.test"], ["https://x.test/p//", "https://x.test/p"], [odd, odd]]) {
      let url = "";
      const h = vapiHandler(await make({ publicUrl, onClosed: (_id, c) => { url = c.url!; } }), { verify: () => true });
      const call = { id: "u1", customer: { number: "+14155550123" } };
      await h({ message: { type: "tool-calls", call, toolCallList: [{ id: "t1", function: { name: "transfer", arguments: { amount: 1, to: "Ann" } } }] } });
      const t0 = performance.now();
      await h({ message: { type: "end-of-call-report", call } });
      expect(url.startsWith(`${base}/r/`)).toBe(true);
      expect(performance.now() - t0).toBeLessThan(1000);
    }
  });
});

describe("proving a detail later", () => {
  it("the saved records prove an amount; a changed amount or salt fails", async () => {
    let saved = "";
    const hub = await make({ onClosed: (_id, c) => { saved = JSON.stringify({ records: c.records, keys: c.keys }); } });
    const h = vapiHandler(hub, { verify: () => true });
    const call = { id: "p1", customer: { number: "+14155550123" } };
    await h({ message: { type: "tool-calls", call, toolCallList: [{ id: "t1", function: { name: "transfer", arguments: { amount: 310, to: "Ann" } } }] } });
    await h({ message: { type: "end-of-call-report", call } });

    // Only the saved text is left, as it would be months later.
    const kept = JSON.parse(saved) as { records: TrailRecord[]; keys: unknown[] };
    const step = kept.records.find((r) => r.kind === "tool_call")!;
    expect(step.values).toEqual({ arguments: { amount: 310, to: "Ann" } });
    expect((await verifyTrail(kept.records, peersOf(kept), { requireSealed: true })).ok).toBe(true);
    expect(saved).not.toContain("4155550123");

    // Show the call's arguments only: the result stays hidden and the copy still verifies.
    const shown = kept.records.map((r) => (r.seq === step.seq ? r : strip(r)));
    expect((await verifyTrail(shown, peersOf(kept), { requireSealed: true })).ok).toBe(true);
    expect(JSON.stringify(shown)).not.toContain("TX 1");

    const forged = structuredClone(shown);
    (forged[step.seq].values!.arguments as any).amount = 3100;
    const bad = await verifyTrail(forged, peersOf(kept), { requireSealed: true });
    expect(bad.ok).toBe(false);
    expect(bad.problems.join()).toContain("digest_mismatch");
    const resalted = structuredClone(shown);
    resalted[step.seq].salts!.arguments = "0".repeat(32);
    expect((await verifyTrail(resalted, peersOf(kept), { requireSealed: true })).ok).toBe(false);
  });

  it("the shareable copy, the store and the record link still hold no values or salts", async () => {
    const put: any[] = [];
    const hub = await make({ store: { put: (c) => { put.push(c); return "a".repeat(24); }, get: () => put[0] } });
    await hub.invoke("p2", "transfer", { amount: 310, to: "Ann" });
    await hub.invoke("p2", "boom", {});
    const c = (await hub.end("p2"))!;
    expect(c.records.filter((r) => r.salts).length).toBe(4);
    const page = (await recordRoute(hub.store, `/r/${c.id}`))!.body, file = (await recordRoute(hub.store, `/r/${c.id}.json`))!.body;
    for (const out of [JSON.stringify(c.shareable), JSON.stringify(put), page, file]) {
      expect(out).not.toMatch(/"salts"|"values"|TX 1|card 4242/);
      for (const r of c.records) for (const s of Object.values(r.salts ?? {})) expect(out).not.toContain(s);
    }
  });

  it("keeps what the agent sent even when the tool changes its arguments", async () => {
    const hub = await make();
    await hub.invoke("p3", "scribble", { amount: 5 });
    const c = (await hub.end("p3"))!;
    expect(c.report.ok).toBe(true);
    expect(c.records[0].values).toEqual({ arguments: { amount: 5 } });
  });
});

describe("a save that fails does not lose the call", () => {
  it("onClosed: the platform's retried hang-up saves the same records, once", async () => {
    let fail = true;
    const saved: Closed[] = [], tries: string[] = [];
    const hub = await make({ onClosed: (id, c) => { tries.push(id); if (fail) throw new Error("database down"); saved.push(c); } });
    await hub.invoke("s1", "transfer", { amount: 310, to: "Ann" });
    const wh = retellWebhook(hub, { unsafeSkipVerify: true });
    const ended = JSON.stringify({ event: "call_ended", call: { call_id: "s1" } });
    await expect(wh(ended)).rejects.toThrow("database down"); // so your server answers 500 and the platform retries
    fail = false;
    expect((await wh(ended)).status).toBe(204);
    expect((await wh(ended)).status).toBe(204);
    expect(tries).toEqual(["s1", "s1"]);
    expect(saved).toHaveLength(1);
    expect(saved[0].records[0].values).toEqual({ arguments: { amount: 310, to: "Ann" } });
    expect(await hub.invoke("s1", "transfer", { amount: 1, to: "Bob" })).toEqual({ error: "call_ended" });
  });

  it("the store: a failed put is tried again and stored once", async () => {
    let fail = true;
    const put: any[] = [], saved: Closed[] = [];
    const hub = await make({
      store: { put: (c) => { if (fail) throw new Error("store down"); put.push(c); return "b".repeat(24); }, get: () => undefined },
      onClosed: (_id, c) => { saved.push(c); if (saved.length === 1) throw new Error("database down"); },
    });
    await hub.invoke("s2", "transfer", { amount: 310, to: "Ann" });
    await expect(hub.end("s2")).rejects.toThrow("store down");
    fail = false;
    await expect(hub.end("s2")).rejects.toThrow("database down");
    expect((await hub.end("s2"))!.id).toBe("b".repeat(24));
    expect(put).toHaveLength(1);
    expect(await hub.end("s2")).toBeUndefined();
  });

  it("a call closed by the time limit: a failed save is logged without values, and retried with no new call", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      let fail = true, tries = 0;
      const saved: string[] = [];
      const hub = await make({ maxCallMs: 60_000, onClosed: (id, c) => { tries++; if (fail) throw new Error(`insert failed: ${JSON.stringify(c.records[0].values)}`); saved.push(id); } });
      await hub.invoke("s3", "transfer", { amount: 310, to: "Ann" });
      vi.setSystemTime(Date.now() + 120_000);
      await hub.invoke("s4", "transfer", { amount: 1, to: "Bob" });
      await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
      expect(String(log.mock.calls[0])).toContain("s3");
      expect(String(log.mock.calls[0])).not.toMatch(/310|Ann/);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(tries).toBe(2);
      fail = false;
      await vi.advanceTimersByTimeAsync(31_000);
      expect(saved).toEqual(["s3"]);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(tries).toBe(3);
    } finally { vi.useRealTimers(); log.mockRestore(); }
  });

  it("while a store is down, a retry tries one waiting call, not all of them", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let bad = (_id: string) => true, tries: string[] = [];
      const hub = await make({ onClosed: (id) => { tries.push(id); if (bad(id)) throw new Error("down"); } });
      for (const id of ["a", "b", "c"]) { await hub.invoke(id, "transfer", { amount: 1, to: "x" }); await hub.end(id).catch(() => {}); }
      tries = [];
      await vi.advanceTimersByTimeAsync(31_000);
      expect(tries).toEqual(["a"]);
      // One call that can never be saved does not hold up the others.
      bad = (id) => id === "b";
      tries = [];
      await vi.advanceTimersByTimeAsync(31_000);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(tries.slice(0, 3)).toEqual(["b", "c", "a"]);
    } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
  });

  it("without onClosed the hub does not retry by itself: the records wait for your next end()", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let fail = true;
      const hub = await make({ store: { put: () => { if (fail) throw new Error("down"); return "c".repeat(24); }, get: () => undefined } });
      await hub.invoke("n1", "transfer", { amount: 310, to: "Ann" });
      await expect(hub.end("n1")).rejects.toThrow("down");
      fail = false;
      await vi.advanceTimersByTimeAsync(120_000);
      expect((await hub.end("n1"))!.records[0].values).toEqual({ arguments: { amount: 310, to: "Ann" } });
    } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
  });

  it("a save that never finishes does not stop the retries for other calls", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let phase = 0;
      const saved: string[] = [];
      const hub = await make({ onClosed: (id) => { if (phase === 0) throw new Error("down"); if (id === "a") return new Promise<void>(() => {}); saved.push(id); } });
      for (const id of ["a", "b"]) { await hub.invoke(id, "transfer", { amount: 1, to: "x" }); await hub.end(id).catch(() => {}); }
      phase = 1;
      await vi.advanceTimersByTimeAsync(100_000);
      expect(saved).toEqual(["b"]);
    } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
  });

  it("a hang-up sent again while the first is still saving fails or succeeds with it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let release!: (ok: boolean) => void, n = 0;
    const hub = await make({ onClosed: () => { n++; return new Promise<void>((ok, no) => { release = (good) => (good ? ok() : no(new Error("database down"))); }); } });
    await hub.invoke("s6", "transfer", { amount: 310, to: "Ann" });
    const both = () => Promise.allSettled([hub.end("s6"), hub.end("s6")]);
    let p = both();
    await vi.waitFor(() => expect(n).toBe(1));
    release(false);
    expect((await p).map((x) => x.status)).toEqual(["rejected", "rejected"]);
    p = both();
    await vi.waitFor(() => expect(n).toBe(2));
    release(true);
    expect((await p).map((x) => x.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(n).toBe(2);
    vi.restoreAllMocks();
  });
});

describe("the caller hangs up while a tool is running", () => {
  const slow = async () => {
    let finish!: () => void;
    const hub = await make({ tools: { transfer: { run: () => new Promise((r) => { finish = () => r({ ref: "TX-9" }); }) } } });
    const running = hub.invoke("h1", "transfer", { amount: 310 });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    return { hub, running, finish: () => finish() };
  };
  it("the record waits for the result", async () => {
    const { hub, running, finish } = await slow();
    const ended = hub.end("h1");
    await new Promise((r) => setTimeout(r, 30));
    finish();
    expect(await running).toEqual({ ref: "TX-9" });
    const c = (await ended)!;
    expect(c.report.ok).toBe(true);
    expect(c.report.unansweredCalls).toEqual([]);
    expect(c.records.find((r) => r.kind === "tool_result")!.values).toEqual({ output: { ref: "TX-9" } });
  });
  it("a tool that never finishes holds the hang-up for 5 seconds at most, and shows as unanswered", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { hub, running, finish } = await slow();
      let done = false;
      const ended = hub.end("h1").finally(() => { done = true; });
      await vi.advanceTimersByTimeAsync(4_900);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      const c = (await ended)!;
      expect(c.report.unansweredCalls).toHaveLength(1);
      finish();
      expect(await running).toEqual({ ref: "TX-9" });
    } finally { vi.useRealTimers(); }
  });
});

it("the open call limit also holds for platforms that give each tool call an id", async () => {
  const hub = await make({ maxOpenCalls: 1 });
  expect(await hub.invokeOnce("o1", "t1", "transfer", { amount: 1, to: "x" })).toMatchObject({ ref: "TX 1" });
  expect(await hub.invokeOnce("o2", "t1", "transfer", { amount: 1, to: "x" })).toEqual({ error: "too_many_open_calls" });
  expect(await hub.invokeOnce("o1", "t2", "transfer", { amount: 1, to: "x" })).toMatchObject({ ref: "TX 1" });
  expect(hub.open).toBe(1);
});
