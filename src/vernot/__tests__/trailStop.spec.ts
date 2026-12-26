// Stop in the VERNOT Cloud dashboard also halts an agent that only uses the free package: its next tool never runs.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { Stamper } from "../stampQueue";
import { spendLimit } from "../spendLimit";
import { StopState } from "../stopState";
import { AgentStoppedError, StopUnknownError, ToolRefusedError } from "../toolRefused";
import { StampFailedError, Trail, verifyTrail, type TrailOptions } from "../trail";
import { vernotCallbacks } from "../wrap/langchain";
import { withVernotAgents } from "../wrap/openaiAgents";
import { vernotKaibanTools } from "../wrap/kaiban";

/** Cloud as this test plays it: `stopped` is the button, `hang` never answers. */
const cloud = { stopped: false, hang: false, down: false, late: 0, calls: 0 };
const stampFetch = (async (url: string) => {
  // A Cloud from before the stop question: it answers 404, and receipts decide.
  const question = String(url).endsWith("/api/vernot/agent/stopped");
  if (!question) cloud.calls++;
  if (cloud.hang) await new Promise(() => {});
  if (cloud.late) await new Promise((r) => setTimeout(r, cloud.late));
  if (cloud.down) throw new TypeError("fetch failed");
  if (question) return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
  return cloud.stopped ? new Response(JSON.stringify({ error: "agent_stopped", message: "stopped" }), { status: 403 })
    : new Response(JSON.stringify({ stamped: true, receipt: {} }), { status: 200 });
}) as typeof fetch;
const stamper = (more = {}) => new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: stampFetch, ...more });
afterEach(() => { Object.assign(cloud, { stopped: false, hang: false, down: false, late: 0, calls: 0 }); vi.useRealTimers(); });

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
    expect(await first).not.toBe(true); // not stopped
    let done = false;
    void s.wait(answer(s.next())).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });
});

