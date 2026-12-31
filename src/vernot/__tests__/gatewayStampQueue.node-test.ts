// @reads none (only files it makes itself)
// Gateway stamping during an outage (handoff 2, section B): best-effort stamps that fail after
// their inline retries are queued and retried later with backoff, also after a restart with the
// file queue; refusals are never retried; required mode queues nothing.
import { describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayStamper, memoryReceiptStore, memoryStampQueue, retryDelayMs, scaledRetryDelayMs, RETRY_MAX_MS, type StampQueue, type StampRecord } from "../gateway/stamp";
import { fileStampQueue } from "../../../kit/vernot-gateway/src/run";
import { createIdentity, publicRecord, vernot } from "../sdk";
import { fromB64url } from "../mcpEnvelope";
import { ReceiptLog, MemoryLogStore, LocalAttester } from "../receipts/log";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { AttestError } from "../receipts/attester";
import type { KeyResolver } from "../verifier";
import type { VernotJ } from "../core";

const URL_ = "https://stamps.test/v1/stamp";
const KEY = "vk_test_queue";

async function setup(o: { mode?: "best_effort" | "required"; queue?: StampQueue; blind?: boolean; wireSink?: (r: StampRecord, w: Uint8Array) => void; retryBaseMs?: number } = {}) {
  const me = await createIdentity(), peer = await createIdentity();
  const attesterKey = await generateMLDSA44KeyPair(), logKey = await generateMLDSA44KeyPair();
  const resolver: KeyResolver = { resolve: (id) => (id === me.keyId ? publicRecord(me) : null) };
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: "stamps.test/vernot/v1", logKey, attester: new LocalAttester({ keyPair: attesterKey, resolver }), signerResolver: resolver });
  const svc = { down: true, status: 503, calls: 0, refuse: null as null | { status: number; body: unknown }, idem: [] as (string | null)[], route: [] as (string | null)[] };
  const fetchFn = (async (_u: string, init: RequestInit) => {
    svc.calls++;
    svc.idem.push(new Headers(init.headers).get("idempotency-key"));
    svc.route.push(new Headers(init.headers).get("vernot-route"));
    if (svc.down) {
      if (svc.status === 0) throw new TypeError("fetch failed");
      return Response.json({ error: "unavailable" }, { status: svc.status });
    }
    if (svc.refuse) return Response.json(svc.refuse.body, { status: svc.refuse.status });
    try { return Response.json({ stamped: true, receipt: await log.attest(init.body as Uint8Array) }); }
    catch (e) { if (e instanceof AttestError) return Response.json({ stamped: false, reject_reason: e.code }, { status: 422 }); throw e; }
  }) as unknown as typeof fetch;
  let now = Date.parse("2026-12-11T12:00:00Z");
  const results: StampRecord[] = [];
  const store = memoryReceiptStore();
  const stamper = new GatewayStamper(
    { url: URL_, apiKey: KEY, mode: o.mode, attempts: 1, store, queue: o.queue, blind: o.blind, wireSink: o.wireSink, retryBaseMs: o.retryBaseMs, onResult: (r) => results.push(r) },
    fetchFn, () => new Date(now).toISOString(), me.publicKey,
  );
  const v = vernot({ identity: me, peers: [publicRecord(peer)] });
  const msg = (): VernotJ => ({ id: `task_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`, type: "task_request", content: "queue me", confidence: null, metadata: {}, timestamp: new Date(Date.now()).toISOString(), signature: "" });
  const wire = async () => (await v.sign(msg(), peer.keyId) as { wire: string }).wire;
  return { me, svc, stamper, store, results, wire, advance: (ms: number) => { now += ms; }, fetchFn, log };
}

