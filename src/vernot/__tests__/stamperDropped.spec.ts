/** A connection that stops answering: what the Stamper does, says and reports. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Connection, isTimeout, passesInit } from "../freshConnection";
import { stampTraced } from "../otel";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { memoryStampStore, Stamper, type ConnectionState, type QueuedStamp } from "../stampQueue";
import { Trail } from "../trail";

const W = (n: number) => new Uint8Array([0x11, n, n + 1, n + 2]);
/** The test runner needs the rest of it. */
const real = process, stubProcess = (over: object) => vi.stubGlobal("process", Object.create(real, Object.getOwnPropertyDescriptors(over)));
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean | Promise<boolean>, ms = 2_000) => { const end = Date.now() + ms; while (!(await ok()) && Date.now() < end) await tick(); };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** `silent`: a call hangs until it is aborted, as on a dead connection. */
function api() {
  const s = { silent: false, slow: 0, calls: 0, late: [] as Array<string | null> };
  const f = ((_: unknown, init: RequestInit) => {
    s.calls++;
    if (s.silent) return new Promise((_r, no) => init.signal!.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))));
    s.late.push(new Headers(init.headers).get("Vernot-Late"));
    return tick(s.slow).then(() => Response.json({ stamped: true, receipt: { n: s.calls } }));
  }) as unknown as typeof fetch;
  return { s, f };
}

describe("in Cloudflare Workers, where a request's timers and calls end with it", () => {
  const worker = (waitUntil?: (p: Promise<unknown>) => void) => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    stubProcess({ getBuiltinModule: (id: string) => (id === "cloudflare:workers" && waitUntil ? { waitUntil } : undefined) });
  };

  it("hands the wait for the next try over to the runtime, and lets go once the queue is empty", async () => {
    const held: Promise<unknown>[] = [], { s, f } = api();
    worker((p) => held.push(p));
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, timeoutMs: 20, baseDelayMs: 40, onConnection: () => {} });
    s.silent = true;
    await st.stamp(W(1));
    expect(await st.stamp(W(2))).toMatchObject({ status: "pending" });
    expect(held.length).toBeGreaterThan(0);
    s.silent = false;
    for (let i = 0; i < held.length; i++) await held[i];
    expect(await st.stats()).toEqual({ stamped: 2, dropped: 0, pending: 0 });
  });

  it("without that, every stamp tries for itself, as nothing else would", async () => {
    const { s, f } = api();
    worker();
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, timeoutMs: 20, baseDelayMs: 60_000, onConnection: () => {} });
    s.silent = true;
    await st.stamp(W(1));
    s.silent = false;
    expect((await st.stamp(W(2))).status).toBe("stamped");
  });

  it("and starts no run that would end with the request, so nothing is sent twice", async () => {
    worker();
    const bodies: number[] = [], f = (async (_: unknown, i: RequestInit) => { bodies.push((i.body as Uint8Array)[1]); return bodies.length === 1 ? Promise.reject(new TypeError("offline")) : Response.json({ stamped: true, receipt: {} }); }) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, baseDelayMs: 5, onConnection: () => {} });
    await st.stamp(W(1));
    await st.stamp(W(5));
    await tick(50);
    expect(bodies).toEqual([1, 5]);
    expect(await st.flush({ force: true })).toBe(0);
    expect(bodies).toEqual([1, 5, 1]);
  });

  it("in background mode goes on after a failed run, as stamp() does not send there", async () => {
    worker();
    let up = false;
    const f = (async () => { if (!up) throw new TypeError("offline"); return Response.json({ stamped: true, receipt: {} }); }) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, mode: "background", baseDelayMs: 20, onConnection: () => {} });
    await st.stamp(W(1));
    await tick(15);
    up = true;
    await st.stamp(W(5));
    await until(async () => (await st.stats()).pending === 0, 1_000);
    expect((await st.stats()).stamped).toBe(2);
  });

  it("a queue run cut off with its request does not hold up the next one", async () => {
    let gone = true, now = 1_000_000;
    worker();
    const f = (() => (gone ? new Promise(() => {}) : Promise.resolve(Response.json({ stamped: true, receipt: {} })))) as unknown as typeof fetch;
    const store = memoryStampStore();
    await store.save([{ id: "a", wire: btoa("x"), queuedAt: now, attempts: 1, nextAttemptAt: now, lastError: "timeout" } as QueuedStamp]);
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, store, now: () => now, onConnection: () => {} });
    void st.flush();
    await tick();
    gone = false;
    now += 60_000;
    expect(await Promise.race([st.flush(), tick(500).then(() => "stuck")])).toBe(0);
  });
});

