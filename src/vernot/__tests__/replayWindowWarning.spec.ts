// SPDX-License-Identifier: Apache-2.0
// Spec 11.2: a window above 5 minutes needs a seen-set that survives a restart.
import { afterEach, expect, it, vi } from "vitest";
import { MemoryReplayStore, ReplayGuard } from "../replayGuard";

afterEach(() => { vi.restoreAllMocks(); });

it("a longer window with an in-memory store warns; the default window or another store does not", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  new ReplayGuard();
  new ReplayGuard({ windowMs: 5 * 60_000, store: new MemoryReplayStore() });
  new ReplayGuard({ windowMs: 3_600_000, store: { addIfAbsent: () => true } });
  expect(warn).not.toHaveBeenCalled();
  new ReplayGuard({ windowMs: 5 * 60_000 + 1 });
  new ReplayGuard({ windowMs: 3_600_000, store: new MemoryReplayStore() });
  expect(warn).toHaveBeenCalledTimes(2);
  expect(warn.mock.calls[0][0]).toMatch(/survives a restart/);
});
