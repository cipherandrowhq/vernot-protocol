// Stop in the VERNOT Cloud dashboard also halts an agent that only uses the free package: its next tool never runs.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { Stamper } from "../stampQueue";
import { spendLimit } from "../spendLimit";
import { StopState } from "../stopState";
import { AgentStoppedError } from "../toolRefused";
import { Trail, verifyTrail, type TrailOptions } from "../trail";
import { vernotCallbacks } from "../wrap/langchain";
import { withVernotAgents } from "../wrap/openaiAgents";
import { vernotKaibanTools } from "../wrap/kaiban";

/** Cloud as this test plays it: `stopped` is the button, `hang` never answers. */
const cloud = { stopped: false, hang: false, down: false, calls: 0 };
const stampFetch = (async () => {
  cloud.calls++;
  if (cloud.hang) await new Promise(() => {});
  if (cloud.down) throw new TypeError("fetch failed");
  return cloud.stopped ? new Response(JSON.stringify({ error: "agent_stopped", message: "stopped" }), { status: 403 })
    : new Response(JSON.stringify({ stamped: true, receipt: {} }), { status: 200 });
}) as typeof fetch;
const stamper = (more = {}) => new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: stampFetch, ...more });
afterEach(() => { Object.assign(cloud, { stopped: false, hang: false, down: false, calls: 0 }); vi.useRealTimers(); });

async function make(o: TrailOptions = {}) {
  const identity = await createIdentity(), peers = [publicRecord(identity)];
  const trail = new Trail(vernot({ identity, peers }), { stamper: stamper(), ...o });
  let ran = 0;
  const pay = async (key: string) => { await trail.call(key, "pay", { amount: 5 }); ran++; await trail.result(key, "ok"); };
  return { trail, peers, pay, ran: () => ran };
}
const outputs = (t: Trail) => t.records.filter((r) => r.kind === "tool_result").length;

describe.each(["best_effort", "required"] as const)("Stop with stamp %s", (stamp) => {
  it("halts the very next call, signs the refusal, and Start lets it work again", async () => {
    const { trail, peers, pay, ran } = await make({ stamp });
    await pay("1");
    cloud.stopped = true;
    const e = await pay("2").catch((x) => x);
    expect(e).toBeInstanceOf(AgentStoppedError);
    expect(e.code).toBe("agent_stopped");
    expect(e.message).toBe("agent_stopped: This agent was stopped in the VERNOT Cloud dashboard. The call did not run.");
    expect(ran()).toBe(1);
    // A framework that reports the refusal again adds no second result.
    await trail.result("2", e.message, true);
    cloud.stopped = false;
    await pay("3");
    expect(ran()).toBe(2);
    await trail.flush();
    expect(outputs(trail)).toBe(3);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });
});

describe("Stop", () => {
  it("works with a background stamper", async () => {
    const { pay, ran } = await make({ stamper: stamper({ mode: "background" }) });
    cloud.stopped = true;
    await expect(pay("1")).rejects.toThrow(AgentStoppedError);
    expect(ran()).toBe(0);
  });
  it("never holds up an agent nobody stopped for long: 2 seconds once, then not again while Cloud is slow", async () => {
    const { pay, ran } = await make();
    cloud.hang = true;
    const t0 = Date.now();
    await pay("1");
    expect(Date.now() - t0).toBeGreaterThan(1900);
    const t1 = Date.now();
    await pay("2");
    expect(Date.now() - t1).toBeLessThan(500);
    expect(ran()).toBe(2);
  });
  it("lets the agent work when Cloud is down", async () => {
    const { pay, ran } = await make({ stamper: stamper({ retries: 0 }) });
    cloud.down = true;
    await pay("1");
    expect(ran()).toBe(1);
  }, 10_000);
  it("stays stopped when Cloud goes down after it said so", async () => {
    const { pay, ran } = await make();
    cloud.stopped = true;
    await expect(pay("1")).rejects.toThrow(AgentStoppedError);
    Object.assign(cloud, { hang: true });
    await expect(pay("2")).rejects.toThrow(AgentStoppedError);
    expect(ran()).toBe(0);
  });
  it("holds for the other jobs of the same agent, also with two receipts a job", async () => {
    const identity = await createIdentity(), s = stamper(), v = () => vernot({ identity, peers: [publicRecord(identity)] });
    cloud.stopped = true;
    await expect(new Trail(v(), { stamper: s, stamp: "ends" }).call("1", "pay", {})).rejects.toThrow(AgentStoppedError);
    cloud.stopped = false;
    await new Trail(v(), { stamper: s, stamp: "ends" }).call("1", "pay", {});
  });
  it("counts nothing towards the spending limit", async () => {
    const limit = spendLimit({ name: `stop-${Math.random().toString(36).slice(2)}`, tools: { pay: "amount" }, perDay: 10, memory: true });
    const { pay } = await make({ limit });
    cloud.stopped = true;
    await expect(pay("1")).rejects.toThrow(AgentStoppedError);
    expect(limit.status().day!.spent).toBe(0);
  });
  it("can be turned off, and only records a call that already ran", async () => {
    cloud.stopped = true;
    const off = await make({ stopCheck: false });
    await off.pay("1");
    expect(off.ran()).toBe(1);
    const { trail } = await make();
    await trail.call("1", "pay", {}, {}, { observed: true });
    await trail.result("1", "done");
    await trail.flush();
    expect(trail.records.map((r) => r.kind)).toEqual(["tool_call", "tool_result"]);
  });
});

