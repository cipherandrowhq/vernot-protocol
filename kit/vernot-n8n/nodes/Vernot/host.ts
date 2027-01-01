// SPDX-License-Identifier: MIT
// What the bundled SDK uses in place of globals that n8n bans in community nodes (see build.mjs).
import { webcrypto } from "node:crypto";
import { sleep } from "n8n-workflow";

export const hostGlobal = { crypto: webcrypto };

interface Timer { stop: AbortController }
const start = (run: () => void, ms: number): Timer => {
  const stop = new AbortController();
  void sleep(ms, stop.signal).then(() => { if (!stop.signal.aborted) run(); }, () => undefined);
  return { stop };
};
export { start as setTimeout };
export const clearTimeout = (t?: Timer | null): void => t?.stop.abort();

export const setInterval = (run: () => void, ms: number): Timer => {
  const stop = new AbortController();
  void (async () => { for (;;) { await sleep(ms, stop.signal); if (stop.signal.aborted) return; run(); } })().catch(() => undefined);
  return { stop };
};
export { clearTimeout as clearInterval };

/** n8n shows a node's errors itself, so the SDK's warnings go nowhere here. */
export const hostConsole = { error(): void {}, warn(): void {} };

/** The SDK can keep things on disk and lock them by process. A node keeps nothing, so this is never asked. */
export const hostProcess = { pid: 0, kill(): boolean { return false; } };