describe("in Cloudflare Workers, with a store that lasts", () => {
  const worker = () => { vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" }); stubProcess({ getBuiltinModule: () => ({ waitUntil: () => {} }) }); };
  const lasting = (items: QueuedStamp[] = []) => { const m = { ...memoryStampStore(), durable: true }; m.save(items); return m; };
  const ok = (async () => Response.json({ stamped: true, receipt: {} })) as unknown as typeof fetch;
  const cfg = { apiUrl: "https://api.test", apiKey: "k", blind: false as const, onConnection: () => {} };

  it("a Stamper made while the module loads, where timers are refused, starts with the first stamp", async () => {
    worker();
    const real = globalThis.setTimeout;
    vi.stubGlobal("setTimeout", () => { throw new Error("Disallowed operation called within global scope"); });
    const st = new Stamper({ ...cfg, fetch: ok, store: lasting([{ id: "a", wire: btoa("x"), queuedAt: 1, attempts: 1, nextAttemptAt: 1, lastError: "timeout" }]) });
    vi.stubGlobal("setTimeout", real);
    expect((await st.stamp(W(1))).status).toBe("stamped");
    await until(async () => (await st.stats()).pending === 0);
    expect(await st.stats()).toEqual({ stamped: 2, dropped: 0, pending: 0 });
  });

  it("asking for the queue while the module loads does not lock the store", async () => {
    worker();
    const refuse = () => { throw new Error("Disallowed operation called within global scope"); }, own = globalThis.setTimeout, every = globalThis.setInterval;
    vi.stubGlobal("setTimeout", refuse); vi.stubGlobal("setInterval", refuse);
    const st = new Stamper({ ...cfg, fetch: ok, store: lasting() });
    expect((await st.stats()).pending).toBe(0);
    expect(await st.flush()).toBe(0);
    vi.stubGlobal("setTimeout", own); vi.stubGlobal("setInterval", every);
    expect(await Promise.race([st.stamp(W(1)).then((r) => r.status), tick(1_000).then(() => "stuck")])).toBe("stamped");
  });

  it("a stamp whose request ended during its first call is sent by a later run", async () => {
    worker();
    let gone = true, now = 1_000_000;
    const f = ((u: string, i: RequestInit) => (gone ? new Promise(() => {}) : ok(u, i))) as unknown as typeof fetch;
    const st = new Stamper({ ...cfg, fetch: f, store: lasting(), now: () => now });
    void st.stamp(W(1));
    await tick(20);
    gone = false;
    expect(await st.flush({ force: true })).toBe(1); // it may still be answered
    now += 60_000;
    expect(await st.flush()).toBe(0);
  });

  it("and it takes no more than the next stamp to start that run", async () => {
    worker();
    let gone = true, now = 1_000_000;
    const f = ((u: string, i: RequestInit) => (gone ? new Promise(() => {}) : ok(u, i))) as unknown as typeof fetch;
    const st = new Stamper({ ...cfg, fetch: f, store: lasting(), now: () => now });
    await tick(30); // its first look finds nothing
    void st.stamp(W(1));
    await tick(20);
    gone = false;
    now += 60_000;
    expect((await st.stamp(W(5))).status).toBe("stamped");
    await until(async () => (await st.stats()).pending === 0, 1_000);
    expect(await st.stats()).toEqual({ stamped: 2, dropped: 0, pending: 0 });
  });

  it("at once, even while another stamp waits out a long pause", async () => {
    worker();
    let gone = false, busy = true, now = 1_000_000;
    const f = ((u: string, i: RequestInit) => (gone ? new Promise(() => {}) : busy ? Promise.resolve(Response.json({}, { status: 503 })) : ok(u, i))) as unknown as typeof fetch;
    const got: string[] = [], st = new Stamper({ ...cfg, fetch: f, store: lasting(), now: () => now, random: () => 1, baseDelayMs: 280_000, onReceipt: (id) => got.push(id) });
    await tick(30);
    await st.stamp(W(1)); // its next try is minutes away
    gone = true;
    void st.stamp(W(5));
    await tick(20);
    gone = busy = false;
    now += 60_000;
    await st.stamp(W(9));
    await until(() => got.length === 1, 1_000);
    expect(got).toHaveLength(1);
    expect((await st.stats()).pending).toBe(1);
  });

  it("a request that ended while it wrote to the store does not stop the next stamp", async () => {
    worker();
    let now = 1_000_000;
    const store = lasting(), save = store.save;
    const st = new Stamper({ ...cfg, fetch: ok, store, now: () => now });
    await tick(20);
    vi.stubGlobal("setInterval", () => 0); // its timers end with it
    store.save = () => { store.save = save; return new Promise(() => {}); };
    void st.stamp(W(1));
    await tick();
    now += 60_000;
    expect(await Promise.race([st.stamp(W(5)).then((r) => r.status), tick(1_000).then(() => "stuck")])).toBe("stamped");
  });
});

describe("in Cloudflare Workers, a queue longer than one request can send", () => {
  const items = (n: number): QueuedStamp[] => Array.from({ length: n }, (_, i) => ({ id: `q${i}`, wire: btoa(`x${i}`), queuedAt: i, attempts: 1, nextAttemptAt: 1, lastError: "timeout" }));
  const cfg = { apiUrl: "https://api.test", apiKey: "k", blind: false as const, onConnection: () => {} };
  const store = (n: number, ms = 0) => {
    let held = items(n);
    return { durable: true, load: async () => { await tick(ms); return held.map((x) => ({ ...x })); }, save: async (x: QueuedStamp[]) => { await tick(ms); held = x; } };
  };

  it("a slow store loses none of the stamps that wait in line for it", async () => {
    stubProcess({ getBuiltinModule: () => ({ waitUntil: () => {} }) }); vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    const s = store(0, 8), st = new Stamper({ ...cfg, store: s, timeoutMs: 40, baseDelayMs: 60_000, fetch: (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch });
    const out = await Promise.all(Array.from({ length: 20 }, (_, n) => st.stamp(W(n))));
    expect(out.every((r) => r.status === "pending")).toBe(true);
    expect((await s.load()).length).toBe(20);
  });

  const onWorker = () => { stubProcess({ getBuiltinModule: () => ({ waitUntil: () => {} }) }); vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" }); };
  const taken = () => Response.json({ stamped: true, receipt: {} });

  it("a request that was only slow does not write its old list over a newer one", async () => {
    onWorker();
    let now = 1_000_000, open = () => {};
    const gate = new Promise<void>((r) => { open = r; }), s = store(0), load = s.load;
    const st = new Stamper({ ...cfg, store: s, now: () => now, baseDelayMs: 60_000, fetch: (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch });
    await tick(20);
    s.load = async () => { const x = await load(); s.load = load; await gate; return x; };
    const slow = st.stamp(W(1));
    await tick(20);
    now += 11_000;
    expect((await st.stamp(W(5))).status).toBe("pending");
    open();
    expect((await slow).status).toBe("pending");
    expect(await load()).toHaveLength(2);
  });

  it("requests that overlap on a store slower than the time limit all get through", async () => {
    onWorker();
    const s = store(0), load = s.load, t0 = Date.now(), skew = 3; // the clock runs three times as fast: 5.7 s a load, 5 s the limit
    const st = new Stamper({ ...cfg, store: s, now: () => t0 + (Date.now() - t0) * skew, timeoutMs: 5_000, baseDelayMs: 600_000, maxDelayMs: 600_000, fetch: (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch });
    s.load = async () => { await tick(1_900); return load(); };
    const out = await Promise.race([Promise.all([st.stamp(W(1)), st.stamp(W(5))]), tick(20_000).then(() => "stuck")]);
    expect(out).toMatchObject([{ status: "pending" }, { status: "pending" }]);
    expect(await load()).toHaveLength(2);
  }, 30_000);

  it("looks at the store in turn, so a stamp from another copy of the Worker is not taken for one to remove", async () => {
    onWorker();
    const there = new Map<string, QueuedStamp>(), seen = new Set<string>();
    let gate: Promise<void> | null = null, open = () => {};
    const s = { // one key a stamp, as OUTAGES.md says
      durable: true,
      load: async () => { for (const id of there.keys()) seen.add(id); const x = [...there.values()]; await gate; return x; },
      save: async (x: QueuedStamp[]) => { for (const id of seen) if (!x.some((y) => y.id === id)) there.delete(id); for (const y of x) { there.set(y.id, y); seen.add(y.id); } },
    };
    const st = new Stamper({ ...cfg, store: s, baseDelayMs: 60_000, fetch: (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch });
    await tick(20);
    gate = new Promise((r) => { open = r; });
    const p = st.stamp(W(1));
    await tick(10);
    there.set("other", { ...items(1)[0], id: "other", nextAttemptAt: Date.now() + 200_000 });
    void st.stats();
    await tick(10);
    gate = null; open();
    await p;
    expect([...there.keys()]).toContain("other");
  });

  it("stamps that come in during a run do not each read the store again", async () => {
    onWorker();
    const s = store(3), load = s.load;
    let loads = 0, open = () => {};
    const gate = new Promise<void>((r) => { open = r; });
    s.load = () => { loads++; return load(); };
    const f = (async (_: unknown, i: RequestInit) => { if ((i.body as Uint8Array)[0] === 120) await gate; return taken(); }) as unknown as typeof fetch; // the run waits
    const st = new Stamper({ ...cfg, store: s, fetch: f });
    await tick(30);
    loads = 0;
    for (let n = 1; n < 21; n++) { await st.stamp(W(n)); await tick(2); }
    open();
    await until(async () => (await load()).length === 0);
    await tick(50);
    expect(loads).toBeLessThan(20 * 2 + 6); // before and after each call, and the run's own
  });

  it("a first call that is slow, not ended, is not sent a second time", async () => {
    onWorker();
    const sent: number[] = [], s = store(0), t0 = Date.now();
    let open = () => {};
    const gate = new Promise<void>((r) => { open = r; });
    const f = (async (_: unknown, i: RequestInit) => { const n = (i.body as Uint8Array)[1]; sent.push(n); if (n === 1) await gate; return taken(); }) as unknown as typeof fetch;
    const st = new Stamper({ ...cfg, store: s, fetch: f, timeoutMs: 5_000, now: () => t0 + (Date.now() - t0) * 10 }); // ten times as fast: 15 s is the limit
    await tick(30);
    const a = st.stamp(W(1));
    await tick(2_200);
    await st.stamp(W(5));
    await tick(50);
    open();
    await a;
    await tick(50);
    expect(sent).toEqual([1, 5]);
    expect((await st.stats()).stamped).toBe(2);
  });

  it("a run that read the store before stamp() removed its answered stamp leaves that one alone", async () => {
    onWorker();
    const sent: number[] = [], s = store(0), st = new Stamper({ ...cfg, store: s, fetch: (async (_: unknown, i: RequestInit) => { sent.push((i.body as Uint8Array)[1]); return taken(); }) as unknown as typeof fetch });
    await tick(30);
    const own = st as unknown as { withStore<T>(f: () => Promise<T>): Promise<T>; answered: Set<string> };
    // stamp() has its answer and waits for its turn; the run gets in first and starts sending another one.
    await s.save(items(1));
    let open = () => {};
    const hold = new Promise<void>((r) => { open = r; }), real = own.withStore.bind(st);
    let n = 0;
    own.withStore = (async (f: () => Promise<unknown>) => { if (++n === 2) await hold; return real(f); }) as typeof own.withStore;
    const a = st.stamp(W(1));
    await until(() => sent.length === 1 && n === 2);
    let go = () => {};
    const slow = new Promise<void>((r) => { go = r; });
    const send = (st as unknown as { send: (...x: unknown[]) => Promise<unknown> }).send.bind(st);
    (st as unknown as { send: unknown }).send = async (...x: unknown[]) => { await slow; return send(...x); };
    const run = st.flush({ force: true });
    await tick(30);
    open(); await a;
    go(); await run;
    expect(sent.filter((x) => x === 1)).toHaveLength(1);
  });

  it("one flush() sends all of it, however long that takes, and each stamp once", async () => {
    onWorker();
    let now = 1_000_000;
    const told: string[] = [], s = store(30);
    const st = new Stamper({ ...cfg, store: s, now: () => now, onReceipt: (id) => told.push(id), fetch: (async () => { now += 2_000; return taken(); }) as unknown as typeof fetch });
    expect(await st.flush()).toBe(0);
    expect(await s.load()).toEqual([]);
    expect(new Set(told).size).toBe(30);
    expect(told).toHaveLength(30);
  });

  it("does not press a service that hangs again right after it came back", async () => {
    onWorker();
    let now = 1_000_000, calls = 0, up = true;
    const f = (async () => { calls++; if (up) { up = false; return taken(); } now += 10_000; throw new DOMException("t", "TimeoutError"); }) as unknown as typeof fetch;
    const s = store(0), st = new Stamper({ ...cfg, store: s, now: () => now, random: () => 1, baseDelayMs: 60_000, fetch: f });
    up = false; await st.stamp(W(1));
    await s.save([...(await s.load()), ...items(6).map((x) => ({ ...x, nextAttemptAt: now + 200_000 }))]);
    up = true; calls = 0;
    await st.stamp(W(2), { evenIfDown: true });
    await tick(150);
    expect(calls).toBeLessThanOrEqual(3);
  });

  it("a run that waits for a store another request left locked is not taken for dead", async () => {
    onWorker();
    let now = 1_000_000;
    const told: string[] = [], s = store(3), save = s.save;
    const st = new Stamper({ ...cfg, store: s, now: () => now, timeoutMs: 20_000, onReceipt: (id) => told.push(id), fetch: (async () => taken()) as unknown as typeof fetch });
    vi.stubGlobal("setInterval", () => 0); // its timers end with it
    const kicked = st as unknown as { withStore(f: () => Promise<unknown>): Promise<unknown> };
    void kicked.withStore(() => new Promise(() => {})); // its request ended
    const run = st.flush();
    for (let i = 0; i < 4; i++) { await tick(300); now += 7_000; void st.flush(); }
    expect(await run).toBe(0);
    expect(told).toHaveLength(3);
    s.save = save;
  });

  it("starts with the first stamp on a Worker too old to say what it is", async () => {
    const real = globalThis.setTimeout, s = store(2);
    vi.stubGlobal("navigator", undefined);
    vi.stubGlobal("setTimeout", () => { throw new Error("Disallowed operation called within global scope"); });
    const st = new Stamper({ ...cfg, store: s, fetch: (async () => taken()) as unknown as typeof fetch });
    vi.stubGlobal("setTimeout", real);
    await st.stamp(W(1));
    await until(async () => (await s.load()).length === 0);
    expect(await s.load()).toEqual([]);
  });

  it("a stamp queued while the emptied queue is looked at once more is not forgotten", async () => {
    onWorker();
    const s = store(0), st = new Stamper({ ...cfg, store: s, baseDelayMs: 60_000, fetch: (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch });
    await tick(20);
    const load = s.load;
    let n = 0, open = () => {};
    const gate = new Promise<void>((r) => { open = r; });
    s.load = async () => { const x = await load(); if (++n === 3) await gate; return x; }; // the look after the run
    const own = st as unknown as { kick(ms: number): void; wanted: boolean };
    own.kick(0);
    await until(() => n === 3);
    s.load = load;
    const p = st.stamp(W(1));
    await tick(20);
    open();
    await p;
    await tick(20);
    expect(own.wanted).toBe(true);
  });

  it("saves what it did as it goes, and a later healthy stamp goes on after a run was cut off", async () => {
    stubProcess({ getBuiltinModule: () => ({ waitUntil: () => {} }) }); vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    let now = 1_000_000, calls = 0, gone = false;
    const f = (async () => { calls++; if (gone) return new Promise(() => {}); now += 1_000; if (calls === 9) gone = true; return Response.json({ stamped: true, receipt: {} }); }) as unknown as typeof fetch;
    const s = store(12), st = new Stamper({ ...cfg, store: s, fetch: f, now: () => now });
    await until(() => calls === 10); // the request ends during the tenth
    expect((await s.load()).length).toBeLessThan(12);
    gone = false; calls = 100;
    now += 60_000;
    await tick(1_100);
    expect((await st.stamp(W(1))).status).toBe("stamped");
    await until(async () => (await s.load()).length === 0);
    expect(await s.load()).toEqual([]);
  });
});

describe("a service that stops answering", () => {
  it("costs the agent one timeout, is told once each way, and everything goes out as soon as it is back", async () => {
    const { s, f } = api(), said: ConnectionState[] = [];
    let skew = 0;
    const st = new Stamper({ apiUrl: "https://api.test/", apiKey: "k", fetch: f, blind: false, timeoutMs: 40, baseDelayMs: 150, maxDelayMs: 60_000, random: () => 1, now: () => Date.now() + skew, onConnection: (c) => said.push(c) });
    expect((await st.stamp(W(1))).status).toBe("stamped");
    expect(st.connection).toEqual({ state: "up", host: "api.test" });
    s.silent = true;
    expect(await st.stamp(W(2))).toMatchObject({ status: "pending", reason: "timeout" });
    const calls = s.calls, t = Date.now();
    for (let n = 3; n < 9; n++) expect(await st.stamp(W(n))).toMatchObject({ status: "pending", reason: "timeout" });
    expect(Date.now() - t).toBeLessThan(40);
    expect(s.calls).toBe(calls);
    expect(st.connection).toMatchObject({ state: "down", reason: "timeout" });
    skew = 90_000; // the outage lasted
    s.silent = false;
    await until(async () => (await st.stats()).pending === 0);
    expect(await st.stats()).toEqual({ stamped: 8, dropped: 0, pending: 0 });
    expect(said.map((c) => c.state)).toEqual(["down", "up"]);
    expect(said[1].downMs).toBeGreaterThanOrEqual(90_000);
    expect(s.late[0]).toBeNull();
    for (const l of s.late.slice(1)) expect(l).toMatch(/^(89|9\d);timeout$/);
  });

  it("a stamp tries for itself again once the outage is half a minute old", async () => {
    const { s, f } = api();
    let now = 1_000_000;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, timeoutMs: 20, baseDelayMs: 60_000, now: () => now, onConnection: () => {} });
    s.silent = true;
    await st.stamp(W(1));
    s.silent = false;
    expect((await st.stamp(W(2))).status).toBe("pending");
    now += 30_000;
    expect((await st.stamp(W(3))).status).toBe("stamped");
    await until(async () => (await st.stats()).pending === 0);
    expect((await st.stats()).stamped).toBe(3);
  });

  it("says it on the console when nobody listens, and an error or a refusal is not an outage", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const busy = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: (async () => Response.json({}, { status: 503 })) as unknown as typeof fetch, blind: false, baseDelayMs: 60_000 });
    await busy.stamp(W(1));
    expect(warn).not.toHaveBeenCalled();
    const { s, f } = api();
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "secret-key", fetch: f, blind: false, timeoutMs: 20, baseDelayMs: 10 });
    s.silent = true;
    await st.stamp(W(1));
    s.silent = false;
    await until(async () => (await st.stats()).pending === 0);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/no answer from api\.test \(timeout\)\. Signing still works\. Stamps wait in memory/);
    expect(lines[1]).toMatch(/answers again after/);
    expect(lines.join()).not.toContain("secret-key");
  });

  it("a queued stamp that is refused later is not dropped without a word", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let status = 503;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: (async () => Response.json({ reject_reason: "key_revoked" }, { status })) as unknown as typeof fetch, blind: false, baseDelayMs: 5, maxDelayMs: 10 });
    await st.stamp(W(1)); await st.stamp(W(2));
    status = 422;
    await until(async () => (await st.stats()).pending === 0);
    expect(warn.mock.calls.map((c) => String(c[0])).filter((x) => x.includes("key_revoked"))).toHaveLength(1);
  });

  /** A durable store in memory, as fileStampStore is on disk. */
  const kept = (items: QueuedStamp[] = []) => { const m = { ...memoryStampStore(), durable: true, loads: 0 }, load = m.load; m.save(items); m.load = () => { m.loads++; return load(); }; return m; };
  const old = (n: number, dueIn: number): QueuedStamp => ({ id: String(n).repeat(64), wire: btoa(String.fromCharCode(...W(n))), queuedAt: Date.now() - 60_000 + n, attempts: 5, nextAttemptAt: Date.now() + dueIn, lastError: "timeout" });

  it("sends the stamps that are not due yet too, when the service comes back in the middle of a run", async () => {
    const { s, f } = api(), store = memoryStampStore();
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, timeoutMs: 20, baseDelayMs: 60_000, store, onConnection: () => {} });
    s.silent = true;
    await st.stamp(W(5));
    s.silent = false;
    await store.save([old(1, 240_000), old(2, -1), old(3, -1), old(4, -1)]); // the oldest waits longest
    s.slow = 10;
    await st.flush();
    await until(async () => (await st.stats()).pending === 0, 500);
    expect(await st.stats()).toMatchObject({ stamped: 4, pending: 0 });
  });

  it("a proxy that refuses everyone does not make it send, and lose, every stamp that waits", async () => {
    let step: "none" | "proxy" = "none";
    const f = (async () => { if (step === "none") throw new TypeError("offline"); return Response.json({}, { status: 403 }); }) as unknown as typeof fetch;
    const store = memoryStampStore(), st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, baseDelayMs: 60_000, store, onConnection: () => {}, onError: () => {} });
    await st.stamp(W(5));
    await store.save([old(1, 240_000), old(2, 240_000), old(3, 240_000)]);
    step = "proxy";
    expect((await st.stamp(W(6), { evenIfDown: true })).status).toBe("rejected");
    await tick(50);
    expect((await st.stats()).pending).toBe(3);
  });

  it("stamps an earlier process queued without trying survive a restart with a wrong API key", async () => {
    let status = 401;
    const f = (async () => (status === 401 ? Response.json({ error: "invalid_api_key" }, { status }) : Response.json({ stamped: true, receipt: {} }))) as unknown as typeof fetch;
    const store = kept([{ ...old(1, -1), attempts: 0, lastError: "queued" }, { ...old(2, -1), attempts: 0, lastError: "queued" }]), told: string[] = [];
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "wrong", fetch: f, blind: false, mode: "background", baseDelayMs: 60_000, store, onKeyRefused: (r) => told.push(r) });
    await until(() => told.length > 0);
    await tick(20);
    expect(await st.stats()).toEqual({ stamped: 0, dropped: 0, pending: 2 });
    await st.stamp(W(7)); // its own, never accepted: refused at once, as before
    await until(async () => (await st.stats()).pending === 2);
    status = 200;
    const next = new Stamper({ apiUrl: "https://api.test", apiKey: "right", fetch: f, blind: false, store });
    expect(await next.flush({ force: true })).toBe(0);
  });

  it.each([403, 404, 407])("a proxy's own %i page after a restart keeps what waits on disk, and counts as the network", async (status) => {
    let blocked = true;
    const late: Array<string | null> = [], errors: string[] = [];
    const f = (async (_: unknown, i: RequestInit) => {
      if (blocked) return new Response(status === 407 ? '"no"' : "<html>Blocked</html>", { status });
      late.push(new Headers(i.headers).get("Vernot-Late"));
      return Response.json({ stamped: true, receipt: {} });
    }) as unknown as typeof fetch;
    const id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", W(1)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const store = kept([{ ...old(1, -1), id, attempts: 0, lastError: "queued", queuedAt: Date.now() - 60_000 }]);
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, baseDelayMs: 60_000, store, onError: (_i, r) => errors.push(r) });
    expect(await st.flush({ force: true })).toBe(1);
    // The same message again, still blocked: it waits on, and is not refused.
    expect(await st.stamp(W(1))).toMatchObject({ status: "pending", reason: `http ${status}, not an answer from VERNOT` });
    blocked = false;
    expect(await st.flush({ force: true })).toBe(0);
    expect(errors).toEqual([]);
    expect(late).toEqual([expect.stringMatching(/^6\d;network$/)]);
  });

  it("one connection reset costs one stamp its answer: the next one asks for itself", async () => {
    let n = 0;
    const f = (async () => { if (++n === 1) throw new TypeError("ECONNRESET"); return Response.json({ stamped: true, receipt: {} }); }) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, baseDelayMs: 60_000, onConnection: () => {} });
    expect((await st.stamp(W(1))).status).toBe("pending");
    expect((await st.stamp(W(2))).status).toBe("stamped");
  });

  it("a caller told pending hears of the receipt, or the refusal, when the same message is answered in another call", async () => {
    for (const how of ["before", "during"] as const) for (const status of [200, 422]) {
      let blocked = true, open = () => {};
      const told: string[] = [], held = new Promise<void>((r) => { open = r; });
      const f = (async () => {
        if (blocked) throw new TypeError("offline");
        await held;
        return status === 200 ? Response.json({ stamped: true, receipt: {} }) : Response.json({ stamped: false, reject_reason: "stale" }, { status });
      }) as unknown as typeof fetch;
      const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, baseDelayMs: 60_000, store: kept(), onConnection: () => {}, onReceipt: (id) => told.push(id), onRejected: (id) => told.push(id), onError: () => {} });
      let first = how === "before" ? await st.stamp(W(1)) : null;
      blocked = false;
      const p = st.stamp(W(1));
      if (!first) { await tick(10); blocked = true; first = await st.stamp(W(1)); blocked = false; }
      expect(first.status).toBe("pending");
      open();
      expect((await p).status).toBe(status === 200 ? "stamped" : "rejected");
      await until(() => told.length > 0);
      expect(told).toEqual([(first as { id: string }).id]);
      expect((await st.stats()).pending).toBe(0);
    }
  });

  it("a proxy's page does not mean that the service answers again", async () => {
    let step: "none" | "page" | "ok" = "none";
    const said: string[] = [];
    const f = (async () => {
      if (step === "none") throw new TypeError("offline");
      return step === "page" ? new Response("<html>Log in</html>", { status: 403 }) : Response.json({ stamped: true, receipt: {} });
    }) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, baseDelayMs: 60_000, store: kept(), onConnection: (c) => { said.push(c.state); } });
    await st.stamp(W(1));
    step = "page";
    await st.flush({ force: true });
    expect([said, st.connection.state]).toEqual([["down"], "down"]);
    step = "ok";
    await st.flush({ force: true });
    expect(said).toEqual(["down", "up"]);
  });

  it("stamps that all go well leave nothing behind in memory", async () => {
    const f = (async () => Response.json({ stamped: true, receipt: {} })) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, store: kept() });
    await tick(20);
    for (let i = 1; i <= 50; i++) await st.stamp(W(i));
    const sizes = Object.values(st as unknown as Record<string, unknown>).map((x) => (x instanceof Set || x instanceof Map ? x.size : 0));
    expect(Math.max(...sizes)).toBe(0);
  });

  it("stamping a message again while it waits on disk keeps its reference, and a refused key does not remove it", async () => {
    const refs: Array<string | null> = [];
    let step: "none" | "key" | "ok" = "none";
    const f = (async (_: unknown, i: RequestInit) => {
      if (step === "none") throw new TypeError("offline");
      if (step === "key") return Response.json({ error: "invalid_api_key" }, { status: 401 });
      refs.push(new Headers(i.headers).get("Vernot-Reference"));
      return Response.json({ stamped: true, receipt: {} });
    }) as unknown as typeof fetch;
    const store = kept(), st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, baseDelayMs: 60_000, store, onConnection: () => {} });
    await st.stamp(W(1), { reference: "order 7" });
    step = "key";
    expect(await st.stamp(W(1), { evenIfDown: true })).toMatchObject({ status: "pending", reason: "invalid_api_key" });
    step = "ok";
    expect((await st.stamp(W(1), { evenIfDown: true })).status).toBe("stamped");
    expect(refs).toEqual(["order 7"]);
    expect((await st.stats()).pending).toBe(0);
  });

  it("hands the store a changed stamp as a new object, so it can tell what changed", async () => {
    const store = kept(), load = store.load, save = store.save, given = new Set<QueuedStamp>(), changed: string[] = [];
    store.load = async () => { const x = await load(); for (const i of x) given.add(i); return x; };
    store.save = (x) => { for (const i of x) if (!given.has(i)) changed.push(String(i.reference)); return save(x); };
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", blind: false, baseDelayMs: 60_000, store, onConnection: () => {}, timeoutMs: 20, fetch: ((_: unknown, i: RequestInit) => new Promise((_r, no) => i.signal!.addEventListener("abort", () => no(i.signal!.reason)))) as unknown as typeof fetch });
    await st.stamp(W(1));
    changed.length = 0;
    await st.stamp(W(1), { reference: "order 7" });
    expect(changed).toEqual(["order 7"]);
  });

  it("a reference given while the message is on its first call still arrives", async () => {
    const refs: Array<string | null> = [], gate = { open: () => {} }, held = new Promise<void>((r) => { gate.open = r; });
    const f = (async (_: unknown, i: RequestInit) => { refs.push(new Headers(i.headers).get("Vernot-Reference")); if (refs.length === 1) await held; return Response.json({ stamped: true, receipt: {} }); }) as unknown as typeof fetch;
    const store = kept(), st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, store });
    const p = st.stamp(W(1));
    await until(() => refs.length === 1);
    await store.save((await store.load()).map((x) => ({ ...x, reference: "order 8" }))); // from another process
    gate.open();
    expect((await p).status).toBe("stamped");
    await until(() => refs.length === 2);
    expect(refs).toEqual([null, "order 8"]);
    await until(async () => (await st.stats()).pending === 0);
    expect(await st.stats()).toEqual({ stamped: 1, dropped: 0, pending: 0 });
  });

  it("and leaves no mark that hides a later receipt", async () => {
    let up = true, n = 0;
    const got: string[] = [], store = kept();
    const f = (async () => { n++; if (!up) throw new TypeError("offline"); if (n === 1) await store.save((await store.load()).map((x) => ({ ...x, reference: "order 8" }))); return Response.json({ stamped: true, receipt: {} }); }) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, baseDelayMs: 60_000, store, onConnection: () => {}, onReceipt: (id) => got.push(id) });
    await tick(20);
    (st as unknown as { kick: unknown }).kick = () => {}; // the run comes later than the calls below
    await st.stamp(W(1));
    await st.stamp(W(1));
    up = false;
    expect((await st.stamp(W(1))).status).toBe("pending");
    up = true;
    expect(await st.flush({ force: true })).toBe(0);
    expect(got).toHaveLength(1);
  });

  it("nor from a caller who stamps it again and gets no answer", async () => {
    let up = true, n = 0;
    const got: string[] = [], store = kept();
    const f = (async () => { n++; if (!up) throw new TypeError("offline"); if (n === 1) await store.save((await store.load()).map((x) => ({ ...x, reference: "order 8" }))); return Response.json({ stamped: true, receipt: {} }); }) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, baseDelayMs: 60_000, store, onConnection: () => {}, onReceipt: (id) => got.push(id) });
    await tick(20);
    (st as unknown as { kick: unknown }).kick = () => {}; // the run comes later than the calls below
    await st.stamp(W(1));
    up = false;
    expect((await st.stamp(W(1))).status).toBe("pending");
    up = true;
    expect(await st.flush({ force: true })).toBe(0);
    expect(got).toHaveLength(1);
  });

  it("a wrong API key ends only the stamps this process queued, never those of another one", async () => {
    const store = kept(), errors: string[] = [];
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "wrong", fetch: (async () => Response.json({ error: "invalid_api_key" }, { status: 401 })) as unknown as typeof fetch, blind: false, mode: "background", store, onError: (_i, r) => errors.push(r) });
    await tick(20);
    await store.save([{ ...old(1, -1), attempts: 0, lastError: "queued" }]); // from a process with a good key
    expect(await st.flush({ force: true })).toBe(1);
    expect(errors).toEqual([]);
    const own = kept(), one = new Stamper({ apiUrl: "https://api.test", apiKey: "wrong", fetch: (async () => Response.json({ error: "invalid_api_key" }, { status: 401 })) as unknown as typeof fetch, blind: false, mode: "background", store: own, onError: (_i, r) => errors.push(r) });
    await one.stamp(W(2));
    await until(() => errors.length > 0);
    expect(errors).toEqual(["invalid_api_key"]);
    expect((await one.stats()).pending).toBe(0);
  });

  it("notices an outage after the clock was put back", async () => {
    let now = 1e12, up = true;
    const said: string[] = [];
    const f = (async () => { if (up) return Response.json({ stamped: true, receipt: {} }); throw new TypeError("offline"); }) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, now: () => now, baseDelayMs: 60_000, onConnection: (c) => { said.push(c.state); } });
    await st.stamp(W(1));
    now -= 3_600_000; up = false;
    await st.stamp(W(2));
    expect(said).toEqual(["down"]);
  });

  it("asks again after a timeout when the clock was put back meanwhile", async () => {
    let now = 1e12, up = false;
    const f = ((_: unknown, i: RequestInit) => (up ? Promise.resolve(Response.json({ stamped: true, receipt: {} })) : new Promise((_r, no) => i.signal!.addEventListener("abort", () => no(i.signal!.reason))))) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, now: () => now, timeoutMs: 20, baseDelayMs: 60_000, onConnection: () => {} });
    await st.stamp(W(1));
    now -= 3_600_000; up = true;
    expect((await st.stamp(W(2))).status).toBe("stamped");
  });

  it("asks for a stamp made after close(), as nothing would send it later", async () => {
    let up = false;
    const f = ((_: unknown, i: RequestInit) => (up ? Promise.resolve(Response.json({ stamped: true, receipt: {} })) : new Promise((_r, no) => i.signal!.addEventListener("abort", () => no(i.signal!.reason))))) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, timeoutMs: 20, baseDelayMs: 60_000, onConnection: () => {} });
    await st.stamp(W(1));
    await st.close({ timeoutMs: 0 });
    up = true;
    expect((await st.stamp(W(2))).status).toBe("stamped");
  });

  it("looks again for a store that could not be read at the start", async () => {
    let there = false;
    const m = kept([{ ...old(1, -1) }]), load = m.load, sent: number[] = [];
    m.load = () => (there ? load() : []);
    const save = m.save;
    m.save = (x) => { if (there) return save(x); }; // as on disk: what could not be read is not replaced
    const store = Object.defineProperty(m, "unread", { get: () => !there });
    new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: (async () => { sent.push(1); return Response.json({ stamped: true, receipt: {} }); }) as unknown as typeof fetch, blind: false, store, baseDelayMs: 10, maxDelayMs: 30 });
    await tick(15);
    expect(sent).toEqual([]);
    there = true;
    await until(() => sent.length === 1);
    expect(sent).toEqual([1]);
  });

  it("so does one given while a queue run holds an older copy", async () => {
    const refs: Array<string | null> = [], gate = { open: () => {} }, held = new Promise<void>((r) => { gate.open = r; }), first = { open: () => {} }, one = new Promise<void>((r) => { first.open = r; });
    const f = (async (_: unknown, i: RequestInit) => {
      if ((i.body as Uint8Array)[1] === 3) { await held; return Response.json({ stamped: true, receipt: {} }); } // the run waits on this one
      refs.push(new Headers(i.headers).get("Vernot-Reference"));
      if (refs.length === 1) await one;
      return Response.json({ stamped: true, receipt: {} });
    }) as unknown as typeof fetch;
    const store = kept(), st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, store });
    await tick(20);
    await store.save([old(3, -1)]);
    const p = st.stamp(W(1));
    await until(() => refs.length === 1);
    const run = st.flush({ force: true });
    await tick(20);
    await store.save((await store.load()).map((x) => (x.id.startsWith("333") ? x : { ...x, reference: "order 8" })));
    first.open();
    await p;
    gate.open();
    await run;
    await until(() => refs.includes("order 8"));
    expect(refs).toContain("order 8");
    await until(async () => (await st.stats()).pending === 0);
    expect(await st.stats()).toEqual({ stamped: 2, dropped: 0, pending: 0 });
  });

  it("does not spin while a first call is slow", async () => {
    const { s, f } = api(), store = kept();
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, timeoutMs: 200, baseDelayMs: 10, maxDelayMs: 100, store, onConnection: () => {} });
    s.silent = true;
    const p = st.stamp(W(1));
    await tick(150);
    expect(store.loads).toBeLessThan(10);
    expect(s.calls).toBe(1);
    s.silent = false;
    await p;
    await until(async () => (await st.stats()).pending === 0);
  });

  it("a stamp the caller got the receipt for is not sent again by a run that started before", async () => {
    let open = () => {};
    const gate = new Promise<void>((r) => { open = r; }), sent: number[] = [], told: string[] = [];
    const f = (async (_: unknown, init: RequestInit) => {
      const n = (init.body as Uint8Array)[1];
      sent.push(n);
      if (n === 1) await gate; // the run waits on the oldest
      else await tick(20);
      return Response.json({ stamped: true, receipt: {} });
    }) as unknown as typeof fetch;
    const store = kept(), st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, store, onReceipt: (id) => told.push(id) });
    await tick(20);
    await store.save([old(1, -1)]);
    const p = st.stamp(W(3));
    await until(() => sent.includes(3));
    const run = st.flush({ force: true });
    expect((await p).status).toBe("stamped");
    open();
    await run;
    expect(sent).toEqual([3, 1]);
    expect(told).toHaveLength(1);
    expect((await st.stats()).stamped).toBe(2);
  });

  it("a trail's closing record and a traced message get their receipts right after a dropped call", async () => {
    const { f } = api(), me = await createIdentity(), peer = await createIdentity();
    let drop = false;
    const g = ((u: string, i: RequestInit) => { if (!drop) return f(u, i); drop = false; return Promise.reject(new TypeError("reset")); }) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: g, signerPublicKey: me.publicKey, baseDelayMs: 60_000, onConnection: () => {} });
    const v = vernot({ identity: me, peers: [publicRecord(peer)] });
    const t = new Trail(v, { to: peer.keyId, stamper: st, stopCheck: false });
    await t.call("1", "look", {});
    await t.flush();
    drop = true;
    await t.call("2", "look", {});
    await t.seal();
    await t.flush();
    expect(t.records.map((r) => r.stamp?.status)).toEqual(["stamped", "pending", "stamped"]);
    drop = true;
    const signed = async (id: string) => v.sign({ id, type: "task_request", content: "x", confidence: null, metadata: {}, timestamp: new Date().toISOString(), signature: "" }, peer.keyId);
    await st.stamp(await signed("task_0000000000000000001a"));
    expect((await stampTraced(st, await signed("task_0000000000000000001b"))).status).toBe("stamped");
  });

  it("sends what waited once a stamp is taken, not at the first error page, and does not press a service that is starting", async () => {
    let step: "none" | "busy" | "ok" = "none", calls = 0;
    const f = (async () => { calls++; if (step === "none") throw new TypeError("offline"); return step === "busy" ? Response.json({}, { status: 503 }) : Response.json({ stamped: true, receipt: {} }); }) as unknown as typeof fetch;
    const store = memoryStampStore(), st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, baseDelayMs: 200, random: () => 1, store, onConnection: () => {} });
    await st.stamp(W(5));
    step = "busy";
    await store.save([old(1, 240_000), old(2, 240_000), old(3, 240_000)]);
    await st.stamp(W(6), { evenIfDown: true });
    expect(st.connection.state).toBe("up");
    calls = 0;
    await tick(150);
    expect(calls).toBe(0);
    step = "ok";
    expect((await st.stamp(W(7))).status).toBe("stamped");
    await until(async () => (await st.stats()).pending === 0, 500);
    expect((await st.stats()).pending).toBe(0);
  });

  it("an async onConnection that fails does not end the program", async () => {
    const lost: unknown[] = [], on = (e: unknown) => lost.push(e);
    process.on("unhandledRejection", on);
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch, blind: false, baseDelayMs: 60_000, onConnection: async () => { throw new Error("the alert failed too"); } });
    await st.stamp(W(1));
    await tick(30);
    process.off("unhandledRejection", on);
    expect(lost).toEqual([]);
  });

  it("a store that fails for a moment costs no receipt and leaves no stamp behind", async () => {
    const { f } = api(), store = kept(), save = store.save;
    let fail = 0;
    store.save = (x) => { if (fail-- === 1) throw new Error("lost the store"); return save(x); };
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, store });
    await tick(20); // its first look at the store is over
    fail = 1;
    expect((await st.stamp(W(1))).status).toBe("stamped"); // not saved first, and the service took it
    expect((st as unknown as { calling: Set<string> }).calling.size).toBe(0);
    fail = 2; // saved, answered, and then not removed
    expect((await st.stamp(W(1))).status).toBe("stamped");
    expect((await st.stats()).stamped).toBe(2);
    expect((await st.stats()).pending).toBe(1); // sent again later, unbilled
  });

  it("a store that is broken and a service that does not answer: the caller is told", async () => {
    const store = kept(), st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch, blind: false, store, onConnection: () => {} });
    await tick(20);
    store.save = () => { throw new Error("lost the store"); };
    await expect(st.stamp(W(1))).rejects.toThrow("lost the store");
    expect((st as unknown as { calling: Map<string, unknown> }).calling.size).toBe(0);
  });

  it("keeps the stamp when apiUrl is a path on the page's own site", async () => {
    const said: ConnectionState[] = [];
    const st = new Stamper({ apiUrl: "/vernot", apiKey: "k", fetch: (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch, blind: false, baseDelayMs: 60_000, onConnection: (c) => said.push(c) });
    expect(await st.stamp(W(1))).toMatchObject({ status: "pending", reason: "network: offline" });
    expect(said).toMatchObject([{ state: "down", host: "/vernot" }]);
    expect((await st.stats()).pending).toBe(1);
  });

  it("a trail that needs its receipts asks again at once after a dropped call", async () => {
    const { s, f } = api(), me = await createIdentity(), peer = await createIdentity();
    let drop = false;
    const g = ((u: string, i: RequestInit) => { if (!drop) return f(u, i); drop = false; return Promise.reject(new TypeError("reset")); }) as unknown as typeof fetch;
    const st = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: g, signerPublicKey: me.publicKey, baseDelayMs: 60_000, onConnection: () => {} });
    const t = new Trail(vernot({ identity: me, peers: [publicRecord(peer)] }), { to: peer.keyId, stamper: st, stamp: "required", stopCheck: false });
    await t.call("1", "look", {});
    drop = true;
    await expect(t.call("2", "look", {})).rejects.toThrow();
    const n = s.calls;
    await t.call("3", "look", {});
    expect(s.calls).toBeGreaterThan(n);
  });
});