describe("gateway stamp queue", () => {
  it("wireSink (PR 460) still gets the full wire when a blind stamp lands from the queue", async () => {
    const kept: { sha: string; wire: Uint8Array }[] = [];
    const t = await setup({ blind: true, wireSink: (r, w) => { kept.push({ sha: r.message_sha256, wire: w }); } });
    const w = await t.wire();
    const r = await t.stamper.stamp(w);
    expect(r.status).toBe("queued");
    expect(kept).toHaveLength(0);
    const [q] = await t.stamper.queue.list();
    expect(q.wire).toBeDefined(); // the blind body is only the digest
    t.svc.down = false;
    t.advance(15_000);
    expect(await t.stamper.retryQueued()).toBe(0);
    expect(kept).toHaveLength(1);
    expect(kept[0].sha).toBe(r.message_sha256);
    expect(Buffer.from(kept[0].wire).toString("base64url")).toBe(Buffer.from(fromB64url(w)).toString("base64url"));
  });

  it("an answer cut short is no answer: the retry gets the receipt and says how late it is", async () => {
    const t = await setup(), sent: (string | null)[] = [];
    let cut = true;
    const st = new GatewayStamper({ url: URL_, apiKey: KEY, attempts: 1 }, (async (u: string, init: RequestInit) => {
      sent.push(new Headers(init.headers).get("vernot-late"));
      const r = await t.fetchFn(u, init);
      if (!cut) return r;
      const half = (await r.text()).slice(0, 200);
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(half)); }, pull(c) { c.error(new TypeError("terminated")); } }));
    }) as unknown as typeof fetch, () => new Date(now).toISOString(), t.me.publicKey);
    let now = Date.parse("2026-12-11T12:00:00Z");
    t.svc.down = false;
    const w = await t.wire();
    expect(await st.stamp(w)).toMatchObject({ status: "queued" });
    cut = false; now += 20_000;
    expect(await st.retryQueued()).toBe(0);
    expect(sent).toEqual([null, "20;network"]);
    expect(t.svc.idem[0]).toBe(t.svc.idem[1]);
  });

  it("an error that is not text does not hold up the queue", async () => {
    const t = await setup();
    let now = Date.parse("2026-12-11T12:00:00Z"), busy = true;
    const queue = memoryStampQueue(), st = new GatewayStamper({ url: URL_, apiKey: KEY, attempts: 1, queue }, (async (u: string, i: RequestInit) => busy ? Response.json({ error: { code: 503 } }, { status: 503 }) : t.fetchFn(u, i)) as unknown as typeof fetch, () => new Date(now).toISOString(), t.me.publicKey);
    expect((await st.stamp(await t.wire())).status).toBe("queued");
    const [q] = await queue.list();
    expect(q.last_error).toBe("unavailable");
    await queue.put({ ...q, last_error: { code: 503 } as never }); // as an older version kept it
    busy = false; t.svc.down = false; now += 20_000;
    expect(await st.retryQueued()).toBe(0);
  });

  it("without a wireSink a queued blind stamp keeps only the digest body", async () => {
    const t = await setup({ blind: true });
    expect((await t.stamper.stamp(await t.wire())).status).toBe("queued");
    const [q] = await t.stamper.queue.list();
    expect(q.wire).toBeUndefined();
  });

  it("backs off 15 s, doubling, capped at 15 min", () => {
    expect([1, 2, 3, 4].map(retryDelayMs)).toEqual([15_000, 30_000, 60_000, 120_000]);
    expect(retryDelayMs(10)).toBe(RETRY_MAX_MS);
    expect(retryDelayMs(1000)).toBe(RETRY_MAX_MS);
  });

  it("retryBaseMs scales the whole curve (pilot knob): 100 ms doubling, capped at 6 s", async () => {
    expect([1, 2, 3, 4].map((n) => scaledRetryDelayMs(n, 100))).toEqual([100, 200, 400, 800]);
    expect(scaledRetryDelayMs(10, 100)).toBe(6_000);
    const t = await setup({ retryBaseMs: 100 });
    expect((await t.stamper.stamp(await t.wire())).status).toBe("queued");
    const [q] = await t.stamper.queue.list();
    expect(q.next_attempt_at).toBe(Date.parse("2026-12-11T12:00:00Z") + 100);
    t.advance(100);
    expect(await t.stamper.retryQueued()).toBe(1);
    expect((await t.stamper.queue.list())[0].next_attempt_at).toBe(Date.parse("2026-12-11T12:00:00Z") + 100 + 200);
    t.svc.down = false;
    t.advance(200);
    expect(await t.stamper.retryQueued()).toBe(0);
    await expect(setup({ retryBaseMs: 5 })).rejects.toThrow(/retryBaseMs/);
  });

  it("best effort: a stamp that fails in an outage is queued, then stamped after the outage", async () => {
    const t = await setup();
    const w = await t.wire();
    const r = await t.stamper.stamp(w);
    expect(r.status).toBe("queued");
    expect((await t.store.get(r.message_sha256))!.status).toBe("queued");
    expect(await t.stamper.queue.list()).toHaveLength(1);
    // Not due yet: no call.
    const calls = t.svc.calls;
    expect(await t.stamper.retryQueued()).toBe(1);
    expect(t.svc.calls).toBe(calls);
    // Due but still down: one call, rescheduled with a longer delay.
    t.advance(15_000);
    expect(await t.stamper.retryQueued()).toBe(1);
    const [q] = await t.stamper.queue.list();
    expect(q.attempts).toBe(2);
    expect(q.next_attempt_at).toBe(Date.parse("2026-12-11T12:00:00Z") + 15_000 + 30_000);
    // Service back: the stamp lands, the receipt is stored and the queue is empty.
    t.svc.down = false;
    t.advance(30_000);
    expect(await t.stamper.retryQueued()).toBe(0);
    const rec = (await t.store.get(r.message_sha256))!;
    expect(rec.status).toBe("stamped");
    expect(rec.receipt).toBeDefined();
    expect(t.results.map((x) => x.status)).toEqual(["queued", "stamped"]);
    expect(await t.stamper.queue.list()).toHaveLength(0);
  });

  it("logs queued once, however many retries fail, then one final line", async () => {
    const t = await setup();
    const r = await t.stamper.stamp(await t.wire());
    t.svc.status = 429;
    for (let i = 0; i < 12; i++) { t.advance(RETRY_MAX_MS); expect(await t.stamper.retryQueued()).toBe(1); }
    t.svc.down = false;
    t.advance(RETRY_MAX_MS);
    expect(await t.stamper.retryQueued()).toBe(0);
    expect(t.results.filter((x) => x.message_sha256 === r.message_sha256).map((x) => x.status)).toEqual(["queued", "stamped"]);
  });

  it("the same wire stamped again while queued logs nothing new and keeps its backoff", async () => {
    const t = await setup();
    const w = await t.wire();
    const r = await t.stamper.stamp(w);
    t.advance(15_000);
    await t.stamper.retryQueued();
    const [before] = await t.stamper.queue.list();
    const calls = t.svc.calls;
    const again = await t.stamper.stamp(w);
    expect(again.status).toBe("queued");
    expect(t.svc.calls).toBe(calls);
    expect((await t.stamper.queue.list())[0]).toEqual(before);
    t.svc.down = false;
    t.advance(RETRY_MAX_MS);
    expect(await t.stamper.retryQueued()).toBe(0);
    expect(t.results.filter((x) => x.message_sha256 === r.message_sha256).map((x) => x.status)).toEqual(["queued", "stamped"]);
  });

  it("sends the route name as a vernot-route label, also on a queued retry, and drops a malformed one", async () => {
    const t = await setup();
    const w = await t.wire();
    expect((await t.stamper.stamp(w, true, "fx-quote")).status).toBe("queued");
    expect(t.svc.route).toEqual(["fx-quote"]);
    expect((await t.stamper.queue.list())[0].route).toBe("fx-quote");
    t.svc.down = false;
    t.advance(15_000);
    expect(await t.stamper.retryQueued()).toBe(0);
    expect(t.svc.route).toEqual(["fx-quote", "fx-quote"]);
    // The label never changes what is stamped: same body digest and Idempotency-Key as without it.
    expect(t.svc.idem[1]).toBe(t.svc.idem[0]);
    for (const bad of ["Quote", "has space", "x".repeat(65), "", "a/b"]) {
      await t.stamper.stamp(await t.wire(), true, bad);
      expect(t.svc.route.at(-1)).toBeNull();
    }
    await t.stamper.stamp(await t.wire());
    expect(t.svc.route.at(-1)).toBeNull();
  });

  it("stampAll passes the route to every envelope it stamps", async () => {
    const t = await setup();
    t.svc.down = false;
    const env1 = { vernot: 1, format: "NQ2", key_id: t.me.keyId, wire: await t.wire() };
    const env2 = { vernot: 1, format: "NQ2", key_id: t.me.keyId, wire: await t.wire() };
    await t.stamper.stampAll({ a: env1, b: [env2] }, t.me.keyId, true, "tools");
    await t.stamper.drain();
    expect(t.svc.route).toEqual(["tools", "tools"]);
  });

  it("network errors and 429 are retried too; one failure per run stops further calls", async () => {
    const t = await setup();
    t.svc.status = 0;
    await t.stamper.stamp(await t.wire());
    t.svc.status = 429;
    await t.stamper.stamp(await t.wire());
    expect(await t.stamper.queue.list()).toHaveLength(2);
    t.advance(15_000);
    const before = t.svc.calls;
    expect(await t.stamper.retryQueued()).toBe(2);
    expect(t.svc.calls - before).toBe(1);
  });

  for (const [label, status, body] of [
    ["422 rejected", 422, { stamped: false, reject_reason: "key_revoked" }],
    ["402 cap reached", 402, { error: "monthly_cap_reached" }],
    ["401 bad key", 401, { error: "unauthorized" }],
    ["409 idempotency key reused", 409, { error: "idempotency_key_reused" }],
  ] as const) {
    it(`a refusal is never retried: ${label}`, async () => {
      const t = await setup();
      const r = await t.stamper.stamp(await t.wire());
      expect(r.status).toBe("queued");
      t.svc.down = false; t.svc.refuse = { status, body };
      t.advance(15_000);
      expect(await t.stamper.retryQueued()).toBe(0);
      expect((await t.store.get(r.message_sha256))!.status).toBe(status === 422 ? "rejected" : "failed");
      const calls = t.svc.calls;
      t.advance(RETRY_MAX_MS * 4);
      await t.stamper.retryQueued(true);
      expect(t.svc.calls).toBe(calls);
      // And a refusal on the first try is never queued at all.
      const r2 = await t.stamper.stamp(await t.wire());
      expect(r2.status).toBe(status === 422 ? "rejected" : "failed");
      expect(await t.stamper.queue.list()).toHaveLength(0);
    });
  }

  it("required mode is unchanged: a failed stamp is failed, nothing is queued", async () => {
    const t = await setup({ mode: "required" });
    const r = await t.stamper.stamp(await t.wire());
    expect(r.status).toBe("failed");
    expect(await t.stamper.queue.list()).toHaveLength(0);
  });

  it("a full queue records the stamp as failed (queue_full)", async () => {
    const t = await setup({ queue: memoryStampQueue(1) });
    expect((await t.stamper.stamp(await t.wire())).status).toBe("queued");
    expect((await t.stamper.stamp(await t.wire()))).toMatchObject({ status: "failed", reason: "queue_full" });
  });

  it("every attempt carries the same Idempotency-Key: hex mu for blind, message id + key id for full", async () => {
    const t = await setup();
    await t.stamper.stamp(await t.wire());
    t.svc.down = false;
    t.advance(15_000);
    await t.stamper.retryQueued();
    expect(t.svc.idem).toHaveLength(2);
    expect(t.svc.idem[0]).toMatch(/^[0-9a-f]{128}$/);
    expect(t.svc.idem[1]).toBe(t.svc.idem[0]);
    const f = await setup({ blind: false });
    await f.stamper.stamp(await f.wire());
    expect(f.svc.idem[0]).toMatch(new RegExp(`^task_[0-9a-f]{20}\\.${f.me.keyId}$`));
  });

  it("file queue: a stamp queued before a restart is stamped after it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vernot-queue-"));
    const a = await setup({ queue: fileStampQueue(dir) });
    const r = await a.stamper.stamp(await a.wire());
    expect(r.status).toBe("queued");
    expect(readdirSync(join(dir, "queue"))).toEqual([`${r.message_sha256}.json`]);
    // "Restart": a new stamper over the same directory, same signer, service now up.
    const b = new GatewayStamper(
      { url: URL_, apiKey: KEY, attempts: 1, store: a.store, queue: fileStampQueue(dir) },
      (async (u: string, init: RequestInit) => { a.svc.down = false; return a.fetchFn(u, init); }) as unknown as typeof fetch,
      () => new Date(Date.parse("2026-12-11T12:00:00Z") + 60_000).toISOString(), a.me.publicKey,
    );
    expect(await b.retryQueued()).toBe(0);
    expect((await a.store.get(r.message_sha256))!.status).toBe("stamped");
    expect(readdirSync(join(dir, "queue"))).toEqual([]);
  });

  it.each([401, 403, 404, 407])("a proxy's own %i page: kept once the service has worked, and after a restart; a wrong address is said at once", async (status) => {
    const dir = mkdtempSync(join(tmpdir(), "vernot-queue-")), page = (async () => new Response("<html>Blocked</html>", { status })) as unknown as typeof fetch;
    const a = await setup({ queue: fileStampQueue(dir) });
    let now = Date.parse("2026-12-11T12:00:00Z"), f = page, late: string | null = null;
    const start = () => new GatewayStamper({ url: URL_, apiKey: KEY, attempts: 1, store: a.store, queue: fileStampQueue(dir) }, ((u: string, i: RequestInit) => f(u, i)) as typeof fetch, () => new Date(now).toISOString(), a.me.publicKey);
    expect(await start().stamp(await a.wire())).toMatchObject({ status: "failed", reason: `http_${status}` });
    a.svc.down = false;
    const good = ((u: string, i: RequestInit) => { late = new Headers(i.headers).get("vernot-late"); return a.fetchFn(u, i); }) as typeof fetch;
    f = good;
    const one = start();
    expect((await one.stamp(await a.wire())).status).toBe("stamped");
    f = page;
    const r = await one.stamp(await a.wire());
    expect(r).toMatchObject({ status: "queued", reason: `http_${status}_not_from_vernot` });
    now += 60_000;
    const two = start();
    expect(await two.retryQueued(true)).toBe(1);
    f = good;
    expect(await two.retryQueued(true)).toBe(0);
    expect((await a.store.get(r.message_sha256))!.status).toBe("stamped");
    expect(late).toBe("60;network");
  });

  it("start() retries on a timer and stop() ends it", async () => {
    const t = await setup();
    await t.stamper.stamp(await t.wire());
    t.svc.down = false;
    t.advance(15_000);
    t.stamper.start(5);
    for (let i = 0; i < 100 && (await t.stamper.queue.list()).length; i++) await new Promise((r) => setTimeout(r, 10));
    t.stamper.stop();
    expect(await t.stamper.queue.list()).toHaveLength(0);
  });
});