describe("blockIfUnsure", () => {
  const down = () => stamper({ retries: 0 });
  it("holds back the tools it names when Cloud is down, says why in the record, and lets the rest work", async () => {
    const { trail, peers, pay, ran } = await make({ stamper: down(), blockIfUnsure: ["pay"] });
    await pay("1");
    cloud.down = true;
    const e = await pay("2").catch((x) => x);
    expect(e).toBeInstanceOf(StopUnknownError);
    expect(e).toBeInstanceOf(ToolRefusedError);
    expect([e.code, e.tool]).toEqual(["stop_unknown", "pay"]);
    expect(e.message).toBe("stop_unknown: VERNOT Cloud did not say that this agent may work. Try again in a few minutes. The call did not run.");
    await trail.call("3", "look_up", {});
    await trail.result("3", "ok");
    cloud.down = false;
    await pay("4");
    expect(ran()).toBe(2);
    await trail.flush();
    expect(outputs(trail)).toBe(4);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  });
  it("waits longer for a slow Cloud, every time, and gives up after 6 seconds", async () => {
    const [slow, dead] = [await make({ blockIfUnsure: true }), await make({ blockIfUnsure: true })];
    cloud.late = 2_600;
    const first = slow.pay("1");
    await new Promise((r) => setTimeout(r, 50));
    cloud.hang = true;
    const t0 = Date.now(), e = await dead.pay("1").catch((x) => x);
    expect(e).toBeInstanceOf(StopUnknownError);
    expect(Date.now() - t0).toBeGreaterThan(5_800);
    expect(Date.now() - t0).toBeLessThan(7_500);
    await first;
    expect([slow.ran(), dead.ran()]).toEqual([1, 0]);
    // The 30 seconds without waiting are for the other tools only.
    let done = false;
    void dead.pay("2").catch(() => {}).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 300));
    expect([done, dead.ran()]).toEqual([false, 0]);
  }, 12_000);
  it("a stopped agent hears that it was stopped", async () => {
    const { pay } = await make({ blockIfUnsure: true });
    cloud.stopped = true;
    await expect(pay("1")).rejects.toThrow(AgentStoppedError);
  });
  it("with receipts for the ends only, asks for each call it names", async () => {
    const { trail, pay, ran } = await make({ stamper: down(), stamp: "ends", blockIfUnsure: ["pay"] });
    await trail.call("0", "look_up", {});
    await pay("1");
    await pay("2");
    cloud.down = true;
    await expect(pay("3")).rejects.toThrow(StopUnknownError);
    expect(ran()).toBe(2);
  });
  it("changes nothing where every record already waits for its receipt", async () => {
    const { pay, ran } = await make({ stamper: down(), stamp: "required", blockIfUnsure: true });
    await pay("1");
    cloud.down = true;
    await expect(pay("2")).rejects.toThrow(StampFailedError);
    expect(ran()).toBe(1);
  });
  it("works in the OpenAI Agents SDK for JavaScript, with one refusal in the record", async () => {
    const { trail, peers } = await make({ stamper: down(), blockIfUnsure: ["pay"] });
    const on: Record<string, (...a: any[]) => void> = {};
    withVernotAgents({ on: (e: string, f: (...a: any[]) => void) => { on[e] = f; } }, trail);
    let ran = 0;
    const execute = trail.unlessStopped("pay", () => { ran++; return "paid"; });
    const turn = async (id: string) => {
      const d = { toolCall: { callId: id, arguments: "{}" } };
      on.agent_tool_start({}, {}, { name: "pay" }, d);
      const out = await (execute as any)({}, {}, d).catch((e: Error) => e.message);
      on.agent_tool_end({}, {}, { name: "pay" }, out, d);
      return out;
    };
    expect(await turn("1")).toBe("paid");
    cloud.down = true;
    expect(await turn("2")).toMatch(/^stop_unknown: /);
    expect(ran).toBe(1);
    cloud.down = false;
    await trail.flush();
    expect(trail.records.map((r) => r.kind)).toEqual(["tool_call", "tool_result", "tool_call", "tool_result"]);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
    // A tool that was never recorded has no answer either.
    const alone = (await make({ blockIfUnsure: ["pay"] })).trail.unlessStopped("pay", () => "paid");
    await expect(alone()).rejects.toThrow(StopUnknownError);
  });
  it("LangChain stops the tool", async () => {
    const { trail } = await make({ stamper: down(), blockIfUnsure: ["pay"] });
    cloud.down = true;
    await expect(vernotCallbacks(trail).handleToolStart({ name: "pay" }, "{}", "r1")).rejects.toThrow(StopUnknownError);
  });
  it("needs a stamper and the stop check, and a list or true", async () => {
    const identity = await createIdentity(), v = vernot({ identity, peers: [] });
    expect(() => new Trail(v, { blockIfUnsure: true })).toThrow(/blockIfUnsure needs a stamper/);
    expect(() => new Trail(v, { stamper: stamper(), stopCheck: false, blockIfUnsure: ["pay"] })).toThrow(/blockIfUnsure needs a stamper/);
    expect(() => new Trail(v, { stamper: stamper(), blockIfUnsure: "pay" as never })).toThrow(/true or a list of tool names/);
    expect(() => new Trail(v, { blockIfUnsure: false, stopCheck: false })).not.toThrow();
  });
});

