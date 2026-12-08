// audit3 proofs PoC 3: the Tamarin expiry model proves replay_at_most_once under ONE
// global, monotone clock (rule Clock / StaleAt). The deployed seen-set (VernotRegistryDO
// .addIfAbsent) deletes entries using the CALLER's nowMs, and each verifier isolate checks
// freshness with its own clock. A verifier whose clock is ahead by d (within the 30 s skew
// the spec tolerates for senders) evicts entries d early; a correctly-clocked verifier
// sharing the store then accepts the same message a second time.
// Asserts the SECURE behaviour, so it fails today.
import { describe, it, expect } from "vitest";
import { ReplayGuard, type ReplayStore } from "../replayGuard";

/** Same semantics as VernotRegistryDO.addIfAbsent (src/vernot/registryDO.ts:71-75). */
class DOSemanticsStore implements ReplayStore {
  private seen = new Map<string, number>();
  addIfAbsent(key: string, expiresAtMs: number, nowMs: number): boolean {
    for (const [k, exp] of this.seen) if (exp <= nowMs) this.seen.delete(k);
    if (this.seen.has(key)) return false;
    this.seen.set(key, expiresAtMs);
    return true;
  }
}

describe("audit3-proofs-3: replay across verifier instances with skewed clocks", () => {
  it("a message accepted once is not accepted again while still inside the window", async () => {
    const store = new DOSemanticsStore();
    const T = Date.parse("2026-12-03T12:00:00.000Z");
    let trueNow = T;
    const skew = 20_000; // isolate B runs 20 s fast
    const A = new ReplayGuard({ store, now: () => trueNow });
    const B = new ReplayGuard({ store, now: () => trueNow + skew });
    const sentAt = T;

    expect((await A.check("kid", "nonce-1", sentAt, "bqe")).ok).toBe(true);

    // 4m45s later B verifies some unrelated message; its insert evicts entries it thinks expired.
    trueNow = T + 5 * 60_000 - 15_000;
    expect((await B.check("kid", "nonce-2", trueNow, "bqe")).ok).toBe(true);

    // A, with the correct clock, still considers nonce-1 fresh (sent 4m45s ago, W = 5 min).
    const again = await A.check("kid", "nonce-1", sentAt, "bqe");
    expect(again.ok).toBe(false);
  });
});
