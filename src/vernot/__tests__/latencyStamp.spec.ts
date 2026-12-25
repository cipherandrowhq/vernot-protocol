/**
 * Stamping that never holds up an agent loop: Stamper mode "background", Trail stamp "ends",
 * and session stamps (start and end cover every message in between).
 */
import { describe, expect, it, vi } from "vitest";
import { createIdentity, publicRecord, newMessage, vernot } from "../sdk";
import { Stamper, memoryStampStore } from "../stampQueue";
import { Trail, verifyTrail } from "../trail";
import { SessionStamper, verifySession, sessionHead } from "../session";
import { generateMLDSA44KeyPair } from "../encoderNQ";
import { ReceiptLog, LocalAttester, MemoryLogStore } from "../receipts/log";
import { StaticKeyResolver, type KeyRecord } from "../verifier";
import { fromEnvelope } from "../mcpEnvelope";

const W = (n: number) => new Uint8Array([0x11, n, n + 1, n + 2]);

/** A fetch that answers only when released, or fails, as the test says. */
function slowApi() {
  const s = { mode: "hang" as "hang" | "up" | "down" | "refuse", calls: 0, release: [] as (() => void)[] };
  const f = (async (_url: string, init: RequestInit) => {
    s.calls++;
    if (s.mode === "down") throw new TypeError("fetch failed");
    if (s.mode === "refuse") return Response.json({ stamped: false, reject_reason: "bad_signature" }, { status: 422 });
    if (s.mode === "hang") await new Promise<void>((r) => s.release.push(r));
    return Response.json({ stamped: true, receipt: { bytes: (init.body as Uint8Array).length } });
  }) as unknown as typeof fetch;
  return { s, f };
}

const bg = (f: typeof fetch, extra: Partial<ConstructorParameters<typeof Stamper>[0]> = {}) =>
  new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: f, blind: false, mode: "background", baseDelayMs: 5, maxDelayMs: 20, ...extra });

describe("Stamper mode background", () => {
  it("stamp() returns at once while the service hangs, and flush() delivers once it answers", async () => {
    const api = slowApi();
    const got: string[] = [];
    const st = bg(api.f, { onReceipt: (id) => got.push(id) });
    const t0 = performance.now();
    const outs = [];
    for (let i = 0; i < 50; i++) outs.push(await st.stamp(W(i)));
    expect(performance.now() - t0).toBeLessThan(500);
    expect(outs.every((o) => o.status === "pending")).toBe(true);
    expect((await st.stats()).pending).toBe(50);
    api.s.mode = "up";
    for (const r of api.s.release.splice(0)) r();
    expect(await st.close({ timeoutMs: 5_000 })).toBe(0);
    expect(got.length).toBe(50);
    expect(await st.stats()).toEqual({ stamped: 50, dropped: 0, pending: 0 });
  });

  it("the network being down never blocks stamp(); stamps wait and land when it is back", async () => {
    const api = slowApi();
    api.s.mode = "down";
    const st = bg(api.f);
    for (let i = 0; i < 5; i++) expect((await st.stamp(W(i))).status).toBe("pending");
    await new Promise((r) => setTimeout(r, 30));
    expect((await st.stats()).pending).toBe(5);
    api.s.mode = "up";
    expect(await st.flush({ force: true })).toBe(0);
    expect((await st.stats()).stamped).toBe(5);
  });

  it("never drops silently: refusals and a full queue are counted and reported", async () => {
    const api = slowApi();
    api.s.mode = "down";
    const errors: string[] = [];
    const st = bg(api.f, { maxQueue: 2, onError: (_id, reason) => errors.push(reason) });
    await st.stamp(W(1));
    await st.stamp(W(2));
    expect((await st.stamp(W(3))).status).toBe("queue_full");
    api.s.mode = "refuse";
    await st.flush({ force: true });
    expect(errors).toEqual(["queue_full", "bad_signature", "bad_signature"]);
    expect(await st.stats()).toEqual({ stamped: 0, dropped: 3, pending: 0 });
  });

  it("close() leaves what it could not send in the store, and refuses new stamps after", async () => {
    const api = slowApi();
    api.s.mode = "down";
    const store = memoryStampStore();
    const st = bg(api.f, { store });
    await st.stamp(W(1));
    expect(await st.close({ timeoutMs: 30 })).toBe(1);
    expect((await store.load()).length).toBe(1);
    expect((await st.stamp(W(2))).status).toBe("queue_full");
    expect((await st.stats()).dropped).toBe(1);
  });
});