describe("the stop question, answered without a receipt", () => {
  /** A Cloud that knows the question. Receipts take `slow` ms and can go by an old copy of the account. */
  const c = { stopped: false, copy: false, slow: 0, asked: 0, stamps: 0, late: 0, unknown: "", hosts: [] as string[], mute: "" as "" | "hang" | "old" | "down" | "busy" | "page" };
  const f = (async (url: string, init: RequestInit) => {
    if (!String(url).endsWith("/api/vernot/agent/stopped")) {
      c.stamps++; c.hosts.push(new URL(url).host);
      if (c.slow) await new Promise((r) => setTimeout(r, c.slow));
      return c.copy ? new Response(JSON.stringify({ error: "agent_stopped" }), { status: 403 }) : new Response(JSON.stringify({ stamped: true, receipt: {} }), { status: 200 });
    }
    c.asked++; c.hosts.push(`?${new URL(url).host}`);
    const { key } = JSON.parse(String(init.body)), stopped = c.stopped;
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    if (c.late) await new Promise((r) => setTimeout(r, c.late));
    if (c.mute === "busy") return new Response(JSON.stringify({ error: "unavailable" }), { status: 503 });
    if (c.mute === "page") return new Response("<html>Bad gateway</html>", { status: 502 });
    if (key === c.unknown) return new Response(JSON.stringify({ error: "key_unknown" }), { status: 404 });
    if (c.mute === "hang") await new Promise(() => {});
    if (c.mute === "down") throw new TypeError("fetch failed");
    if (c.mute === "old") return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    return new Response(JSON.stringify({ stopped }), { status: 200 });
  }) as typeof fetch;
  const start = (o: TrailOptions = {}) => make({ stamper: new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f }), ...o });
  const took = async (go: () => Promise<unknown>) => { const t = Date.now(); await go(); return Date.now() - t; };
  afterEach(() => { Object.assign(c, { stopped: false, copy: false, slow: 0, asked: 0, stamps: 0, late: 0, unknown: "", hosts: [], mute: "" }); vi.restoreAllMocks(); });
  const later = (ms: number) => { const now = Date.now; vi.spyOn(Date, "now").mockImplementation(() => now() + ms); };

  it("a slow receipt holds up no call, and a stopped agent's call never runs", async () => {
    c.slow = 2_700;
    const { trail, pay, ran, peers } = await start();
    expect(await took(() => pay("1"))).toBeLessThan(500);
    c.stopped = true;
    expect(await took(() => expect(pay("2")).rejects.toThrow(AgentStoppedError))).toBeLessThan(500);
    c.stopped = false;
    await pay("3");
    expect(ran()).toBe(2);
    c.slow = 0;
    await trail.flush();
    expect(trail.records.every((r) => r.stamp?.status === "stamped")).toBe(true);
    expect((await verifyTrail(trail.records, peers)).ok).toBe(true);
  }, 30_000);
  it("counts for more than a receipt made from an old copy of the account, both ways", async () => {
    const { trail, pay, ran } = await start();
    c.stopped = true; // stopped a moment ago: receipts still land
    for (const k of ["1", "2", "3"]) await expect(pay(k)).rejects.toThrow(AgentStoppedError);
    c.mute = "hang"; // Cloud stops answering: a receipt that landed since is no sign that someone pressed Start
    await trail.flush();
    await expect(pay("4")).rejects.toThrow(AgentStoppedError);
    Object.assign(c, { mute: "", stopped: false, copy: true }); // started a moment ago: receipts are still refused
    const again = await start();
    await again.pay("1");
    await again.trail.flush();
    await again.pay("2");
    expect([ran(), again.ran()]).toEqual([0, 2]);
  }, 20_000);
  it("a Cloud that does not know the question is asked once a minute, and receipts decide as before", async () => {
    c.mute = "old";
    const { pay, ran } = await start();
    await pay("1");
    await pay("2");
    expect(c.asked).toBe(1);
    c.copy = true;
    await expect(pay("3")).rejects.toThrow(AgentStoppedError);
    expect(ran()).toBe(2);
  });
  it("a question that is never answered holds up one call for 2 seconds, then receipts decide", async () => {
    c.mute = "hang";
    const { trail, pay, ran } = await start();
    expect(await took(() => pay("1"))).toBeLessThan(2_500);
    expect(await took(() => pay("2"))).toBeLessThan(500);
    const n = c.asked;
    for (let i = 0; i < 20; i++) await trail.call(`x${i}`, "pay", {});
    expect(c.asked - n).toBeLessThan(3); // calls that don't wait share the open question
    c.copy = true;
    await expect(pay("3")).rejects.toThrow(AgentStoppedError);
    expect(ran()).toBe(2);
  }, 10_000);
  it.each(["best_effort", "ends"] as const)("a question cut off with the request that asked it does not end the asking (%s)", async (stamp) => {
    c.mute = "hang"; // as on Cloudflare Workers, where it never settles
    const { pay, ran } = await start({ stamp });
    await pay("1");
    Object.assign(c, { mute: "", stopped: true });
    later(31_000);
    await expect(pay("2")).rejects.toThrow(AgentStoppedError);
    expect(ran()).toBe(1);
  }, 10_000);
  it.each(["busy", "page", "down"] as const)("one bad answer (%s) is forgotten by the next call", async (mute) => {
    c.mute = mute;
    const { pay, ran } = await start({ stamp: "ends" });
    await pay("1");
    Object.assign(c, { mute: "", stopped: true });
    await expect(pay("2")).rejects.toThrow(AgentStoppedError);
    expect(ran()).toBe(1);
  });
  it("a receipt is not enough for a tool that must be sure, unless Cloud does not know the question", async () => {
    c.mute = "busy"; // receipts land, and can go by a copy from before someone pressed Stop
    const { pay, ran } = await start({ blockIfUnsure: ["pay"] });
    await expect(pay("1")).rejects.toThrow(StopUnknownError);
    c.mute = "old";
    await pay("2");
    Object.assign(c, { mute: "", stopped: true }); // asked each time, also right after that
    await expect(pay("3")).rejects.toThrow(AgentStoppedError);
    expect(ran()).toBe(1);
  }, 10_000);
  it("a receipt for every record does not make it sure either", async () => {
    c.mute = "busy";
    const { trail, pay, ran } = await start({ stamp: "required", blockIfUnsure: ["pay"] });
    await expect(pay("1")).rejects.toThrow(StopUnknownError);
    await trail.call("2", "look_up", {});
    c.mute = "old";
    await pay("3");
    expect(ran()).toBe(1);
  }, 10_000);
  it("one bad moment does not refuse a tool that must be sure: it asks once more", async () => {
    c.mute = "busy";
    const { pay, ran } = await start({ blockIfUnsure: true });
    setTimeout(() => { c.mute = ""; }, 100);
    await pay("1");
    expect(ran()).toBe(1);
  });
  it.each([false, true])("a receipt that lands before the answer does not decide (sure: %s)", async (blockIfUnsure) => {
    Object.assign(c, { stopped: true, late: 300 });
    const { pay, ran } = await start({ blockIfUnsure });
    await expect(pay("1")).rejects.toThrow(AgentStoppedError);
    expect(ran()).toBe(0);
  });
  it("an agent whose key Cloud does not know keeps no other agent from hearing of a stop", async () => {
    const shared = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f });
    const a = await make({ stamper: shared, stamp: "ends" }), b = await make({ stamper: shared, stamp: "ends" });
    c.unknown = (a.trail as unknown as { v: { config: { identity: { keyId: string } } } }).v.config.identity.keyId;
    await a.pay("1"); await a.pay("2");
    expect(c.asked).toBe(1);
    c.stopped = true;
    await expect(b.pay("1")).rejects.toThrow(AgentStoppedError);
    expect(b.ran()).toBe(0);
  });
  it("a call never goes by a question that was sent before it, when someone may have pressed Stop since", async () => {
    c.late = 1_000;
    const { pay, ran } = await start();
    const one = pay("1");
    await new Promise((r) => setTimeout(r, 400));
    c.stopped = true;
    await expect(pay("2")).rejects.toThrow(AgentStoppedError);
    await one;
    await expect(pay("3")).rejects.toThrow(AgentStoppedError);
    expect(ran()).toBe(1);
  }, 10_000);
  it("only the first address is asked, because a standby can have old accounts, and receipts stay where they were", async () => {
    c.late = 1_300;
    const { trail, pay } = await start({ stamper: new Stamper({ apiUrl: "https://api.test", fallbackUrl: "https://standby.test", apiKey: "k", fetch: f }) });
    await pay("1");
    await new Promise((r) => setTimeout(r, 1_500));
    await trail.flush();
    expect([...new Set(c.hosts)].sort()).toEqual(["?api.test", "api.test"]);
  });
  it("takes a stamper of your own that answers at once", async () => {
    const own = Object.assign(new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f }), { agentStopped: () => c.stopped });
    const { pay, ran } = await start({ stamper: own as never });
    await pay("1");
    c.stopped = true;
    await expect(pay("2")).rejects.toThrow(AgentStoppedError);
    expect(ran()).toBe(1);
  });
  it("with receipts for the ends only, a stop holds from the next call, at no extra receipt", async () => {
    const { trail, pay, ran } = await start({ stamp: "ends" });
    await pay("1");
    await trail.flush();
    const n = c.stamps;
    await pay("2");
    await trail.flush();
    expect(c.stamps).toBe(n);
    c.stopped = true;
    await expect(pay("3")).rejects.toThrow(AgentStoppedError);
    expect(ran()).toBe(2);
  });
  it("is never asked with the stop check off", async () => {
    const off = await start({ stopCheck: false });
    await off.pay("1");
    expect(c.asked).toBe(0);
  });
  it("is enough for a tool that must be sure, and with stamp required too", async () => {
    c.slow = 2_700;
    const { pay, ran } = await start({ blockIfUnsure: ["pay"] });
    expect(await took(() => pay("1"))).toBeLessThan(500);
    Object.assign(c, { slow: 0, stopped: true });
    const strict = await start({ stamp: "required" });
    await expect(strict.pay("1")).rejects.toThrow(AgentStoppedError);
    Object.assign(c, { stopped: false, copy: true });
    await expect((await start({ stamp: "required" })).pay("1")).rejects.toThrow(AgentStoppedError);
    expect([ran(), strict.ran()]).toEqual([1, 0]);
  }, 10_000);
});
