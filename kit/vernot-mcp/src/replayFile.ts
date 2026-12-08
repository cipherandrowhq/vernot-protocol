// SPDX-License-Identifier: Apache-2.0
/**
 * A replay store that survives a restart: every accepted (sender, message id) pair is appended to
 * a file (mode 0600) before the message is accepted, and unexpired pairs are read back on start.
 * One process per file; two processes sharing a file do not see each other's new pairs.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import * as replayNs from "../../../src/vernot/replayGuard";

const replay = ((replayNs as { default?: typeof replayNs }).default ?? replayNs);
type ReplayStore = import("../../../src/vernot/replayGuard").ReplayStore;

/** A replay guard (default 5-minute window) backed by fileReplayStore(path). */
export const fileReplayGuard = (path: string) => new replay.ReplayGuard({ store: fileReplayStore(path) });

export function fileReplayStore(path: string, opts: { now?: () => number; perKeyCap?: number } = {}): ReplayStore {
  const now = opts.now ?? Date.now;
  const mem = new replay.MemoryReplayStore({ perKeyCap: opts.perKeyCap });
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const live: string[] = [];
  if (existsSync(path)) {
    const t = now();
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = /^(\d+) (\S+)$/.exec(line);
      if (!m || Number(m[1]) <= t) continue;
      mem.addIfAbsent(m[2], Number(m[1]), t);
      live.push(line);
    }
    // Rewrite with only unexpired pairs, so the file does not grow forever.
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, live.map((l) => `${l}\n`).join(""), { mode: 0o600 });
    renameSync(tmp, path);
  }
  const fd = openSync(path, "a", 0o600);
  process.once("exit", () => { try { closeSync(fd); } catch { /* already closed */ } });
  return {
    addIfAbsent(key, expiresAtMs, nowMs) {
      if (/\s/.test(key)) throw new Error("replay key with whitespace");
      const r = mem.addIfAbsent(key, expiresAtMs, nowMs);
      if (r === true) {
        // On disk before the caller accepts the message; a failed write throws, and the guard fails closed.
        writeSync(fd, `${expiresAtMs} ${key}\n`);
        fsyncSync(fd);
      }
      return r;
    },
  };
}