describe("Stop in the wrappers", () => {
  it("LangChain: the refusal reaches LangChain, another error of ours does not", async () => {
    const { trail } = await make();
    const h = vernotCallbacks(trail);
    expect(h.raiseError).toBe(true);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    trail.call = (() => Promise.reject(new Error("disk full"))) as any;
    await h.handleToolStart({ name: "pay" }, "{}", "r0");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("disk full"));
    log.mockRestore();
    delete (trail as any).call;
    cloud.stopped = true;
    await expect(h.handleToolStart({ name: "pay" }, "{}", "r1")).rejects.toThrow(AgentStoppedError);
  });
  it("KaibanJS: the tool never runs", async () => {
    const { trail } = await make();
    let ran = 0;
    const [t] = vernotKaibanTools([{ name: "pay", invoke: (_: unknown) => { ran++; } }], trail);
    cloud.stopped = true;
    await expect(t.invoke({})).rejects.toThrow(AgentStoppedError);
    expect(ran).toBe(0);
  });
  it("OpenAI Agents JS: unlessStopped on the tool holds it back, and its one result says so", async () => {
    const { trail, peers } = await make();
    const on: Record<string, (...a: any[]) => void> = {};
    withVernotAgents({ on: (e: string, f: (...a: any[]) => void) => { on[e] = f; } }, trail);
    let ran = 0;
    const execute = trail.unlessStopped("pay", () => { ran++; return "paid"; });
    const turn = async (id: string) => {
      const d = { toolCall: { callId: id, arguments: "{}" } };
      on.agent_tool_start({}, {}, { name: "pay" }, d);
      const out = await (execute as any)({}, {}, d).catch((e: Error) => `An error occurred while running the tool. Error: ${e.message}`);
      on.agent_tool_end({}, {}, { name: "pay" }, out, d);
      return out;
    };
    expect(await turn("1")).toBe("paid");
    cloud.stopped = true;
    expect(await turn("2")).toMatch(/agent_stopped: /);
    expect(ran).toBe(1);
    await trail.flush();
    expect(trail.records.map((r) => r.kind)).toEqual(["tool_call", "tool_result", "tool_call", "tool_result"]);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });
  it("stamping only the ends still hears Start", async () => {
    const { trail, peers, pay, ran } = await make({ stamp: "ends" });
    cloud.stopped = true;
    await expect(pay("1")).rejects.toThrow(AgentStoppedError);
    await expect(pay("2")).rejects.toThrow(AgentStoppedError);
    cloud.stopped = false;
    await pay("3");
    const n = cloud.calls;
    await pay("4");
    await trail.flush();
    expect([ran(), cloud.calls]).toEqual([2, n]); // back to stamping only the ends
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });
  it("a Cloud that answers late does not hold up every call", async () => {
    const s = new StopState();
    vi.useFakeTimers();
    const answer = (n: number) => new Promise<void>((r) => setTimeout(() => { s.heardFrom(n, { status: "stamped" } as any, 3_000); r(); }, 3_000));
    const first = s.wait(answer(s.next()));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await first).toBe(false);
    let done = false;
    void s.wait(answer(s.next())).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });
});
