// PRF-06: the seen-set keeps an id for the window plus the verifier skew margin,
// because a shared store evicts with the calling verifier's clock.
import { describe, it, expect } from "vitest";
import { ReplayGuard, type ReplayStore } from "../replayGuard";

class RecordingStore implements ReplayStore {
  last = 0;
  private seen = new Map<string, number>();
  addIfAbsent(key: string, expiresAtMs: number, nowMs: number): boolean {
    this.last = expiresAtMs;
    for (const [k, exp] of this.seen) if (exp <= nowMs) this.seen.delete(k);
    if (this.seen.has(key)) return false;
    this.seen.set(key, expiresAtMs);
    return true;
  }
}

describe("ReplayGuard keeps ids past the window by the verifier skew margin", () => {
  const T = Date.parse("2026-12-03T12:00:00.000Z");

  it("asks the store to keep an id for Wmax + verifierSkewMs", async () => {
    const store = new RecordingStore();
    // Default Wmax is 24 h (spec 11.2 step 5), whatever this channel's W.
    await new ReplayGuard({ store, now: () => T }).check("kid", "m0", T, "nq");
    expect(store.last).toBe(T + 24 * 3600_000 + 30_000 + 1);
    await new ReplayGuard({ store, now: () => T, maxWindowMs: 300_000 }).check("kid", "m1", T, "nq");
    expect(store.last).toBe(T + 300_000 + 30_000 + 1);
    await new ReplayGuard({ store, now: () => T, maxWindowMs: 300_000, verifierSkewMs: 120_000 }).check("kid", "m2", T, "nq");
    expect(store.last).toBe(T + 300_000 + 120_000 + 1);
    expect(() => new ReplayGuard({ verifierSkewMs: -1 })).toThrow(RangeError);
  });

  it("an isolate 25 s fast cannot evict an id a correct isolate still treats as fresh", async () => {
    const store = new RecordingStore();
    let now = T;
    const correct = new ReplayGuard({ store, now: () => now });
    const fast = new ReplayGuard({ store, now: () => now + 25_000 });
    expect((await correct.check("kid", "m1", T, "bqe")).ok).toBe(true);
    now = T + 300_000 - 1; // last ms m1 is fresh for the correct isolate
    expect((await fast.check("kid", "other", now, "bqe")).ok).toBe(true);
    expect(await correct.check("kid", "m1", T, "bqe")).toEqual({ ok: false, reason: "replay" });
  });
});