describe("Connection", () => {
  const timeout = () => Object.assign(new Error("t"), { name: "TimeoutError" });
  class Agent { static made = 0; id = ++Agent.made; closed = false; async close() { this.closed = true; } async destroy() {} }
  /** The runtime's fetch: `dead` holds the connections that no longer answer. */
  function runtime() {
    Agent.made = 0;
    vi.stubGlobal(Symbol.for("undici.globalDispatcher.2") as never, undefined as never);
    (globalThis as any)[Symbol.for("undici.globalDispatcher.2")] = new Agent();
    const dead = new Set<unknown>(), used: unknown[] = [];
    vi.stubGlobal("Deno", undefined);
    vi.stubGlobal("fetch", async (_: unknown, init?: { dispatcher?: Agent }) => { used.push(init?.dispatcher); if (dead.has(init?.dispatcher)) throw timeout(); return new Response("ok"); });
    return { dead, used };
  }
  afterEach(() => { delete (globalThis as any)[Symbol.for("undici.globalDispatcher.2")]; });

  it("moves to a new connection after a timeout, once for all calls that were on the old one", async () => {
    const { dead, used } = runtime(), c = new Connection();
    await c.fetch("https://x");
    dead.add(undefined);
    await Promise.allSettled([1, 2, 3].map(() => c.fetch("https://x")));
    expect((await c.fetch("https://x")).ok).toBe(true);
    const line = used.at(-1);
    expect(line).toBeInstanceOf(Agent);
    dead.add(line);
    await expect(c.fetch("https://x")).rejects.toThrow();
    expect((line as Agent).closed).toBe(true);
    await c.fetch("https://x");
    expect(used.at(-1)).not.toBe(line);
    expect(Agent.made).toBe(3);
  });

  it("stays on the app's own connections after an error that is not a timeout, and goes back to them when a new one never works", async () => {
    const { dead, used } = runtime(), c = new Connection();
    await expect(c.call(async () => { throw new TypeError("refused"); }, isTimeout)).rejects.toThrow("refused");
    await c.fetch("https://x");
    expect(used.at(-1)).toBeUndefined();
    dead.add(undefined);
    await c.fetch("https://x").catch(() => {});
    await expect(c.call(async () => { throw new TypeError("unknown certificate"); }, isTimeout)).rejects.toThrow();
    dead.clear();
    await c.fetch("https://x");
    expect(used.at(-1)).toBeUndefined();
  });

  it("does not go back to the dead connection when the first new one times out too, as in a longer outage", async () => {
    const { dead, used } = runtime(), c = new Connection();
    dead.add(undefined);
    await c.fetch("https://x").catch(() => {});
    await expect(c.call(async () => { throw timeout(); }, isTimeout)).rejects.toThrow();
    expect((await c.fetch("https://x")).ok).toBe(true);
    expect(used.at(-1)).toBeInstanceOf(Agent);
  });

  it("does not go back to the dead connection while calls fail at once, and asks the app's own now and then", async () => {
    const { dead, used } = runtime(), c = new Connection();
    const offline = () => c.call(async (f) => { await f("https://x"); throw new TypeError("fetch failed", { cause: { code: "ENETUNREACH" } }); }, isTimeout).catch(() => {});
    dead.add(undefined);
    await c.fetch("https://x").catch(() => {});
    for (let i = 0; i < 4; i++) await offline();
    expect(used.slice(1)).not.toContain(undefined);
    expect((await c.fetch("https://x")).ok).toBe(true);
    const d = new Connection();
    await d.fetch("https://x").catch(() => {});
    used.length = 0;
    for (let i = 0; i < 7; i++) await d.call(async (f) => { await f("https://x").catch(() => {}); throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }); }, isTimeout).catch(() => {});
    expect(used.map((x) => x === undefined)).toEqual([false, false, false, false, false, true, false]);
  });

  it("takes a connection cut during the TLS handshake for the network, not for a certificate", async () => {
    const { dead, used } = runtime(), c = new Connection();
    dead.add(undefined);
    await c.fetch("https://x").catch(() => {});
    await c.call(async () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("Client network socket disconnected before secure TLS connection was established"), { code: "ECONNRESET" }) }); }, isTimeout).catch(() => {});
    expect((await c.fetch("https://x")).ok).toBe(true);
    expect(used.at(-1)).toBeInstanceOf(Agent);
  });

  it("leaves a proxy pool the app set up itself alone, and renews the one Node makes from the environment", async () => {
    for (const [env, own] of [[{}, true], [{ NODE_USE_ENV_PROXY: "1" }, false]] as const) {
      const { dead, used } = runtime();
      class Env extends Agent {}
      Object.defineProperty(Env, "name", { value: "EnvHttpProxyAgent" });
      (globalThis as any)[Symbol.for("undici.globalDispatcher.2")] = new Env();
      stubProcess({ env, execArgv: [] });
      dead.add(undefined);
      const c = new Connection();
      await c.fetch("https://x").catch(() => {});
      await c.fetch("https://x").catch(() => {});
      expect(used.at(-1) === undefined).toBe(own);
    }
  });

  it("the undici 8 package beside an older fetch: the new pool goes through its wrapper, and one that does not fit is left at once", async () => {
    const one = Symbol.for("undici.globalDispatcher.1"), was = (globalThis as any)[one];
    class Wrapper { constructor(readonly inner: Agent) {} }
    Object.defineProperty(Wrapper, "name", { value: "Dispatcher1Wrapper" });
    try {
      for (const [version, wraps] of [["7.30.4", true], ["8.14.1", false]] as const) {
        const { dead, used } = runtime();
        (globalThis as any)[one] = new Wrapper(new Agent());
        stubProcess({ versions: { ...process.versions, undici: version } });
        dead.add(undefined);
        const c = new Connection();
        await c.fetch("https://x").catch(() => {});
        expect((await c.fetch("https://x")).ok).toBe(true);
        expect(used.at(-1) instanceof Wrapper).toBe(wraps);
      }
    } finally { (globalThis as any)[one] = was; }
    const { dead, used } = runtime(), c = new Connection();
    dead.add(undefined);
    await c.fetch("https://x").catch(() => {});
    await c.call(async () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("invalid onRequestStart method"), { code: "UND_ERR_INVALID_ARG" }) }); }, isTimeout).catch(() => {});
    dead.clear();
    await c.fetch("https://x");
    expect(used.at(-1)).toBeUndefined();
  });

  it("the old pool stays as long as the longest call on it may take", async () => {
    for (const [longest, ms] of [[0, 60_000], [180_000, 180_000]] as const) {
      const { dead } = runtime(), c = new Connection(undefined, longest);
      const destroyed = vi.spyOn(Agent.prototype, "destroy");
      dead.add(undefined);
      await c.fetch("https://x").catch(() => {});
      vi.useFakeTimers();
      try {
        await c.call(async () => { throw timeout(); }, isTimeout).catch(() => {});
        vi.advanceTimersByTime(ms - 1);
        expect(destroyed).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(destroyed).toHaveBeenCalledTimes(1);
      } finally { vi.useRealTimers(); destroyed.mockRestore(); }
    }
  });

  it("leaves a caller's own fetch, proxy or dispatcher alone", async () => {
    const { dead, used } = runtime(), seen: unknown[] = [];
    const own = (async (_: unknown, init: unknown) => { seen.push(init); throw timeout(); }) as unknown as typeof fetch;
    const c = new Connection(own);
    for (let i = 0; i < 3; i++) await c.fetch("https://x", { method: "POST" }).catch(() => {});
    expect(seen).toEqual([{ method: "POST" }, { method: "POST" }, { method: "POST" }]);
    class MockAgent extends Agent {}
    (globalThis as any)[Symbol.for("undici.globalDispatcher.2")] = new MockAgent();
    dead.add(undefined);
    const d = new Connection();
    for (let i = 0; i < 3; i++) await d.fetch("https://x").catch(() => {});
    expect(used).toEqual([undefined, undefined, undefined]);
    /** As Node's own class keeps them. */
    class Set_ extends Agent { constructor(readonly o: object = {}) { super(); (this as any)[Symbol.for("test options")] = o; } }
    Object.defineProperty(Set_, "name", { value: "Agent" });
    (globalThis as any)[Symbol.for("undici.globalDispatcher.2")] = new Set_({ connect: { ca: "the app's own" } });
    const e = new Connection();
    for (let i = 0; i < 3; i++) await e.fetch("https://x").catch(() => {});
    expect(used.slice(3)).toEqual([undefined, undefined, undefined]);
    const marked = new Connection(passesInit(((i: never, init: never) => fetch(i, init)) as typeof fetch));
    (globalThis as any)[Symbol.for("undici.globalDispatcher.2")] = new Agent();
    await marked.fetch("https://x").catch(() => {});
    expect((await marked.fetch("https://x")).ok).toBe(true);
  });
});