describe("Stamper submit() and trails on a background Stamper", () => {
  it("resolves with the receipt, a refusal, or pending when the service is down", async () => {
    const api = slowApi();
    api.s.mode = "up";
    const st = bg(api.f, { baseDelayMs: 2_000 });
    expect(await st.submit(W(1))).toMatchObject({ status: "stamped", receipt: { bytes: 4 } });
    api.s.mode = "refuse";
    expect(await st.submit(W(2))).toMatchObject({ status: "rejected", reason: "bad_signature", httpStatus: 422 });
    api.s.mode = "down";
    const both = await Promise.all([st.submit(W(3)), st.submit(W(4))]);
    expect(both.map((o) => o.status)).toEqual(["pending", "pending"]);
    const calls = api.s.calls;
    expect((await st.submit(W(5))).status).toBe("pending"); // known to be down: no wait for another timeout
    expect(api.s.calls).toBe(calls);
    api.s.mode = "up";
    expect(await st.close({ timeoutMs: 1_000 })).toBe(0);
    expect(await st.stats()).toEqual({ stamped: 4, dropped: 1, pending: 0 });
    expect((await st.submit(W(6))).status).toBe("queue_full");
  });

  it("answers every caller that submits the same bytes, and a new stamp does not wait for an older retry", async () => {
    const api = slowApi();
    const st = bg(api.f);
    // The answer comes once all three wait, or a busy machine could send the first before the last is queued.
    const all = Promise.all([1, 1, 1].map((n) => st.submit(W(n))));
    const callers = () => [...(st as unknown as { waiting: Map<string, unknown[]> }).waiting.values()].flat().length;
    await vi.waitFor(() => { expect(callers()).toBe(3); expect(api.s.release.length).toBe(1); }, { timeout: 10_000, interval: 2 });
    api.s.mode = "up";
    api.s.release.forEach((go) => go());
    const same = await all;
    expect(same.every((o) => o.status === "stamped")).toBe(true);
    expect(api.s.calls).toBe(1);
    const store = memoryStampStore();
    store.save([{ id: "00", wire: "EQ==", queuedAt: 0, attempts: 3, nextAttemptAt: Date.now() + 60_000, lastError: "http 503" }]);
    const st2 = bg(api.f, { store });
    expect((await st2.submit(W(2))).status).toBe("stamped");
    expect((await st2.submit(W(3))).status).toBe("stamped");
  });

  it("a store that fails rejects the caller instead of leaving it waiting", async () => {
    const st = bg(slowApi().f, { store: { load: () => { throw new Error("disk full"); }, save: () => {} } });
    await expect(st.submit(W(1))).rejects.toThrow("disk full");
  });

  it("trail records, session stamps and required stamps carry the receipt, not pending", async () => {
    const id = await createIdentity();
    const api = slowApi();
    api.s.mode = "up";
    for (const stamp of ["best_effort", "required", "ends"] as const) {
      const t = new Trail({ identity: id, peers: [] }, { stamper: bg(api.f), stamp });
      await t.call("k", "lookup", {});
      await t.result("k", "ok");
      await t.seal();
      await t.flush();
      expect(t.records.map((r) => r.stamp?.status)).toEqual(["stamped", stamp === "ends" ? undefined : "stamped", "stamped"]);
      expect(t.records[0].stamp?.receipt).toBeTruthy();
    }
    const s = new SessionStamper(vernot({ identity: id, peers: [] }), { stamper: bg(api.f) });
    await s.start();
    await s.end();
    expect(await s.flush()).toMatchObject({ startStamp: { status: "stamped" }, endStamp: { status: "stamped" } });
  });

  it("a best effort trail puts each stamp in the queue at once, even while the service hangs", async () => {
    const id = await createIdentity();
    const api = slowApi();
    const store = memoryStampStore();
    const st = bg(api.f, { store });
    const t = new Trail({ identity: id, peers: [] }, { stamper: st });
    for (let i = 0; i < 3; i++) await t.call(`k${i}`, "lookup", { i });
    await new Promise((r) => setTimeout(r, 20));
    expect((await store.load()).length).toBe(3);
    api.s.mode = "up";
    for (const r of api.s.release.splice(0)) r();
    await t.flush();
    expect(t.records.map((r) => [r.seq, r.stamp?.status])).toEqual([[0, "stamped"], [1, "stamped"], [2, "stamped"]]);
  });

  it("required fails closed: no Stamper is refused, and a service that is down stops the call", async () => {
    const id = await createIdentity();
    expect(() => new Trail({ identity: id, peers: [] }, { stamp: "required" })).toThrow(/needs a stamper/);
    const api = slowApi();
    api.s.mode = "down";
    const t = new Trail({ identity: id, peers: [] }, { stamper: bg(api.f), stamp: "required" });
    await expect(t.call("k", "pay", {})).rejects.toThrow();
    expect(t.records[0].stamp?.status).toBe("pending");
  });
});

