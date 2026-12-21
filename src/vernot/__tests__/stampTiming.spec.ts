import { describe, expect, it } from "vitest";
import { stampServerTiming } from "../receipts/timing";

describe("stamp Server-Timing header", () => {
  it("lists the route, the log call and each batch phase", () => {
    const h = stampServerTiming(12.4, 480, {
      first_index: 7, size: 3, queue_ms: 200, precheck_ms: 90, attest_ms: 150, write_ms: 2, checkpoint_ms: 30, total_ms: 272,
      attester: { records_ms: 60, call_ms: 90 },
    });
    expect(h).toBe('front;dur=12, log;dur=480, queue;dur=200, precheck;dur=90, attest;dur=150, records;dur=60, attester;dur=90, write;dur=2, checkpoint;dur=30, batch;desc="3"');
  });
  it("gives only the route and log call when the stamp had no batch", () => {
    expect(stampServerTiming(-1, 20)).toBe("front;dur=0, log;dur=20");
  });
});
