// Seen-set bounds (spec 11.2): expired pairs are swept on a timer, and one sender key
// cannot hold more than its cap of unexpired pairs.
import { describe, it, expect } from "vitest";
import { MemoryReplayStore, ReplayGuard } from "../replayGuard";

const T0 = Date.parse("2026-12-06T10:00:00.000Z");
const A = "a".repeat(64), B = "b".repeat(64);

describe("replay seen-set bounds", () => {
  it("sweeps expired pairs without waiting for 10,000 entries", async () => {
    let t = T0;
    const store = new MemoryReplayStore();
    const g = new ReplayGuard({ windowMs: 60_000, maxWindowMs: 60_000, verifierSkewMs: 0, store, now: () => t });
    for (let i = 0; i < 50; i++) expect((await g.check(A, `m${i}`, t)).ok).toBe(true);
    expect(store.size).toBe(50);
    t += 120_000;
    expect((await g.check(A, "later", t)).ok).toBe(true);
    expect(store.size).toBe(1);
  });

  it("refuses a key at its cap with replay, without evicting, and leaves other keys alone", async () => {
    let t = T0;
    const store = new MemoryReplayStore({ perKeyCap: 3 });
    const g = new ReplayGuard({ windowMs: 60_000, maxWindowMs: 60_000, verifierSkewMs: 0, store, now: () => t });
    for (const id of ["1", "2", "3"]) expect((await g.check(A, id, t)).ok).toBe(true);
    expect(await g.check(A, "4", t)).toEqual({ ok: false, reason: "replay" });
    expect((await g.check(B, "1", t)).ok).toBe(true);
    // The earlier pairs are still remembered.
    expect(await g.check(A, "1", t)).toEqual({ ok: false, reason: "replay" });
    // Once they expire the key can send again.
    t += 120_000;
    expect((await g.check(A, "4", t)).ok).toBe(true);
  });
});