async function receiptSetup(id: Awaited<ReturnType<typeof createIdentity>>) {
  const [attester, logKey] = await Promise.all([generateMLDSA44KeyPair(), generateMLDSA44KeyPair()]);
  const signers = new StaticKeyResolver([publicRecord(id, "agent", "owner")]);
  const log = new ReceiptLog({ store: new MemoryLogStore(), origin: "latency.test/vernot/v1", attester: new LocalAttester({ keyPair: attester, resolver: signers }), logKey });
  let calls = 0;
  const stamper = { stamp: async (w: Uint8Array) => { calls++; return { status: "stamped" as const, receipt: await log.attest(w) }; } } as unknown as Stamper;
  const attesterRec: KeyRecord = { key_id: attester.keyId, public_key: attester.publicKey, algorithm: "ML-DSA-44", agent_id: "attester", owner: "log", registered_at: new Date(0).toISOString(), expires_at: null, revoked_at: null };
  const receipts = { resolver: new StaticKeyResolver([attesterRec]), logs: [{ publicKey: logKey.publicKey, origin: "latency.test/vernot/v1" }] };
  return { stamper, receipts, calls: () => calls };
}

describe("Trail stamp ends", () => {
  it("stamps only the first and closing records, and requireStampedEnds checks both", async () => {
    const id = await createIdentity();
    const { stamper, receipts, calls } = await receiptSetup(id);
    const t = new Trail({ identity: id, peers: [] }, { stamper, stamp: "ends" });
    for (let i = 0; i < 4; i++) { await t.call(`k${i}`, "lookup", { i }); await t.result(`k${i}`, "ok"); }
    await t.seal();
    await t.flush();
    expect(calls()).toBe(2);
    expect(t.records.map((r) => r.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(t.records.filter((r) => r.stamp).map((r) => r.seq)).toEqual([0, 8]);
    const rec = publicRecord(id);
    const r = await verifyTrail(t.records, [rec], { receipts, requireStampedEnds: true });
    expect(r.problems).toEqual([]);
    expect(r).toMatchObject({ ok: true, sealed: true, stamped: 2 });
    // A trail cut before its seal has no stamped end.
    expect((await verifyTrail(t.records.slice(0, 8), [rec], { receipts, requireStampedEnds: true })).ok).toBe(false);
    // Without the closing record's receipt it fails.
    const noEnd = t.records.map((x, i) => (i === 8 ? { ...x, stamp: undefined } : x));
    expect((await verifyTrail(noEnd, [rec], { receipts, requireStampedEnds: true })).problems.join()).toMatch(/closing record has no verified receipt/);
  });
});

describe("session stamps", () => {
  async function session() {
    const id = await createIdentity();
    const peer = await createIdentity();
    const { stamper, receipts, calls } = await receiptSetup(id);
    const v = vernot({ identity: id, peers: [] });
    const p = vernot({ identity: peer, peers: [] });
    const s = new SessionStamper(v, { stamper });
    await s.start();
    const msgs = [];
    for (let i = 0; i < 6; i++) {
      const env = await (i % 2 ? p : v).sign(newMessage("agent_message", `step ${i}`), id.keyId);
      msgs.push(env);
      s.add(env);
    }
    await s.end();
    const proof = JSON.parse(JSON.stringify(await s.flush()));
    return { id, receipts, calls, msgs, proof, rec: publicRecord(id) };
  }

  it("two stamps cover every message, and the whole list verifies", async () => {
    const { calls, msgs, proof, rec, receipts } = await session();
    expect(calls()).toBe(2);
    expect(proof.count).toBe(6);
    const r = await verifySession(proof, msgs, [rec], { receipts, requireStamps: true });
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.startTime && r.endTime).toBeTruthy();
    // Bytes, envelopes and base64url wires chain the same.
    expect(sessionHead(proof.start, msgs.map((m) => fromEnvelope(m)))).toBe(proof.head);
  });

  it("fails when a middle message is changed, removed, added or reordered", async () => {
    const { msgs, proof, rec, receipts, id } = await session();
    const other = await vernot({ identity: id, peers: [] }).sign(newMessage("agent_message", "step 2 (edited)"), id.keyId);
    const cases = {
      changed: msgs.map((m, i) => (i === 2 ? other : m)),
      removed: msgs.filter((_, i) => i !== 3),
      added: [...msgs.slice(0, 3), other, ...msgs.slice(3)],
      reordered: [msgs[0], msgs[2], msgs[1], ...msgs.slice(3)],
    };
    for (const [name, list] of Object.entries(cases)) {
      const r = await verifySession(proof, list, [rec], { receipts });
      expect(r.ok, name).toBe(false);
    }
  });

  it("fails without receipts when they are required, and on a swapped receipt", async () => {
    const { msgs, proof, rec, receipts } = await session();
    const bare = { ...proof, startStamp: undefined, endStamp: undefined };
    expect((await verifySession(bare, msgs, [rec])).ok).toBe(true);
    expect((await verifySession(bare, msgs, [rec], { receipts, requireStamps: true })).ok).toBe(false);
    const swapped = { ...proof, endStamp: proof.startStamp };
    expect((await verifySession(swapped, msgs, [rec], { receipts })).problems[0]).toMatch(/end: receipt/);
  });

  it("the agent loop does not wait on a hanging stamp service", async () => {
    const id = await createIdentity();
    const api = slowApi();
    const stamper = new Stamper({ apiUrl: "https://api.test", apiKey: "k", fetch: api.f, signerPublicKey: id.publicKey });
    const s = new SessionStamper({ identity: id, peers: [] }, { stamper });
    const t0 = performance.now();
    await s.start();
    for (let i = 0; i < 100; i++) s.add(W(i));
    const proof = await s.end();
    expect(performance.now() - t0).toBeLessThan(2_000);
    // Both stamps are in flight (still hanging) after end() returned.
    for (let i = 0; i < 100 && api.s.release.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    expect(api.s.release.length).toBe(2);
    api.s.mode = "up";
    for (const r of api.s.release.splice(0)) r();
    const done = await s.flush();
    expect(done.startStamp?.status).toBe("stamped");
    expect(done.endStamp?.status).toBe("stamped");
    expect(proof.count).toBe(100);
  });

  it("chain head parity vector (Python computes the same)", () => {
    const head = sessionHead(new Uint8Array([1, 2, 3]), [new Uint8Array([4]), new Uint8Array([5, 6])]);
    expect(head).toBe(SESSION_HEAD_VECTOR);
  });
});

const SESSION_HEAD_VECTOR = "b5f27914650c856bedabcff9c27e3887c63812a0d8a9f3bf3a02420866e70478";
